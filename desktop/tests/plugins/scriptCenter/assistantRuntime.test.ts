import { afterEach, expect, it, vi } from "vitest";
import "../../helpers/workbenchOwner.ts";
import { startSdkRuntime } from "../../helpers/sdkRuntime.ts";
import { standardAcpPeer } from "../../helpers/standardAcpPeer.ts";
import { AcpConnection } from "../../../src/plugins/acpConnection/channels/AcpConnection.ts";
import { assistantHarness } from "./assistantHarness.ts";
import {
  AssistantSession,
  type AssistantState,
} from "../../../src/plugins/scriptCenter/assistant/session.ts";
import { buildPrompt } from "../../../src/plugins/scriptCenter/assistant/prompt.ts";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

it("助手通过共享会话发送指定范围的源码，ACP 分块回复可以评审，工具请求中止并释放会话", async () => {
  const { runtime } = startSdkRuntime("acp");
  const { host, action, workspace } = assistantHarness();
  const peer = standardAcpPeer();
  const states: AssistantState[] = [];
  const current = () => states.at(-1);
  const input = {
    source: "print(1)\n",
    language: "python",
    request: "把 1 修改为 2。专用回归标记 AAW-MEMORY-ONLY",
    task: "modify",
  } as const;
  const code = "```python\nprint(2)\n```";
  const prompt = vi.fn(() => {
    for (const text of [code.slice(0, 6), code.slice(6)])
      peer.update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      });
    return { stopReason: "end_turn" };
  });
  peer.handlers.set("session/prompt", prompt);
  let session: AssistantSession | undefined;
  try {
    const { agents, project } = await runtime.ready;
    const openChannel = vi.spyOn(AcpConnection.prototype, "openChannel");
    vi.spyOn(agents, "openTransport").mockResolvedValue(peer.client);
    const agentId = agents.selectedId;
    session = new AssistantSession({
      host,
      project,
      input,
      agentId,
      agentKey: agents.selectionKey(
        project.projects.workspace.getState().toolPaths,
        agentId,
      ),
      publish: (state) => states.push(state),
    });
    await session.start();
    expect(
      openChannel.mock.calls.some(([options]) => options?.isDiagnosticPrivate),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(current()).toMatchObject({
        phase: "chat",
        candidate: "print(2)\n",
        isRunning: false,
      }),
    );
    const messages = peer.received.filter(
      (wire) => wire.method === "session/prompt",
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]?.params?.["prompt"]).toEqual([
      { type: "text", text: buildPrompt(input).text },
    ]);
    expect(
      peer.received.find((wire) => wire.method === "session/new")?.params,
    ).toMatchObject({ cwd: workspace.text, mcpServers: [] });
    peer.handlers.set("session/prompt", () => {
      peer.update({
        sessionUpdate: "tool_call",
        toolCallId: "tool-1",
        title: "测试工具",
        status: "pending",
      });
      return { stopReason: "end_turn" };
    });
    expect(session.followUp("请继续")).toBe(true);
    await vi.waitFor(() =>
      expect(current()).toMatchObject({
        phase: "failed",
        message: expect.stringMatching(/工具/) as unknown,
      }),
    );
    await session.close();
    expect(project.sessions.runtimeDebugSnapshot()).toHaveLength(0);
    expect(
      Object.keys(localStorage).filter((key) =>
        localStorage.getItem(key)?.includes("AAW-MEMORY-ONLY"),
      ),
    ).toEqual([]);
    expect(action).toHaveBeenLastCalledWith("", {
      kind: "assistWorkspace",
      release: workspace.token,
    });
  } finally {
    await session?.close();
    await runtime.shutdown();
  }
});
