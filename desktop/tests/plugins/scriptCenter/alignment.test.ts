import { expect, it } from "vitest";
import { createAlignment } from "../../../src/plugins/scriptCenter/overview/alignment.ts";
import {
  baseTiles,
  endOf,
  place,
  visibleHeight,
} from "../../../src/plugins/scriptCenter/overview/layout.ts";
import type { Tile } from "../../../src/plugins/scriptCenter/types.ts";

const initial = baseTiles();
const trend = initial[0]!,
  quick = initial[1]!,
  recent = initial[2]!;
const width = 946;

it("拖动时纵向在六像素内吸附，移开即放开；横向居中考虑列间距", () => {
  const align = createAlignment(initial, quick, "move");
  const { next, guides } = align({ ...quick, x: 14, y: 6 }, width);
  expect(next).toMatchObject({ x: 14, y: 0 });
  expect(guides).toEqual({ vertical: width / 2, horizontal: 0 });
  expect(align({ ...quick, y: 7 }, width).next.y).toBe(7);
  expect(align({ ...quick, y: 7 }, width).guides.horizontal).toBeUndefined();
  expect(align({ ...quick, y: 348 }, width).next.y).toBe(endOf(trend));
});
it("拖回原位后还原挤走的两张卡片，重新打开后也对齐旧间隔", () => {
  const top = { ...recent, y: 0 };
  const placed = place(initial, top);
  for (const basis of [initial, undefined]) {
    const align = createAlignment(placed, top, "move", basis);
    const { next, guides } = align({ ...top, y: 348 }, width);
    expect(guides.vertical).toBe(width / 2);
    expect(guides.horizontal).toBe(recent.y);
    expect(next).toEqual(recent);
    expect(place(placed, next, basis)).toEqual(initial);
    expect(align({ ...top, y: 336 }, width).next).toEqual(recent);
    expect(align({ ...top, y: 344 }, width).next).toEqual(recent);
    expect(align({ ...top, y: 360 }, width).next.y).toBe(360);
  }
});
it("重载后顶部卡片稍有留白，拖回行间距内仍可定位", () => {
  for (const y of [8, 20, 64]) {
    const top = { ...recent, y };
    const placed = place(initial, top);
    const align = createAlignment(placed, top, "move");
    const { next, guides } = align({ ...top, y: 344 }, width);
    expect(guides.horizontal).toBe(recent.y);
    expect(place(placed, next)).toEqual(initial);
  }
});
it.each(["left", "size"] as const)(
  "从 %s 拉伸时底边可贴齐，折叠卡片用屏幕实际高度",
  (mode) => {
    const short: Tile = { ...trend, height: 200 };
    const align = createAlignment([short, quick], short, mode);
    const { next, guides } = align({ ...short, height: 340 }, width);
    expect(next.height).toBe(quick.height);
    expect(guides.horizontal).toBe(quick.height);
    expect(guides.vertical).toBe(mode === "left" ? 0 : 546);
    const folded = { ...quick, folded: true, y: 250 };
    const match = createAlignment(
      [short, folded],
      short,
      mode,
    )({ ...short, height: 300 }, width);
    expect(match.next.height).toBe(folded.y + visibleHeight(folded));
  },
);
it("精调后的奇数像素也能对齐，负坐标及超限尺寸不参与吸附", () => {
  const target = { ...quick, y: 361, height: 336 };
  const align = createAlignment([trend, target], trend, "move");
  expect(align({ ...trend, y: 364 }, width).next.y).toBe(361);
  const resize = createAlignment(
    [trend, { ...quick, y: 0, height: 112 }],
    trend,
    "size",
  );
  expect(resize({ ...trend, height: 116 }, width).next.height).toBe(116);
});

it("横向拖动与回到起点不覆盖刚微调的高度或纵坐标", () => {
  const item = { ...trend, y: 3, height: 333, width: 24 };
  const layout = [item, quick, recent];
  for (const mode of ["move", "size", "left"] as const) {
    const align = createAlignment(layout, item, mode, initial);
    const changed =
      mode === "move" ? { ...item, x: 1 } : { ...item, width: 23 };
    expect(align(changed, width).next).toEqual(changed);
    expect(align(item, width).next).toEqual(item);
  }
});
