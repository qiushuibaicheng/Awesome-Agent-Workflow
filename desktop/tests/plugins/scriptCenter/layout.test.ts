import { describe, expect, it } from "vitest";
import { emptyView } from "../../../src/plugins/scriptCenter/library/model.ts";
import { parseView } from "../../../src/plugins/scriptCenter/library/storage.ts";
import {
  baseTiles,
  addTile,
  arrange,
  currentTiles,
  endOf,
  place,
  resize,
  sameLayout,
  scriptKey,
  split,
  storeLayout,
} from "../../../src/plugins/scriptCenter/overview/layout.ts";
import type { Tile, TileKey } from "../../../src/plugins/scriptCenter/types.ts";
import { randomUser } from "./random.ts";

const sample = ["语音", "数据", "项目", "日志", "文件"];
function tile(tiles: readonly Tile[], key: TileKey) {
  const t = tiles.find((c) => c.key === key);
  if (!t) throw new Error("找不到卡片 " + key);
  return t;
}
describe("概览和画布的边界", () => {
  it("沿用两张上方卡片和底部通栏，拆分常用不挪走趋势图", () => {
    const initial = baseTiles();
    expect(initial.map((t) => t.key)).toEqual(["trend", "quick", "recent"]);
    const next = split(initial, sample);
    expect(next).toHaveLength(7);
    expect(next[0]).toEqual(initial[0]);
    expect(next.slice(1, 3).map((t) => t.x)).toEqual([28, 28]);
    expect(next.slice(3, 6).map((t) => t.x)).toEqual([0, 16, 32]);
    expect(next[6]?.y).toBe(544);
    expect(split(next, sample)).toBe(next);
    expect(baseTiles()).toEqual(initial);
  });
  it("左侧缩放固定右边，右侧缩放固定左边，不会溢出边界", () => {
    const item = tile(baseTiles(), "quick");
    expect(resize(item, "left", -6, 40)).toMatchObject({
      x: 22,
      width: 26,
      height: 376,
    });
    expect(resize(item, "left", -120, -470)).toMatchObject({
      x: 0,
      width: 48,
      height: 116,
    });
    expect(resize(item, "left", 90, 2000)).toMatchObject({
      x: 38,
      width: 10,
      height: 1600,
    });
    expect(resize(item, "size", 10, 0)).toEqual(item);
    expect(resize(item, "size", -60, 0)).toMatchObject({ x: 28, width: 10 });
  });
  it("两张等宽卡片相互交换，后面的卡片不应跳动", () => {
    const all = split(baseTiles(), sample);
    const a = tile(all, scriptKey(sample[0]!)),
      b = tile(all, scriptKey(sample[1]!));
    const swapped = place(all, { ...a, y: b.y });
    expect(tile(swapped, b.key).y).toBe(a.y);
    expect(tile(swapped, a.key).y).toBe(b.y);
    expect(swapped.slice(3)).toEqual(all.slice(3));
    expect(place(all, a)).toBe(all);
  });
  it("从最右侧拖动窄卡片覆盖宽卡片时，不把宽卡交换到越界的旧位置", () => {
    const original = baseTiles();
    const result = place(original, { ...tile(original, "quick"), x: 0 });
    checkLayout(result, new Set(original.map((t) => t.key)));
    expect(tile(result, "trend").x).toBe(20);
  });
  it("缩小时不跨越左边界，添加和自动排列可用已腾出的空间", () => {
    const prev = baseTiles();
    const trend = tile(prev, "trend");
    const resize = place(prev, {
      ...trend,
      x: -50,
      y: -5,
      width: 1,
      height: 24,
    });
    expect(resize[0]).toMatchObject({ x: 0, y: 0, width: 10, height: 116 });
    const plus = addTile(resize, scriptKey("example"));
    expect(tile(plus, scriptKey("example"))).toMatchObject({ x: 10, y: 0 });
    expect(addTile(plus, "trend")).toBe(plus);
    const folded = place(prev, { ...trend, folded: true });
    expect(tile(folded, "trend").height).toBe(trend.height);
    const reopened = place(folded, trend);
    expect(sameLayout(reopened, prev)).toBe(true);
    expect(arrange([{ ...trend, y: 500 }])).toEqual([trend]);
  });
  it("从默认布局保存、另存为、应用、恢复默认保留具名副本，不能误覆盖", () => {
    const base = emptyView();
    const first = storeLayout(base, baseTiles(), "开发");
    expect(first.layoutId).toBe(first.layouts[0]?.id);
    const next = storeLayout(first, addTile(baseTiles(), "failures"));
    expect(next.layouts).toHaveLength(1);
    expect(currentTiles(first)).toEqual(baseTiles());
    expect(currentTiles(next)).toHaveLength(4);
    const duplicate = storeLayout(next, currentTiles(next), "个人");
    expect(duplicate.layouts).toHaveLength(2);
    expect(() => storeLayout(duplicate, [])).toThrow(/保留/);
    expect(() => storeLayout(duplicate, baseTiles(), " 开发 ")).toThrow(
      /已使用/,
    );
    expect(() => storeLayout(duplicate, baseTiles(), "默认布局")).toThrow(
      /已使用/,
    );
    const reset = { ...duplicate, layoutId: null };
    expect(currentTiles(reset)).toEqual(baseTiles());
    expect(reset.layouts).toHaveLength(2);
    const third = storeLayout(reset, addTile(baseTiles(), "artifacts"));
    expect(third.layouts.at(-1)?.name).toBe("我的概览");
    expect(
      storeLayout({ ...third, layoutId: null }, baseTiles()).layouts.at(-1)
        ?.name,
    ).toBe("我的概览 2");
    expect(parseView(JSON.stringify(third))).toEqual(third);
  });
  it("移除常用区后再次批量拆分与逐张添加等价，保留已有位置并填补空隙", () => {
    const existing = split(baseTiles(), sample).filter((t) => t.x !== 16);
    const ids = [...sample, ...Array.from({ length: 45 }, (_, i) => String(i))];
    const expected = ids.reduce<readonly Tile[]>(
      (tiles, id) => addTile(tiles, scriptKey(id)),
      existing,
    );
    expect(split(existing, ids)).toEqual(expected);
  });
  it("连续同尺寸、混排和折叠后自动排列与从头逐行搜索等价", () => {
    const { next } = randomUser(0x110035);
    const order = (a: Tile, b: Tile) => a.y - b.y || a.x - b.x;
    for (let sample = 0; sample < 30; sample++) {
      const tiles: Tile[] = Array.from({ length: 24 }, (_, i) => ({
        key: scriptKey(String(i)),
        x: 0,
        y: i * 500,
        width: i % 7 < 5 ? 16 : 10 + next(39),
        height: i % 7 < 5 ? 176 : 116 + next(340),
        folded: sample % 3 === 0 || (sample % 3 === 1 && next(4) === 0),
      }));
      const expected: Tile[] = [];
      for (const t of tiles) expected.push(firstSpace(t, expected));
      expect(arrange(tiles.reverse())).toEqual(expected.sort(order));
    }
  });
});

