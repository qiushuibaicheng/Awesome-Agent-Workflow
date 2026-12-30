import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, describe, it, expect, vi } from "vitest";
import { ScriptAssistant } from "../../../src/plugins/scriptCenter/assistant/ScriptAssistant.tsx";
import { assistantHarness } from "./assistantHarness.ts";
import type { PromptInput } from "../../../src/plugins/scriptCenter/assistant/prompt.ts";

type Props = ComponentProps<typeof ScriptAssistant>;
type EmbeddedProps = ComponentProps<
  NonNullable<Props["project"]["conversation"]["EmbeddedView"]>
>;

function setup(input?: Partial<PromptInput>) {
  const h = assistantHarness(input);
  const onClose = vi.fn();
  const onApply = vi.fn();
  const agents = {
    selectedId: "mock",
    executableConfiguration: () => undefined,
    selectionKey: () => "mock-key",
    listBuiltins: () => [{ id: "mock" }, { id: "alternative" }],
    resolve: (id: string) => ({
      id,
      displayName: id === "mock" ? "测试 Agent" : "备选 Agent",
    }),
  };
  const project = {
    ...h.project,
    projects: { workspace: { getState: () => ({ toolPaths: {} }) } },
    conversation: {
      ...h.project.conversation,
      EmbeddedView: ({ onSend }: EmbeddedProps) => (
        <button type="button" onClick={() => void onSend?.("再调整一下")}>
          继续追问
        </button>
      ),
    },
  };
  const props: Props = {
    host: h.host as unknown as Props["host"],
    project: project as unknown as Props["project"],
    agents: agents as unknown as Props["agents"],
    script: {
      id: "001",
      name: "本地名称",
      language: "python",
      source: "print(1)\n",
    },
    onClose,
    onApply,
  };
  return { ...h, props, onClose, onApply };
}
const code = "```python\nprint(2)\n```";
const send = () =>
  fireEvent.click(screen.getByRole("button", { name: "确认发送" }));
const describeRequest = () =>
  fireEvent.change(screen.getByLabelText("你的要求"), {
    target: { value: "修改输出" },
  });
const proceed = () => screen.findByRole("button", { name: "继续追问" });
const finish = (h: ReturnType<typeof setup>) =>
  act(() => {
    h.start();
    h.chunk(code);
    h.end();
  });
afterEach(cleanup);

