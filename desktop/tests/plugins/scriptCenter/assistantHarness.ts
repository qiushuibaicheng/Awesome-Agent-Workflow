import { vi } from "vitest";
import {
  AssistantSession,
  type AssistantState,
} from "../../../src/plugins/scriptCenter/assistant/session.ts";
import type { PromptInput } from "../../../src/plugins/scriptCenter/assistant/prompt.ts";
import type {
  ProjectService,
  SessionTarget,
  SessionTurnEvent,
  LiveSessionSnapshot,
} from "../../../src/plugins/project/service.ts";
import type { SessionEvent } from "../../../src/plugins/agentRuntime/events.ts";
import type { GitHost } from "../../../src/plugins/host/types.ts";

/** 仅供脚本助手单测，消息、输出、目录和回执均在内存里模拟。 */
export function assistantHarness(input?: Partial<PromptInput>) {
  type Sessions = ProjectService["sessions"];
  const target = {
    agentKey: "mock-key",
    sessionId: "session-1",
    workspacePath: "D:/empty",
  };
  const workspace = {
    token: "tmp-1",
    text: target.workspacePath,
    head: "",
    remoteOid: "",
  };
  const action = vi
    .fn<NonNullable<GitHost["action"]>>()
    .mockResolvedValue(workspace);
  const open = vi.fn<Sessions["openPluginSession"]>().mockResolvedValue(target);
  const ready = vi
    .fn<Sessions["pluginSessionReady"]>()
    .mockResolvedValue(undefined);
  const close = vi
    .fn<NonNullable<Sessions["closePluginSession"]>>()
    .mockResolvedValue(undefined);
  const items: LiveSessionSnapshot["items"][number][] = [];
  let response = "";
  const send = vi
    .fn<ProjectService["conversation"]["send"]>()
    .mockImplementation((_, text) => {
      items.push({ kind: "user", id: "u" + items.length, text, createdAt: "" });
      response = "";
      return true;
    });
  const cancel = vi.fn<ProjectService["conversation"]["cancel"]>();
  const offTurns = vi.fn(),
    offEvents = vi.fn();
  let eventListener: (value: SessionEvent) => void = () => {};
  let turnListener: (value: SessionTurnEvent) => void = () => {};
  const sessions = {
    openPluginSession: open,
    pluginSessionReady: ready,
    closePluginSession: close,
    readLiveSession: (): LiveSessionSnapshot => ({
      items,
      isAgentRunning: false,
      isAwaitingUser: false,
      connectionFailure: null,
      turnError: null,
      agentCrashed: null,
      model: null,
      chosenModelId: null,
      thoughtLevel: null,
    }),
    watchEvents: (_: SessionTarget, listener: typeof eventListener) => {
      eventListener = listener;
      return offEvents;
    },
    watchTurns: (_: SessionTarget, listener: typeof turnListener) => {
      turnListener = listener;
      return offTurns;
    },
  };
  const host = { isNative: vi.fn(() => true), git: { action } };
  const project = { sessions, conversation: { send, cancel } };
  const context: PromptInput = {
    task: "modify",
    language: "python",
    source: "print(1)\n",
    request: "修改输出",
    ...input,
  };
  const states: AssistantState[] = [];
  const session = new AssistantSession({
    host,
    project,
    agentId: "mock",
    agentKey: target.agentKey,
    input: context,
    publish: (s) => states.push(s),
  });
  return {
    host,
    project,
    session,
    target,
    workspace,
    action,
    open,
    ready,
    send,
    cancel,
    close,
    offTurns,
    offEvents,
    states,
    current: () => states.at(-1),
    start: () => turnListener({ type: "started" }),
    end: (
      outcome: "completed" | "failed" | "cancelled" = "completed",
      stopReason = "end_turn",
    ) => {
      items.push({
        kind: "assistant",
        id: "a" + items.length,
        text: response,
        isStreaming: false,
        createdAt: "",
      });
      turnListener({ type: "ended", outcome, stopReason, error: null });
    },
    chunk: (text: string) => {
      response += text;
      eventListener({
        type: "agent_message_chunk",
        sessionId: target.sessionId,
        text,
      });
    },
    tool: () =>
      eventListener({
        type: "tool_call",
        toolCallId: "tool-1",
        sessionId: target.sessionId,
      }),
    refusal: () => open.mock.calls[0]![0].onRefused!(),
  };
}
