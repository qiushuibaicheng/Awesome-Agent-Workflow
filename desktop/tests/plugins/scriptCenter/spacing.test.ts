import { expect, it } from "vitest";
import { emptyView } from "../../../src/plugins/scriptCenter/library/model.ts";
import { parseView } from "../../../src/plugins/scriptCenter/library/storage.ts";
import {
  baseTiles,
  currentTiles,
  endOf,
  place,
  removeBlankRows,
  scriptKey,
  split,
  storeLayout,
} from "../../../src/plugins/scriptCenter/overview/layout.ts";
import type { Tile } from "../../../src/plugins/scriptCenter/types.ts";
import { randomUser } from "./random.ts";

function reopen(tiles: readonly Tile[]) {
  const saved = storeLayout(emptyView(), tiles, "布局");
  return currentTiles(parseView(JSON.stringify(saved)));
}

it("把通栏拖到顶部再拖回，松手、退出编辑和重载都不累积顶部空白", () => {
  for (const initial of [
    baseTiles(),
    split(baseTiles(), ["a", "b", "c", "d", "e"]),
  ]) {
    const recent = initial.find((t) => t.key === "recent")!;
    let current: readonly Tile[] = initial;
    for (const y of [0, 8, 20, 64, 0, 64, 20, 8]) {
      const top = place(current, { ...recent, y });
      expect(top[0]).toMatchObject({ key: "recent", y });
      expect(top[1]?.y).toBe(endOf(top[0]!));
      current = reopen(place(reopen(top), recent));
      expect(current).toEqual(initial);
    }
  }
});

it("重载后只压缩回填整排必需的顶边距，放不下的下一排不影响已回填的卡片", () => {
  const [trend, quick, recent] = baseTiles() as [Tile, Tile, Tile];
  const top = { ...recent, y: 20 };
  const row = [trend, quick].map((t) => ({ ...t, y: endOf(top) }));
  const partly = place(reopen([top, ...row]), { ...top, y: 360 });
  expect(partly.map((t) => t.y)).toEqual([8, 8, 360]);

  const y = endOf(row[0]!);
  const nextRow: Tile[] = [
    { ...trend, key: "failures", y, height: 116 },
    { ...quick, key: scriptKey("long"), y },
  ];
  const moved = place(reopen([top, ...row, ...nextRow]), { ...top, y: 488 });
  expect(moved.slice(0, 2)).toEqual(
    [trend, quick].map((t) => ({ ...t, y: 20 })),
  );
});

it("连续调整同一张卡按最初布局计算，返回时其他卡片的手工间隔精确复原", () => {
  const [trend, quick, recent] = baseTiles() as [Tile, Tile, Tile];
  const initial = [
    { ...trend, y: 51 },
    { ...quick, y: 82 },
    { ...recent, y: 473 },
  ];
  const start = initial[2]!;
  const moved = place(initial, { ...start, y: 0 });
  const resized = place(
    moved,
    { ...start, x: 9, y: 42, width: 37, height: 650 },
    initial,
  );
  expect(place(resized, { ...start, y: 480 }, initial)).toEqual([
    ...initial.slice(0, 2),
    { ...start, y: 480 },
  ]);
  expect(place(resized, start, initial)).toBe(initial);
  expect(place(resized, resized[0]!, initial)).toBe(resized);
  expect(initial.map((t) => t.y)).toEqual([51, 82, 473]);
});

it("重载后只回填紧贴顶部卡片且整体放得下的行，保留原有自定义空行", () => {
  const [trend, quick, recent] = baseTiles() as [Tile, Tile, Tile];
  const top = { ...recent, y: 20 };
  const start = endOf(top);
  const row = [
    { ...trend, y: start },
    { ...quick, y: start, height: 120 },
  ];
  const last: Tile = { ...trend, key: "failures", y: start + 980 };
  const restored = place([top, ...row, last], { ...top, y: 900 });
  expect(restored.map((t) => [t.key, t.y])).toEqual([
    ["trend", 20],
    ["quick", 20],
    ["recent", 900],
    ["failures", last.y],
  ]);
  const separated = row.map((t) => ({ ...t, y: t.y + 21 }));
  expect(place([top, ...separated], { ...top, y: 900 }).slice(0, 2)).toEqual(
    separated,
  );
  const tooSmall = place([top, ...row], { ...top, y: 300 });
  expect(tooSmall[0]).toMatchObject({ key: "recent", y: 300 });
});

it("旧起点无法覆盖之后的增删或其他组件的折叠改动", () => {
  const original = baseTiles();
  const target = { ...original[2]!, y: 0 };
  const moved = place(original, target);
  for (const latest of [
    moved.slice(0, 2),
    moved.map((t) =>
      t.key === "quick" ? { ...t, key: scriptKey("added") } : t,
    ),
    moved.map((t) => (t.key === "trend" ? { ...t, folded: true } : t)),
  ]) {
    expect(place(latest, original[2]!, original)).toEqual(
      place(latest, original[2]!),
    );
  }
});

it("清理旧方案只去除横贯整幅画布的空白，保留横坐标、错落、折叠和既有间距", () => {
  const [trend, quick, recent] = baseTiles() as [Tile, Tile, Tile];
  const broken: Tile[] = [
    { ...trend, x: 1, y: 352, width: 20 },
    { ...quick, y: 440, folded: true },
    { ...quick, key: "failures", y: 508, height: 220 },
    { ...recent, y: 940 },
    { ...quick, key: scriptKey("tail"), y: 1800, folded: true },
  ];
  const fixed = removeBlankRows(reopen(broken));
  expect(fixed).toEqual(
    broken.map((t, i) => ({ ...t, y: [0, 88, 156, 392, 780][i] })),
  );
  expect(reopen(fixed)).toEqual(fixed);
  expect(removeBlankRows(fixed)).toBe(fixed);
  expect(removeBlankRows([])).toEqual([]);
});

it("多组随机移动、折叠和缩放后拖回起点，方案与最初一致", () => {
  const { pick, next } = randomUser(0x9184);
  const initial = split(
    baseTiles(),
    Array.from({ length: 24 }, (_, i) => String(i)),
  );
  for (let round = 0; round < 60; round++) {
    const active = pick(initial);
    let tiles = initial;
    for (let i = 0; i < 10; i++) {
      tiles = place(
        tiles,
        {
          ...active,
          x: next(48),
          y: next(1450),
          width: 10 + next(39),
          height: 116 + next(480),
          folded: next(5) === 0,
        },
        initial,
      );
    }
    expect(place(tiles, active, initial)).toEqual(initial);
  }
});