describe("脚本助手 · 发送、评审与采纳", () => {
  it("确认前未连接，消息和展开预览完全一致；查看差异后才可写入草稿", async () => {
    const h = setup();
    render(<ScriptAssistant {...h.props} />);
    expect(h.open).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "确认发送" })).toBeDisabled();
    describeRequest();
    fireEvent.click(screen.getByText(/预览发送内容/));
    const preview = screen.getByText(/当前脚本（JSON 字符串）/).textContent;
    expect(preview).not.toContain("本地名称");
    expect(h.send).not.toHaveBeenCalled();
    send();
    await proceed();
    expect(h.send.mock.calls[0]?.[1]).toBe(preview);
    finish(h);
    expect(h.onApply).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "采纳为草稿" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看差异" }));
    expect(screen.getByRole("region", { name: "脚本更改预览" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "返回对话" }));
    fireEvent.click(await proceed());
    expect(h.send.mock.calls[1]?.[1]).toBe("再调整一下");
    expect(screen.queryByRole("button", { name: "查看差异" })).toBeNull();
    finish(h);
    fireEvent.click(screen.getByRole("button", { name: "查看差异" }));
    fireEvent.click(screen.getByRole("button", { name: "采纳为草稿" }));
    expect(h.onApply).toHaveBeenCalledExactlyOnceWith(
      "print(2)\n",
      "python",
      "本地名称",
    );
    expect(h.onClose).toHaveBeenCalledOnce();
    await waitFor(() => expect(h.close).toHaveBeenCalledOnce());
  });
  it("排错默认不带日志，选择附加后可检查和删改掩码后的文本", async () => {
    const logs = "token=hunter2\nerror: bad path";
    const h = setup();
    const page = render(<ScriptAssistant {...h.props} errorOutput={logs} />);
    describeRequest();
    send();
    await proceed();
    expect(h.send.mock.calls[0]?.[1]).not.toMatch(/hunter2|bad path/);
    page.unmount();
    const f = setup();
    render(<ScriptAssistant {...f.props} errorOutput={logs} />);
    fireEvent.click(screen.getByLabelText("附加错误输出"));
    const text =
      screen.getByLabelText<HTMLTextAreaElement>("本次附加的错误输出");
    expect(text.value).not.toContain("hunter2");
    expect(text.value).toContain("bad path");
    fireEvent.change(text, { target: { value: "自选内容" } });
    send();
    await proceed();
    expect(f.send.mock.calls[0]?.[1]).toContain("自选内容");
    expect(f.send.mock.calls[0]?.[1]).not.toMatch(/hunter2|bad path/);
  });
  it("新建时仅为本次选择 Agent，脚本名留在本机", async () => {
    const user = userEvent.setup();
    const h = setup();
    render(<ScriptAssistant {...h.props} script={null} />);
    await user.click(
      screen.getByRole("combobox", { name: "本次使用的 Agent" }),
    );
    await user.click(await screen.findByRole("option", { name: "备选 Agent" }));
    fireEvent.change(screen.getByLabelText(/脚本名称/), {
      target: { value: "未公开的脚本名" },
    });
    describeRequest();
    send();
    await proceed();
    expect(h.open.mock.calls[0]?.[0].agentId).toBe("alternative");
    expect(h.send.mock.calls[0]?.[1]).not.toMatch(
      /未公开的脚本名|当前脚本（JSON/,
    );
    finish(h);
    fireEvent.click(screen.getByRole("button", { name: "查看差异" }));
    fireEvent.click(screen.getByRole("button", { name: "采纳为草稿" }));
    expect(h.onApply).toHaveBeenCalledExactlyOnceWith(
      "print(2)\n",
      "python",
      "未公开的脚本名",
    );
  });
  it("失败后改选 Agent 和重新开始都要再次勾选附件，保留用户已经删改的文本", async () => {
    const user = userEvent.setup();
    const h = setup();
    render(<ScriptAssistant {...h.props} errorOutput="原始错误内容" />);
    const checkbox = () =>
      screen.getByRole("checkbox", { name: "附加错误输出" });
    const log = () => screen.getByLabelText("本次附加的错误输出");
    describeRequest();
    fireEvent.click(checkbox());
    fireEvent.change(log(), { target: { value: "用户核对后的内容" } });
    send();
    await proceed();
    expect(h.send.mock.calls[0]?.[1]).toContain("用户核对后的内容");
    act(() => {
      h.start();
      h.end("failed");
    });
    await user.click(
      screen.getByRole("combobox", { name: "本次使用的 Agent" }),
    );
    await user.click(await screen.findByRole("option", { name: "备选 Agent" }));
    expect(checkbox()).not.toBeChecked();
    expect(screen.queryByLabelText("本次附加的错误输出")).toBeNull();
    expect(h.send).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "重新发送" }));
    await proceed();
    expect(h.open.mock.calls[1]?.[0].agentId).toBe("alternative");
    expect(h.send.mock.calls[1]?.[1]).not.toMatch(
      /原始错误内容|用户核对后的内容/,
    );
    finish(h);
    const restart = () =>
      fireEvent.click(screen.getByRole("button", { name: "重新开始" }));
    restart();
    fireEvent.click(checkbox());
    expect(log()).toHaveValue("用户核对后的内容");
    send();
    await proceed();
    finish(h);
    restart();
    expect(checkbox()).not.toBeChecked();
    fireEvent.click(checkbox());
    expect(log()).toHaveValue("用户核对后的内容");
    expect(h.send).toHaveBeenCalledTimes(3);
  });
  it.each(["投递失败", "回复失败"])(
    "追问%s后重发只带当前要求与源码，不重放首轮和日志",
    async (failure) => {
      const h = setup();
      render(<ScriptAssistant {...h.props} errorOutput="先前附加过的输出" />);
      describeRequest();
      fireEvent.click(screen.getByLabelText("附加错误输出"));
      send();
      await proceed();
      finish(h);
      if (failure === "投递失败") h.send.mockReturnValueOnce(false);
      fireEvent.click(await proceed());
      if (failure === "回复失败")
        act(() => {
          h.start();
          h.end("failed");
        });
      expect(screen.getByText(/重新发送会新建对话/)).toHaveTextContent(
        "请补充必要背景",
      );
      expect(screen.getByLabelText("你的要求")).toHaveValue("再调整一下");
      expect(screen.getByLabelText("附加错误输出")).not.toBeChecked();
      expect(h.send).toHaveBeenCalledTimes(2);
      expect(h.open).toHaveBeenCalledOnce();
      fireEvent.change(screen.getByLabelText("你的要求"), {
        target: { value: "再调整一下，把结果写成 JSON" },
      });
      fireEvent.click(screen.getByText(/预览发送内容/));
      const preview = screen.getByText(/当前脚本（JSON 字符串）/).textContent;
      expect(preview).toMatch(/再调整一下，把结果写成 JSON/);
      expect(preview).toContain("print(1)");
      expect(preview).not.toMatch(/修改输出|先前附加过的输出|print\(2\)/);
      fireEvent.click(screen.getByRole("button", { name: "重新发送" }));
      await proceed();
      expect(h.open).toHaveBeenCalledTimes(2);
      expect(h.send.mock.calls[2]?.[1]).toBe(preview);
    },
  );
  it("解释会话仅支持问答，转到修改表单后需要用户明确输入并发送", async () => {
    const user = userEvent.setup();
    const h = setup();
    render(<ScriptAssistant {...h.props} />);
    await user.click(screen.getByRole("combobox", { name: "助手任务" }));
    await user.click(await screen.findByRole("option", { name: "解释脚本" }));
    fireEvent.change(screen.getByLabelText("你的要求"), {
      target: { value: "解释第一行" },
    });
    send();
    await proceed();
    expect(screen.getByText("仅解释，不修改脚本")).toBeVisible();
    expect(screen.queryByText("新建修改对话")).toBeNull();
    finish(h);
    expect(screen.queryByText("查看差异")).toBeNull();
    fireEvent.click(await proceed());
    finish(h);
    expect(screen.queryByText("查看差异")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "新建修改对话" }));
    expect(
      screen.getByRole("combobox", { name: "助手任务" }),
    ).toHaveTextContent("修改脚本");
    expect(screen.getByLabelText("你的要求")).toHaveValue("");
    expect(screen.getByRole("button", { name: "确认发送" })).toBeDisabled();
    expect(h.send).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(h.close).toHaveBeenCalledOnce());
    describeRequest();
    send();
    await proceed();
    finish(h);
    expect(h.open).toHaveBeenCalledTimes(2);
    expect(h.send.mock.calls[2]?.[1]).not.toContain("解释第一行");
    expect(screen.getByText("查看差异")).toBeVisible();
    expect(h.onApply).not.toHaveBeenCalled();
  });
  it("脚本切换时立即停止对话，拒绝迟到的答复", async () => {
    const h = setup();
    const page = render(<ScriptAssistant {...h.props} />);
    describeRequest();
    send();
    await proceed();
    page.rerender(
      <ScriptAssistant
        {...h.props}
        script={{ ...h.props.script!, source: "print(9)\n" }}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("草稿已变化");
    expect(h.cancel).toHaveBeenCalledOnce();
    page.rerender(<ScriptAssistant {...h.props} />);
    expect(screen.getByRole("alert")).toHaveTextContent("草稿已变化");
    finish(h);
    expect(screen.queryByRole("button", { name: "采纳为草稿" })).toBeNull();
    expect(h.onApply).not.toHaveBeenCalled();
    await waitFor(() => expect(h.close).toHaveBeenCalledOnce());
  });
  it("评审中途会话被外部关闭，采纳操作不得把失效的回复写入草稿", async () => {
    const h = setup();
    render(<ScriptAssistant {...h.props} />);
    describeRequest();
    send();
    await proceed();
    finish(h);
    fireEvent.click(screen.getByRole("button", { name: "查看差异" }));
    vi.spyOn(h.project.sessions, "readLiveSession").mockReturnValue({
      ...h.project.sessions.readLiveSession(),
      items: [],
    });
    fireEvent.click(screen.getByRole("button", { name: "采纳为草稿" }));
    expect(h.onApply).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("未写入草稿");
    fireEvent.click(screen.getByRole("button", { name: "重新发送" }));
    expect(await proceed()).toBeVisible();
  });
  it("浏览器和无可用 Agent 时给出明确提示，禁止发送", () => {
    const h = setup();
    h.host.isNative.mockReturnValue(false);
    const page = render(<ScriptAssistant {...h.props} />);
    describeRequest();
    expect(screen.getByRole("button", { name: "确认发送" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("浏览器预览");
    h.host.isNative.mockReturnValue(true);
    page.rerender(
      <ScriptAssistant
        {...h.props}
        agents={{ ...h.props.agents, resolve: () => null }}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("配置 Agent");
    expect(screen.getByRole("button", { name: "确认发送" })).toBeDisabled();
    expect(h.open).not.toHaveBeenCalled();
  });
});