// 独立穷举已有卡片的下沿和每个列起点，始终从首行首列开始。
function firstSpace(tile: Tile, placed: Tile[]): Tile {
  for (const y of [0, ...placed.map(endOf)].sort((a, b) => a - b)) {
    for (let x = 0; x + tile.width <= 48; x++) {
      const candidate = { ...tile, x, y };
      if (
        placed.every(
          (p) =>
            x + tile.width <= p.x ||
            p.x + p.width <= x ||
            endOf(candidate) <= p.y ||
            endOf(p) <= y,
        )
      )
        return candidate;
    }
  }
  throw new Error("找不到空位");
}

function checkLayout(tiles: readonly Tile[], keys: ReadonlySet<TileKey>) {
  const found = new Set<TileKey>();
  const bottom = (t: Tile) => t.y + (t.folded ? 52 : t.height) + 16;
  for (const [i, a] of tiles.entries()) {
    if (found.has(a.key) || !keys.has(a.key))
      throw Error("重复或多余的卡片 " + a.key);
    found.add(a.key);
    if (
      ![a.x, a.y, a.height, a.width].every(Number.isInteger) ||
      a.x < 0 ||
      a.y < 0 ||
      a.width < 10 ||
      a.x + a.width > 48 ||
      a.height < 116 ||
      a.height > 1600
    )
      throw Error("越界 " + JSON.stringify(a));
    for (const b of tiles.slice(0, i)) {
      if (a.x + a.width <= b.x || b.x + b.width <= a.x) continue;
      if (bottom(a) > b.y && bottom(b) > a.y)
        throw Error("重叠 " + JSON.stringify([a, b]));
    }
  }
  if (found.size !== keys.size) throw Error("卡片丢失");
}

it("固定种子模拟 80 人各 150 次增减、跨区拖动、拉伸、折叠、拆分和紧凑排列", () => {
  const ids = Array.from({ length: 9 }, (_, i) => "script" + i);
  const choices: TileKey[] = [
    "trend",
    "quick",
    "recent",
    "failures",
    "artifacts",
    ...ids.map(scriptKey),
  ];
  for (let user = 0; user < 80; user++) {
    const seed = 0x9ac70000 + user;
    const { pick, next } = randomUser(seed);
    let tiles: readonly Tile[] = baseTiles();
    const expected = new Set(tiles.map((t) => t.key));
    for (let step = 1; step <= 150; step++) {
      const op = next(12);
      try {
        if (!tiles.length || op === 0) {
          const key = pick(choices);
          tiles = addTile(tiles, key);
          expected.add(key);
        } else if (op === 1) {
          const remove = pick(tiles);
          tiles = tiles.filter((t) => t !== remove);
          expected.delete(remove.key);
        } else if (op === 2) {
          const list = ids.slice(0, next(10));
          if (list.some((id) => !expected.has(scriptKey(id))))
            expected.delete("quick");
          for (const id of list) expected.add(scriptKey(id));
          tiles = split(tiles, list);
        } else if (op === 3) {
          tiles = arrange(tiles);
        } else {
          const t = pick(tiles);
          const changed =
            op === 4
              ? { ...t, folded: !t.folded }
              : op < 8
                ? { ...t, width: next(75) - 6.6, height: next(2200) - 200.1 }
                : { ...t, x: next(70) - 12.25, y: next(2200) - 80.9 };
          tiles = place(tiles, changed);
          const actual = tile(tiles, t.key);
          if (
            actual.folded !== changed.folded ||
            actual.y !== Math.max(0, Math.round(changed.y))
          )
            throw Error("目标没有跟随指针或折叠状态丢失");
        }
        checkLayout(tiles, expected);
      } catch (cause) {
        throw new Error(`随机种子 ${seed} 步骤 ${step} 操作 ${op}`, { cause });
      }
    }
  }
});
