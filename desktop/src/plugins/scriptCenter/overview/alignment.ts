import type { Tile } from "../types.ts";
import {
  cardGap,
  columns,
  endOf,
  maxHeight,
  minimumHeight,
  visibleHeight,
} from "./layout.ts";

export type GestureMode = "move" | "size" | "left";
export interface Guides {
  readonly vertical?: number;
  readonly horizontal?: number;
}

// 横向已经按 48 列吸附。纵向只在参考位置附近轻吸附，微调面板仍可逐像素编辑。
const reach = 6;
type Edge = "start" | "middle" | "end";

/** 一次拖动只建一次参考表。坐标来自布局，不读取各张卡片的 DOM。 */
export function createAlignment(
  tiles: readonly Tile[],
  item: Tile,
  mode: GestureMode,
  basis?: readonly Tile[],
) {
  const moving = mode === "move";
  const height = visibleHeight(item);
  const start = moving ? item.y : item.height;
  const offsets = new Map<number, Edge>();
  const rows = new Map<number, number>();
  const returnRows = new Set<number>();
  const targets = basis ?? tiles;
  const movingTop =
    moving &&
    !basis &&
    tiles.some((t) => t.y === endOf(item)) &&
    tiles.every((t) => t.key === item.key || t.y >= endOf(item));

  function markX(x: number, edge: Edge) {
    if (!offsets.has(x)) offsets.set(x, edge);
  }
  function markY(y: number, line: number) {
    if (
      Number.isInteger(y) &&
      (moving ? y >= 0 : y >= minimumHeight && y <= maxHeight) &&
      !rows.has(y)
    )
      rows.set(y, line);
  }
  function top(y: number) {
    if (moving) markY(y, y);
  }
  function bottom(y: number) {
    markY(y - (moving ? height : item.y), y);
  }
  if (moving) {
    markX((columns - item.width) / 2, "middle");
    markX(0, "start");
    markX(columns - item.width, "end");
    top(0);
  }
  for (const other of targets) {
    const right = other.x + other.width;
    const bottomY = other.y + visibleHeight(other);
    if (moving) {
      markX(other.x, "start");
      markX(right - item.width, "end");
      markX((other.x + right - item.width) / 2, "middle");
      if (other.key !== item.key) {
        markX(right, "start");
        markX(other.x - item.width, "end");
      }
    } else if (mode === "left") {
      markX(other.x, "start");
    } else {
      markX(right, "end");
    }
    top(other.y);
    // 让位后这一排会上移。底边恰好重合时，优先标出最终放置的上边缘。
    if (movingTop && other.key !== item.key) {
      const row = endOf(other) - endOf(item);
      top(row);
      returnRows.add(row);
    } else if (moving && basis && other.key === item.key) {
      returnRows.add(other.y);
    }
    bottom(bottomY);
    if (other.key === item.key) continue;
    if (moving) {
      const center = (other.y + bottomY) / 2;
      markY(center - height / 2, center);
    }
    top(endOf(other));
    bottom(other.y - (endOf(other) - bottomY));
  }
  const limit = returnRows.size ? endOf(item) - item.y - height : reach;
  return (tile: Tile, width: number) => {
    const key = mode === "size" ? tile.x + tile.width : tile.x;
    const edge = offsets.get(key);
    const step = (width + cardGap) / columns;
    const left = step * tile.x;
    const span = step * tile.width - cardGap;
    const vertical =
      edge === "middle"
        ? left + span / 2
        : edge === "end"
          ? left + span
          : edge === "start"
            ? left
            : undefined;
    const raw = moving ? tile.y : tile.height;
    let target = raw;
    // 只做横向调整或退回本次起点时，保留用户精调过的纵坐标与高度。
    // 拖回原行时即使只碰到行间距也应归位，不能把整排卡再次推到下方。
    const allowed = raw === start || rows.has(raw) ? 0 : limit;
    for (let d = 1; d <= allowed; d++) {
      if (d <= reach && rows.has(raw - d)) {
        target = raw - d;
        break;
      }
      if ((d <= reach ? rows : returnRows).has(raw + d)) {
        target = raw + d;
        break;
      }
    }
    const guides: Guides = { vertical, horizontal: rows.get(target) };
    const next =
      raw === target
        ? tile
        : moving
          ? { ...tile, y: target }
          : { ...tile, height: target };
    return { next, guides };
  };
}
