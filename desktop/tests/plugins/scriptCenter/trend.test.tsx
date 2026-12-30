import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Trend } from "../../../src/plugins/scriptCenter/overview/Trend.tsx";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("切换趋势时段时按天呈现提示，清空后不留旧的悬停区域", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 0, 30, 12));
  const today = {
    day: 20260130,
    scriptId: "test",
    count: 4,
    completed: 3,
    succeeded: 2,
    durationMs: 30,
  };
  const { rerender } = render(
    <Trend daily={[{ ...today, day: 20260101 }, today]} />,
  );
  const hints = () => screen.getByRole("img").querySelectorAll("[data-hint]");
  expect(hints()).toHaveLength(7);
  expect(hints()[6]).toHaveAttribute(
    "data-hint",
    "今天 · 运行 4 次，成功 2，失败 1，停止 1",
  );
  fireEvent.click(screen.getByRole("combobox", { name: "趋势时段" }));
  fireEvent.click(screen.getByRole("option", { name: "近 30 天" }));
  expect(hints()).toHaveLength(30);
  expect(hints()[0]).toHaveAttribute(
    "data-hint",
    expect.stringContaining("1/1 · 运行 4 次"),
  );
  expect(hints()[1]).toHaveAttribute(
    "data-hint",
    expect.stringContaining("1/2 · 运行 0 次"),
  );
  rerender(<Trend daily={[]} />);
  expect(screen.getByText("这段时间还没有运行脚本")).toBeVisible();
  expect(hints()).toHaveLength(0);
});
