import type { LibraryView, Tile, TileKey } from "../types.ts";
import { cleanName, newId } from "../library/model.ts";

export const columns = 48;
export const cardGap = 14;
// 虚拟列步长把间距算进去，画布本身与标题行等宽，最右一列没有多余的滚动区域。
export function tileBounds(tile: Tile) {
  const left = tile.x / columns;
  const width = tile.width / columns;
  return {
    left: left === 0 ? "0%" : `calc(${left * 100}% + ${left * cardGap}px)`,
    width:
      width === 1
        ? "100%"
        : `calc(${width * 100}% - ${(1 - width) * cardGap}px)`,
    top: tile.y,
    height: visibleHeight(tile),
  };
}
export const collapsedHeight = 52;
export const minimumWidth = 10;
export const baseTiles = (): Tile[] => [
  { key: "trend", x: 0, y: 0, width: 28, height: 336, folded: false },
  { key: "quick", x: 28, y: 0, width: 20, height: 336, folded: false },
  { key: "recent", x: 0, y: 352, width: 48, height: 372, folded: false },
];
export function visibleHeight(tile: Tile) {
  return tile.folded ? collapsedHeight : tile.height;
}
export const endOf = (tile: Tile) => tile.y + visibleHeight(tile) + 16;
export const scriptKey = (id: string): TileKey => `script:${id}`;

export const minimumHeight = 116;
export const maxHeight = 1600;
const order = (a: Tile, b: Tile) => a.y - b.y || a.x - b.x;
const clamp = (v: number, min: number, max: number) =>
  Math.min(Math.max(Math.round(v), min), max);
function collision(a: Tile, b: Tile) {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < endOf(b) &&
    b.y < endOf(a)
  );
}

/** 尝试在当前行横向挪动，再试下一条可用的分界线。保持最近的空位，避免整列向下推。 */
function fit(others: readonly Tile[], start: Tile): Tile {
  let y = start.y;
  for (;;) {
    const intervals = others.filter(
      (t) => t.y < y + visibleHeight(start) + 16 && endOf(t) > y,
    );
    intervals.sort((a, b) => a.x - b.x);
    let left = 0,
      best: number | undefined,
      nextY = Infinity;
    function gap(right: number) {
      if (right - left < start.width) return;
      const x = clamp(start.x, left, right - start.width);
      if (
        best === undefined ||
        Math.abs(start.x - x) < Math.abs(start.x - best)
      )
        best = x;
    }
    for (const item of intervals) {
      gap(item.x);
      left = Math.max(left, item.x + item.width);
      nextY = Math.min(nextY, endOf(item));
    }
    gap(columns);
    if (best !== undefined) return { ...start, x: best, y };
    y = nextY;
  }
}
function newTile(key: TileKey): Tile {
  const script = key.startsWith("script:");
  return {
    key,
    x: 0,
    y: 0,
    width: script ? 16 : 24,
    height: script ? 176 : 304,
    folded: false,
  };
}
export function addTile(tiles: readonly Tile[], key: TileKey): readonly Tile[] {
  if (tiles.some((t) => t.key === key)) return tiles;
  return [...tiles, fit(tiles, newTile(key))].sort(order);
}

function pack(placed: Tile[], pending: readonly Tile[]) {
  let previous: Tile | undefined;
  let first = 0;
  for (const t of pending) {
    // 上一张同尺寸卡片已排除更靠前的空位。只增不删时，这些位置仍然放不下。
    const y =
      previous &&
      t.width === previous.width &&
      visibleHeight(t) === visibleHeight(previous)
        ? previous.y
        : 0;
    // 跳过已经结束的行，连续排放等尺寸卡片时只需检测当前行。
    if (!y) first = 0;
    while (first < placed.length && endOf(placed[first]!) <= y) first++;
    previous = fit(first ? placed.slice(first) : placed, { ...t, x: 0, y });
    placed.push(previous);
  }
  return placed.sort(order);
}

