import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { Tile, TileKey } from "../types.ts";
import { createAlignment, type Guides, type GestureMode } from "./alignment.ts";
import {
  cardGap,
  columns,
  constrainTile,
  place,
  resize,
  sameTile,
} from "./layout.ts";

export type Placement = { key: TileKey; basis: readonly Tile[] };
interface Gesture {
  pointer: number;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  scrollLeft: number;
  scrollTop: number;
  tile: Tile;
  mode: GestureMode;
  basis?: readonly Tile[];
  align?: ReturnType<typeof createAlignment>;
  guides?: Guides;
  tap?: () => void;
  origin: readonly Tile[];
  last: readonly Tile[];
  previewTile?: Tile;
  previewWidth?: number;
  frame?: number;
  previousTime?: number;
}

function stop(g: Gesture | null) {
  if (g?.frame !== undefined) cancelAnimationFrame(g.frame);
}

// 鼠标停在可视区边缘时也要滚动。随距离和帧间隔调速，兼容高刷新率屏幕。
function distance(position: number, low: number, high: number, delta: number) {
  const margin = 42;
  const start = low + margin,
    end = high - margin;
  const penetration =
    position < start ? position - start : position > end ? position - end : 0;
  return Math.max(-1, Math.min(1, penetration / margin)) * delta * 0.78;
}

export function useCanvasGesture(
  editing: readonly Tile[] | null,
  update: (tiles: readonly Tile[], key: TileKey) => void,
  placement?: Placement,
) {
  const [temporary, setTemporary] = useState<{
    tiles: readonly Tile[];
    moving: TileKey;
    source: Tile;
    guides?: Guides;
    width: number;
  } | null>(null);
  const board = useRef<HTMLDivElement>(null),
    viewport = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  function cancelGesture() {
    stop(gesture.current);
    gesture.current = null;
    setTemporary(null);
  }
  useEffect(() => {
    window.addEventListener("blur", cancelGesture);
    return () => {
      window.removeEventListener("blur", cancelGesture);
      stop(gesture.current);
    };
  }, []);
  const beginGesture = useCallback(
    (
      ev: ReactPointerEvent<HTMLElement>,
      tile: Tile,
      mode: GestureMode,
      tap?: () => void,
    ) => {
      const scroll = viewport.current,
        panel = board.current;
      if (
        !editing ||
        !scroll ||
        !panel ||
        ev.button !== 0 ||
        gesture.current ||
        !ev.isPrimary
      )
        return;
      ev.preventDefault();
      ev.stopPropagation();
      panel.setPointerCapture(ev.pointerId);
      gesture.current = {
        pointer: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        clientX: ev.clientX,
        clientY: ev.clientY,
        origin: editing,
        basis: placement?.key === tile.key ? placement.basis : undefined,
        tap,
        tile,
        mode,
        scrollTop: scroll.scrollTop,
        scrollLeft: scroll.scrollLeft,
        last: editing,
      };
    },
    [editing, placement],
  );
  function updatePreview(g: Gesture, scroll: HTMLDivElement, width: number) {
    if (width <= 0) return false;
    const dx = Math.round(
      ((g.clientX - g.startX + scroll.scrollLeft - g.scrollLeft) /
        (width + cardGap)) *
        columns,
    );
    const dy =
      Math.round((g.clientY - g.startY + scroll.scrollTop - g.scrollTop) / 4) *
      4;
    const item = g.tile;
    const raw =
      g.mode === "move"
        ? constrainTile({ ...item, x: item.x + dx, y: item.y + dy })
        : resize(item, g.mode, dx, dy);
    g.align ??= createAlignment(g.origin, item, g.mode, g.basis);
    const { next, guides } = g.align(raw, width);
    // 同一吸附位置无需重复碰撞检测和渲染，边缘滚动仍由 paint 逐帧推进。
    const isSame = g.previewTile && sameTile(g.previewTile, next);
    if (isSame && width === g.previewWidth) return false;
    g.previewTile = next;
    g.previewWidth = width;
    g.guides = guides;
    if (!isSame) g.last = place(g.origin, next, g.basis);
    return true;
  }
  function paint(time: number) {
    const scroll = viewport.current,
      panel = board.current,
      g = gesture.current;
    if (!g || !scroll || !panel) return;
    g.frame = undefined;
    const bounds = scroll.getBoundingClientRect();
    const top =
      scroll.querySelector(".sc-tools")?.getBoundingClientRect().bottom ??
      bounds.top;
    const delta = Math.min(
      32,
      Math.max(0, time - (g.previousTime ?? time - 16)),
    );
    const dx = distance(g.clientX, bounds.left, bounds.right, delta);
    const dy = distance(g.clientY, top, bounds.bottom, delta);
    const left = scroll.scrollLeft,
      before = scroll.scrollTop;
    if (dx) scroll.scrollLeft += dx;
    if (dy) scroll.scrollTop += dy;
    const width = panel.clientWidth;
    if (updatePreview(g, scroll, width))
      setTemporary({
        tiles: g.last,
        moving: g.tile.key,
        source: g.tile,
        guides: g.guides,
        width,
      });
    if (scroll.scrollTop !== before || scroll.scrollLeft !== left) {
      g.previousTime = time;
      g.frame = requestAnimationFrame(paint);
    } else g.previousTime = undefined;
  }
  function moveGesture(ev: ReactPointerEvent) {
    const g = gesture.current;
    if (!g || g.pointer !== ev.pointerId) return;
    if (
      !g.previewTile &&
      Math.hypot(ev.clientX - g.startX, ev.clientY - g.startY) < 3 &&
      g.frame === undefined
    )
      return;
    // 即使拖回原位，松开时也不应触发标题点击。
    g.tap = undefined;
    g.clientX = ev.clientX;
    g.clientY = ev.clientY;
    if (g.frame === undefined) g.frame = requestAnimationFrame(paint);
  }
  function endGesture(ev: ReactPointerEvent, commit: boolean) {
    const g = gesture.current;
    if (!g || g.pointer !== ev.pointerId) return;
    const scroll = viewport.current,
      panel = board.current;
    const hasDragged =
      !!g.previewTile ||
      g.frame !== undefined ||
      Math.hypot(ev.clientX - g.startX, ev.clientY - g.startY) >= 3;
    if (commit && scroll && panel && hasDragged) {
      // 松手可能比最后一次 pointermove 更远，或发生在下一帧之前。
      g.clientX = ev.clientX;
      g.clientY = ev.clientY;
      updatePreview(g, scroll, panel.clientWidth);
    }
    cancelGesture();
    if (!commit || editing !== g.origin) return;
    if (g.tap && !hasDragged) g.tap();
    else update(g.last, g.tile.key);
  }
  return {
    board,
    viewport,
    temporary,
    cancelGesture,
    beginGesture,
    moveGesture,
    endGesture,
  };
}
