import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { baseTiles } from "../../../src/plugins/scriptCenter/overview/layout.ts";
import { useCanvasGesture } from "../../../src/plugins/scriptCenter/overview/useCanvasGesture.ts";
import type { Tile } from "../../../src/plugins/scriptCenter/types.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mount(mode: "move" | "size" | "left" = "move") {
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
  });
  const original = baseTiles().slice(0, 1);
  const commit = vi.fn<(tiles: readonly Tile[]) => void>();
  const tap = vi.fn();
  const preview = vi.fn<(tiles?: readonly Tile[]) => void>();
  const begin = vi.fn();
  function Board() {
    const {
      board,
      viewport,
      temporary,
      beginGesture,
      moveGesture,
      endGesture,
    } = useCanvasGesture(original, commit);
    useEffect(() => {
      preview(temporary?.tiles);
    }, [temporary]);
    useEffect(() => {
      begin(beginGesture);
    }, [beginGesture]);
    return (
      <div ref={viewport}>
        <div
          ref={board}
          data-testid="board"
          onPointerDown={(ev) => beginGesture(ev, original[0]!, mode, tap)}
          onPointerMove={moveGesture}
          onPointerUp={(ev) => endGesture(ev, true)}
          onPointerCancel={(ev) => endGesture(ev, false)}
        />
      </div>
    );
  }
  const board = render(<Board />).getByTestId("board");
  const viewport = board.parentElement!;
  // 48 列，每列 20 像素，末列不留 14 像素间距。
  Object.defineProperties(board, {
    clientWidth: { value: 946 },
    setPointerCapture: { value: vi.fn() },
  });
  viewport.getBoundingClientRect = () => new DOMRect(0, 0, 960, 480);
  const point = (clientX: number, clientY = 200) => ({
    clientX,
    clientY,
    isPrimary: true,
    pointerId: 1,
    button: 0,
  });
  fireEvent.pointerDown(board, point(300));
  preview.mockClear();
  return {
    original,
    preview,
    commit,
    tap,
    begin,
    viewport,
    move: (x: number, y?: number) => fireEvent.pointerMove(board, point(x, y)),
    up: (x: number, y?: number) => fireEvent.pointerUp(board, point(x, y)),
    cancel: () => fireEvent.pointerCancel(board, point(300)),
  };
}

function frame() {
  act(() => {
    vi.advanceTimersToNextFrame();
  });
}

it("停在同一格或贴边时复用预览，移回原位松手不触发点击", () => {
  const g = mount();
  for (const x of [318, 320, 322, 329]) {
    g.move(x);
    frame();
  }
  expect(g.preview).toHaveBeenCalledTimes(1);
  expect(g.preview.mock.lastCall?.[0]?.[0]?.x).toBe(1);
  for (const x of [250, 200, 300]) {
    g.move(x);
    frame();
  }
  expect(g.preview).toHaveBeenCalledTimes(2);
  expect(g.preview.mock.lastCall?.[0]).toBe(g.original);
  expect(g.begin).toHaveBeenCalledTimes(1);
  g.up(300);
  expect(g.tap).not.toHaveBeenCalled();
  expect(g.commit.mock.lastCall?.[0]).toBe(g.original);
});

it.each([true, false])("以松手坐标提交，动画帧已执行 %s", (painted) => {
  const g = mount();
  g.move(320);
  if (painted) frame();
  g.up(360, 217);
  frame();
  expect(g.commit).toHaveBeenCalledTimes(1);
  expect(g.commit.mock.lastCall?.[0][0]).toMatchObject({ x: 3, y: 16 });
  expect(g.preview.mock.lastCall?.[0]).toBeUndefined();
});

it("在同一格内仍会逐帧向下滚动，跨格后更新预览，取消时停止", () => {
  const g = mount();
  g.move(300, 439);
  frame();
  const first = g.viewport.scrollTop;
  frame();
  expect(g.viewport.scrollTop).toBeGreaterThan(first);
  expect(g.preview).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 12; i++) frame();
  expect(g.preview.mock.lastCall?.[0]?.[0]?.y).toBeGreaterThan(240);
  g.cancel();
  const stopped = g.viewport.scrollTop;
  frame();
  expect(g.viewport.scrollTop).toBe(stopped);
  expect(g.commit).not.toHaveBeenCalled();
});

it("缩放到宽度上限时只更新一次，离开上限后按松手位置计算", () => {
  const g = mount("size");
  for (const x of [760, 780, 800]) {
    g.move(x);
    frame();
  }
  expect(g.preview).toHaveBeenCalledTimes(1);
  g.up(500);
  expect(g.commit.mock.lastCall?.[0][0]?.width).toBe(38);
});

it("轻点标题不产生布局变更", () => {
  const g = mount();
  g.move(301, 201);
  g.up(302);
  expect(g.tap).toHaveBeenCalledOnce();
  expect(g.commit).not.toHaveBeenCalled();
  expect(g.preview).not.toHaveBeenCalled();
});
