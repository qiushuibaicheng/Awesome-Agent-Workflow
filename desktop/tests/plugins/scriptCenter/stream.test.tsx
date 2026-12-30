import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ScriptOutput,
  ScriptRunResult,
} from "../../../src/plugins/host/types.ts";
import { Output } from "../../../src/plugins/scriptCenter/runs/RunDialogs.tsx";
import { ready, source, testHost, deferred, success } from "./fixture.ts";

afterEach(cleanup);
async function setup() {
  const done = deferred<ScriptRunResult>();
  let output: ((chunk: ScriptOutput) => void) | undefined;
  const aborted = vi.fn();
  const center = await ready(
    testHost(undefined, {
      run: (_request, signal, onOutput) => {
        signal.addEventListener("abort", aborted);
        output = onOutput;
        return done.promise;
      },
    }),
  );
  center.importFiles([source], null);
  await center.requestRun(center.state().selectedId!, "detail");
  const prompt = center.state().overlay;
  if (prompt?.kind !== "run") throw Error("缺少运行确认");
  center.confirmRun(prompt.launch);
  const active = center.state().active!;
  const emit = (text: string) =>
    act(() => output?.({ stream: "stdout", text }));
  const finish = async () => {
    done.resolve(success);
    await act(async () => {
      await center.shutdown();
    });
    center.dispose();
  };
  return { center, active, emit, aborted, finish };
}

it("输出数据仅通知自己的视图。停止后迟到的数据不再进入旧的日志", async () => {
  const { center, active, emit, finish } = await setup();
  const updates = vi.fn();
  const off = center.store.subscribe(updates);
  render(<Output active={active} center={center} />);
  for (let i = 0; i < 75; i++) emit("记录" + i + "\n");
  expect(screen.getByLabelText("运行输出")).toHaveTextContent("记录74");
  expect(updates).not.toHaveBeenCalled();
  off();
  await finish();
  emit("旧任务尾声");
  expect(active.output.getState().stdout).not.toContain("旧任务尾声");
});
it("滚动离开底部时不抢走阅读位置，放大后可停止并恢复", async () => {
  const { center, active, emit, aborted, finish } = await setup();
  render(<Output active={active} center={center} />);
  const pane = document.querySelector<HTMLDivElement>("[data-run-log]")!;
  Object.defineProperties(pane, {
    scrollHeight: { value: 850 },
    clientHeight: { value: 100 },
  });
  emit("第一行\n");
  expect(pane.scrollTop).toBe(850);
  pane.scrollTop = 210;
  fireEvent.scroll(pane);
  emit("第二行\n");
  expect(pane.scrollTop).toBe(210);
  fireEvent.click(screen.getByRole("button", { name: "回到底部" }));
  expect(pane.scrollTop).toBe(850);
  fireEvent.click(screen.getByRole("button", { name: "放大运行输出" }));
  emit("第三行\n");
  expect(
    screen.getByRole("dialog", { name: "运行输出详情" }),
  ).toHaveTextContent("第三行");
  fireEvent.click(screen.getByRole("button", { name: "停止" }));
  expect(aborted).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "还原运行输出" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByLabelText("运行输出")).toHaveTextContent("第三行");
  await finish();
});