/** 拆分时先填原卡片所在区域，其余整排插入下方，原有其他卡片只在有必要时移动。 */
export function split(
  tiles: readonly Tile[],
  ids: readonly string[],
): readonly Tile[] {
  const present = new Set(tiles.map((t) => t.key));
  const keys = [...new Set(ids.map(scriptKey))].filter((k) => !present.has(k));
  if (!keys.length) return tiles;
  const quick = tiles.find((t) => t.key === "quick");
  if (!quick) return pack([...tiles], keys.map(newTile));
  const height = visibleHeight(quick);
  const cols = Math.max(1, Math.floor(quick.width / 15));
  const rows = Math.max(1, Math.floor((height + 16) / 160));
  const inPanel = Math.min(keys.length, cols * rows);
  const cardHeight = clamp(
    Math.floor((height + 16) / Math.ceil(inPanel / cols)) - 16,
    minimumHeight,
    240,
  );
  const startY = Math.max(
    endOf(quick),
    quick.y + Math.ceil(inPanel / cols) * (cardHeight + 16),
  );
  const placed = keys.map((key, i): Tile => {
    if (i >= inPanel)
      return {
        key,
        x: ((i - inPanel) % 3) * 16,
        y: startY + Math.floor((i - inPanel) / 3) * 192,
        width: 16,
        height: 176,
        folded: false,
      };
    const col = i % cols,
      row = Math.floor(i / cols);
    const count = Math.min(inPanel - row * cols, cols);
    const left = Math.round((col * quick.width) / count),
      right = Math.round(((col + 1) * quick.width) / count);
    return {
      key,
      x: quick.x + left,
      y: quick.y + row * (cardHeight + 16),
      width: right - left,
      height: cardHeight,
      folded: false,
    };
  });
  for (const t of tiles.filter((t) => t !== quick).sort(order)) {
    placed.push(placed.some((p) => collision(t, p)) ? fit(placed, t) : t);
  }
  return placed.sort(order);
}
/** 缩放只改变拖动的边，对边固定；从左侧拖动可以加宽贴右放置的卡片。 */
export function resize(
  item: Tile,
  side: "left" | "size",
  dx: number,
  dy: number,
): Tile {
  const left = side === "left";
  const max = left ? item.x + item.width : columns - item.x;
  const width = clamp(item.width + (left ? -dx : dx), minimumWidth, max);
  return {
    ...item,
    x: left ? item.x + item.width - width : item.x,
    width,
    height: clamp(item.height + dy, minimumHeight, maxHeight),
  };
}
export function constrainTile(changed: Tile): Tile {
  const width = clamp(changed.width, minimumWidth, columns);
  return {
    ...changed,
    width,
    height: clamp(changed.height, minimumHeight, maxHeight),
    x: clamp(changed.x, 0, columns - width),
    y: Math.max(0, Math.round(changed.y)),
  };
}
/** 仅消除横贯整幅画布的空行，卡片的列、宽高和同一区域内的错落关系不变。 */
export function removeBlankRows(tiles: readonly Tile[]): readonly Tile[] {
  const ordered = [...tiles].sort(order);
  let bottom = 0;
  let removed = 0;
  for (let i = 0; i < ordered.length; i++) {
    const tile = ordered[i]!;
    removed += Math.max(0, tile.y - bottom);
    bottom = Math.max(bottom, endOf(tile));
    if (removed) ordered[i] = { ...tile, y: tile.y - removed };
  }
  return removed ? ordered : tiles;
}

// 重新打开方案时没有上次手势的起点。顶卡向下拖时，若下方是紧贴它的整排卡片，
// 将能完整放进空位的区域原样上移。遇到原有空行或部分放不下的一排就停止。
function fillTop(rest: Tile[], previous: Tile, next: Tile) {
  const start = endOf(previous);
  if (
    next.y <= previous.y ||
    next.width !== previous.width ||
    next.height !== previous.height ||
    next.folded !== previous.folded ||
    rest[0]?.y !== start
  )
    return;
  let shift = start - previous.y;
  let bottom = start;
  let count = 0;
  for (let i = 0; i < rest.length; i++) {
    const tile = rest[i]!;
    if (tile.y > bottom) break;
    bottom = Math.max(bottom, endOf(tile));
    if (bottom - start > next.y) break;
    if (i + 1 === rest.length || rest[i + 1]!.y >= bottom) {
      // 仅当整排能放下时，按需压缩顶边距，避免差几像素就把整排挤到下方。
      shift = Math.max(shift, bottom - next.y);
      count = i + 1;
    }
  }
  for (let i = 0; i < count; i++) {
    const tile = rest[i]!;
    rest[i] = { ...tile, y: tile.y - shift };
  }
}

