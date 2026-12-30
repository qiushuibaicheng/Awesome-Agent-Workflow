import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "../../helpers/workbenchOwner.ts";
import { startSdkRuntime } from "../../helpers/sdkRuntime.ts";
import { assistantHarness } from "./assistantHarness.ts";
import type { HostService } from "../../../src/plugins/host/service.ts";
import { ScriptAssistant } from "../../../src/plugins/scriptCenter/assistant/ScriptAssistant.tsx";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

it.each([true, false])(
  "SDK 失败事件只对纯文本会话保护服务原文 · %s",
  async (isPrivate) => {
    const { runtime, request, emitSdk } = startSdkRuntime("sdk");
    const original = request.getMockImplementation()!;
    const marker = "sdk-private-reply";
    request.mockImplementation(async (method, p) => {
      if (method !== "session.promptAsync") return original(method, p);
      emitSdk("session.status", {
        sessionID: p.sessionID,
        status: { type: "busy" },
      });
      emitSdk("session.status", {
        sessionID: p.sessionID,
        status: { type: "retry", message: marker },
      });
      emitSdk("session.error", {
        sessionID: p.sessionID,
        error: { name: "ServiceError", data: { message: marker } },
      });
    });
    try {
      const { project, agents } = await runtime.ready;
      const workspacePath = "D:/sdk-transient";
      const target = await project.sessions.openPluginSession({
        workspacePath,
        cwd: workspacePath,
        agentId: agents.selectedId,
        ephemeral: true,
        onRefused: isPrivate ? vi.fn() : undefined,
      });
      const events: unknown[] = [];
      const stopEvents = project.sessions.watchEvents(target, (e) =>
        events.push(e),
      );
      const turns: unknown[] = [];
      const stopTurns = project.sessions.watchTurns(target, (e) =>
        turns.push(e),
      );
      try {
        expect(project.conversation.send(target, "模拟错误")).toBe(true);
        await vi.waitFor(() =>
          expect(turns.at(-1)).toMatchObject({
            type: "ended",
            outcome: "failed",
          }),
        );
        expect(JSON.stringify(turns).includes(marker)).toBe(!isPrivate);
        expect(JSON.stringify(events).includes(marker)).toBe(!isPrivate);
      } finally {
        stopEvents();
        stopTurns();
        await project.sessions.closePluginSession?.(target);
      }
    } finally {
      await runtime.shutdown();
    }
  },
);

it("CodeAgent SDK 的原生会话可以继续追问，差异只来自最后一轮回复", async () => {
  const { runtime, request, emitSdk } = startSdkRuntime("sdk");
  const { host, action } = assistantHarness();
  const original = request.getMockImplementation()!;
  let round = 0;
  request.mockImplementation(async (method, p) => {
    if (method !== "session.promptAsync") return original(method, p);
    const sessionID = p.sessionID;
    const update = (type: string, data: Record<string, unknown>) =>
      emitSdk(type, { sessionID, ...data });
    const messageID = "reply-" + ++round;
    update("session.status", { status: { type: "busy" } });
    // 同一个片段的晚到快照会替换草案，不能把两份拼起来，也不能采纳旧值。
    update("message.part.updated", {
      part: {
        id: "answer-" + round,
        messageID,
        type: "text",
        text: "```python\nprint(999)\n```",
      },
    });
    update("message.part.updated", {
      part: {
        id: "answer-" + round,
        messageID,
        type: "text",
        text: "```python\nprint(" + round + ")\n```",
      },
    });
    update("session.status", { status: { type: "idle" } });
  });
  try {
    const { agents, project } = await runtime.ready;
    const apply = vi.fn();
    const close = vi.fn();
    render(
      <ScriptAssistant
        host={host as unknown as HostService}
        agents={agents}
        project={project}
        script={null}
        onApply={apply}
        onClose={close}
      />,
    );
    fireEvent.change(screen.getByLabelText("你的要求"), {
      target: { value: "输出 1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确认发送" }));
    await screen.findByRole("button", { name: "查看差异" });
    expect(screen.getByLabelText("脚本助手对话")).toHaveTextContent("输出 1");
    fireEvent.change(screen.getByLabelText("向 AI 补充修改要求"), {
      target: { value: "改为输出 2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    fireEvent.click(await screen.findByRole("button", { name: "查看差异" }));
    expect(round).toBe(2);
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "采纳为草稿" }));
    expect(apply).toHaveBeenCalledExactlyOnceWith(
      "print(2)\n",
      "python",
      "新建 Python 脚本",
    );
    expect(close).toHaveBeenCalledOnce();
    await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    expect(project.sessions.runtimeDebugSnapshot()).toHaveLength(0);
  } finally {
    cleanup();
    await runtime.shutdown();
  }
});

it("代码或要求命中斜杠命令与技能时，纯文本会话不会扩展或派发工具命令", async () => {
  const { runtime, request } = startSdkRuntime("sdk");
  const original = request.getMockImplementation()!;
  request.mockImplementation((method, p) => {
    if (method === "command.list")
      return Promise.resolve([{ name: "summary", hints: [] }]);
    return original(method, p);
  });
  try {
    const { project, agents } = await runtime.ready;
    const prepare = vi.fn(() => Promise.resolve({ text: "额外上下文" }));
    const release = project.conversation.promptSkills!.register({
      command: "summary",
      description: "模拟可匹配普通文字的技能",
      prepare,
    });
    const path = "D:/model-text-only";
    const target = await project.sessions.openPluginSession({
      agentId: agents.selectedId,
      workspacePath: path,
      cwd: path,
      ephemeral: true,
      onRefused: vi.fn(),
    });
    try {
      await project.sessions.pluginSessionReady(target);
      const input = "/summary 请分析生成演示文稿的步骤";
      expect(project.conversation.send(target, input)).toBe(true);
      await vi.waitFor(() =>
        expect(
          request.mock.calls.some(
            ([method]) => method === "session.promptAsync",
          ),
        ).toBe(true),
      );
      expect(prepare).not.toHaveBeenCalled();
      expect(
        request.mock.calls.some(([method]) => method === "session.command"),
      ).toBe(false);
      expect(
        request.mock.calls.find(
          ([method]) => method === "session.promptAsync",
        )?.[1],
      ).toMatchObject({ parts: [{ type: "text", text: input }] });
    } finally {
      release();
      await project.sessions.closePluginSession!(target);
    }
  } finally {
    await runtime.shutdown();
  }
});