// 连续移动或缩放同一张卡时，其他卡片始终从第一次调整前的位置让位。
// 增删、折叠或改变其他卡片尺寸后，旧起点不再适用。
function canReuseBasis(
  tiles: readonly Tile[],
  basis: readonly Tile[],
  moving: TileKey,
) {
  if (tiles.length !== basis.length) return false;
  const originals = new Map(basis.map((t) => [t.key, t]));
  return tiles.every((t) => {
    const old = originals.get(t.key);
    return (
      old &&
      (t.key === moving ||
        (t.width === old.width &&
          t.height === old.height &&
          t.folded === old.folded))
    );
  });
}

export function place(
  tiles: readonly Tile[],
  changed: Tile,
  basis?: readonly Tile[],
): readonly Tile[] {
  const next = constrainTile(changed);
  const current = tiles.find((t) => t.key === changed.key);
  if (current && sameTile(current, next)) return tiles;
  const origin =
    basis && basis !== tiles && canReuseBasis(tiles, basis, next.key)
      ? basis
      : tiles;
  const previous =
    origin === tiles ? current : origin.find((t) => t.key === next.key);
  if (previous && sameTile(previous, next)) return origin;
  const rest = origin.filter((t) => t !== previous).sort(order);
  if (previous) fillTop(rest, previous, next);
  const hits = rest.filter((t) => collision(next, t));
  if (!hits.length) return [...rest, next].sort(order);
  const only = hits.length === 1 ? hits[0] : null;
  // 两张卡片对调时尽量复用原位置，防止在拖动起点留下空洞。
  if (
    only &&
    previous &&
    previous.width === next.width &&
    previous.height === next.height &&
    previous.folded === next.folded
  ) {
    const swap = { ...only, x: previous.x, y: previous.y };
    if (
      swap.x + swap.width <= columns &&
      !collision(swap, next) &&
      rest.every((t) => t === only || !collision(t, swap))
    )
      return [...rest.filter((t) => t !== only), swap, next].sort(order);
  }
  const placed = [next];
  // 待放卡片已按起始行排序，fit 只会在当前行或更低位置找空位。
  // 扫过的区域无需再参与后续碰撞，避免长画布每帧反复扫描所有上方卡片。
  const active = [next];
  for (const t of rest) {
    let count = 0;
    for (const p of active) if (endOf(p) > t.y) active[count++] = p;
    active.length = count;
    const slot = active.some((p) => collision(t, p)) ? fit(active, t) : t;
    active.push(slot);
    placed.push(slot);
  }
  return placed.sort(order);
}
export function arrange(tiles: readonly Tile[]): readonly Tile[] {
  return pack([], [...tiles].sort(order));
}
export const sameTile = (a: Tile, b: Tile) =>
  a.key === b.key &&
  a.x === b.x &&
  a.y === b.y &&
  a.width === b.width &&
  a.height === b.height &&
  a.folded === b.folded;
export function sameLayout(a: readonly Tile[], b: readonly Tile[]) {
  return (
    a === b ||
    (a.length === b.length && a.every((t, i) => !!b[i] && sameTile(t, b[i])))
  );
}
export function currentTiles(view: LibraryView) {
  return view.layouts.find((l) => l.id === view.layoutId)?.tiles ?? baseTiles();
}
export function storeLayout(
  view: LibraryView,
  tiles: readonly Tile[],
  asName?: string,
): LibraryView {
  if (!tiles.length) throw new Error("请至少保留一张卡片");
  const old =
    asName === undefined
      ? view.layouts.find((l) => l.id === view.layoutId)
      : undefined;
  let name =
    old?.name ?? (asName === undefined ? "我的概览" : cleanName(asName));
  const taken = () =>
    name === "默认布局" ||
    view.layouts.some(
      (l) => l.id !== old?.id && l.name.toLowerCase() === name.toLowerCase(),
    );
  if (asName !== undefined && taken()) throw new Error("此方案名称已使用");
  for (let i = 2; taken(); i++) name = "我的概览 " + i;
  const id = old?.id ?? newId();
  const layout = { id, name, tiles };
  return {
    ...view,
    layoutId: id,
    layouts: old
      ? view.layouts.map((l) => (l === old ? layout : l))
      : [...view.layouts, layout],
  };
}
