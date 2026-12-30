import type { ProjectService, SessionTarget } from "../../project/service.ts";
import type { HostService } from "../../host/service.ts";
import type { MessageDisplay } from "../../../shared/messageDisplay.ts";
import { createLogger } from "../../../shared/logging/logger.ts";
import {
  buildPrompt,
  requestText,
  maxReplyLength,
  reviewScriptReply,
  type PromptInput,
} from "./prompt.ts";

type Target = SessionTarget & { readonly sessionId: string };
export type AssistantState =
  | { readonly phase: "opening" }
  | {
      readonly phase: "failed";
      readonly message: string;
      readonly retryRequest?: string;
    }
  | {
      readonly phase: "chat";
      readonly target: Target;
      readonly isRunning: boolean;
      readonly candidate: string | null;
      readonly message: string;
    };

interface AssistantPorts {
  readonly host: {
    readonly git: Pick<HostService["git"], "action">;
    readonly isNative: HostService["isNative"];
  };
  readonly project: {
    readonly sessions: Pick<
      ProjectService["sessions"],
      | "openPluginSession"
      | "pluginSessionReady"
      | "closePluginSession"
      | "readLiveSession"
      | "watchEvents"
      | "watchTurns"
    >;
    readonly conversation: Pick<
      ProjectService["conversation"],
      "send" | "cancel"
    >;
  };
  readonly agentId: string;
  readonly agentKey: string;
  readonly input: PromptInput;
  readonly publish: (state: AssistantState) => void;
}

export const desktopOnly =
  "浏览器预览无法连接本机 Agent，请在 AAW Desktop 打开脚本助手。";
export const unavailable =
  "当前会话服务不可用，请先在设置中配置 Agent 并测试连接。";
const toolRefused =
  "Agent 请求了工具或授权，已停止本次对话。请改用纯文字描述。";
const logger = createLogger("script-center");
const directoryError = "无法准备临时目录，请检查本机临时目录的写入权限。";

function openingError(cause: unknown) {
  const text = cause instanceof Error ? cause.message : "";
  if (/login|auth|账户|登录|鉴权|未授权|401/i.test(text))
    return "Agent 身份验证失败，请在设置中重新登录后再试。";
  if (/timeout|timed out|超时/i.test(text))
    return "连接 Agent 超时，请检查网络和 Agent 状态后重试。";
  if (/spawn|ENOENT|不存在|未安装|找不到/i.test(text))
    return "未找到 Agent，请在设置中检查安装位置并测试连接。";
  return unavailable;
}

/** 每次确认发送才创建一个空目录和临时会话。所有轮次都受本次上下文快照约束。 */
export class AssistantSession {
  private target?: Target;
  private token?: string;
  private isClosed = false;
  private isRunning = false;
  private hasStarted = false;
  private received = 0;
  private firstItem = 0;
  private latestFollowUp?: string;
  private candidate: string | null = null;
  private opening?: Promise<void>;
  private closing?: Promise<void>;
  private deadline?: ReturnType<typeof setTimeout>;
  private readonly release: (() => void)[] = [];
  constructor(private readonly ports: AssistantPorts) {}

  start(): Promise<void> {
    if (this.isClosed) return Promise.resolve();
    if (!this.opening) this.opening = this.connect();
    return this.opening;
  }

  private async connect() {
    const { host, project, agentId, agentKey, input, publish } = this.ports;
    if (!host.isNative()) return this.fail(desktopOnly);
    if (
      !host.git.action ||
      !project.sessions.closePluginSession ||
      !project.sessions.readLiveSession
    )
      return this.fail(unavailable);
    publish({ phase: "opening" });
    this.deadline = setTimeout(
      () => this.fail("连接 Agent 超时，已停止等待。请检查连接后重试。"),
      45000,
    );
    try {
      const dir = await host.git.action("", { kind: "assistWorkspace" });
      this.token = dir.token;
      if (this.isClosed) return;
      if (!dir.token || !dir.text) return this.fail(directoryError);
      const opened = await project.sessions.openPluginSession({
        agentId,
        workspacePath: dir.text,
        cwd: dir.text,
        ephemeral: true,
        title: "脚本助手",
        onRefused: () => this.fail(toolRefused),
      });
      if (!opened.sessionId) return this.fail(unavailable);
      this.target = { ...opened, sessionId: opened.sessionId };
      if (this.isClosed) return;
      if (opened.agentKey !== agentKey || opened.workspacePath !== dir.text)
        return this.fail("会话配置已变化，请重新核对要发送的内容。");
      await project.sessions.pluginSessionReady(this.target);
      if (this.isClosed) return;
      this.release.push(
        project.sessions.watchEvents(this.target, (event) => {
          if (this.isClosed) return;
          if (event.type === "tool_call" || event.type === "tool_call_update")
            return this.fail(toolRefused);
          if (
            event.type !== "agent_message_chunk" ||
            !this.isRunning ||
            !this.hasStarted
          )
            return;
          this.received += event.text.length;
          if (this.received > maxReplyLength)
            return this.fail("回复过长，已停止。请缩小修改范围后重试。");
        }),
      );
      this.release.push(
        project.sessions.watchTurns(this.target, (turn) => {
          if (this.isClosed || !this.isRunning) return;
          if (turn.type === "started") {
            this.hasStarted = true;
            return;
          }
          if (!this.hasStarted) return;
          this.isRunning = false;
          clearTimeout(this.deadline);
          if (turn.outcome === "failed")
            return this.fail("本轮回复失败，请检查 Agent 连接后重新发送。");
          if (turn.outcome !== "completed" || turn.stopReason !== "end_turn") {
            this.update("本轮未完成，没有可采纳的改动。");
            return;
          }
          const reply = this.currentReply();
          if (reply === null)
            return this.fail("无法核对本轮对话，请重新发送。");
          const { message, candidate } = reviewScriptReply(reply, input);
          this.update(message, candidate);
        }),
      );
      const first = buildPrompt(input);
      this.send(first.text, first.display);
    } catch (cause) {
      this.fail(this.token ? openingError(cause) : directoryError);
    }
  }

  // SDK 可能修正或撤回先前的流式片段。只采纳这轮对话里最终显示的正文。
  private currentReply(): string | null {
    const items =
      this.target &&
      this.ports.project.sessions
        .readLiveSession?.(this.target)
        ?.items.slice(this.firstItem);
    if (!items) return null;
    const lines: string[] = [];
    let hasUser = false;
    for (const item of items) {
      if (item.kind === "user") {
        if (hasUser || item.stopped) return null;
        hasUser = true;
      } else if (item.kind === "assistant" && hasUser) {
        if (item.isStreaming) return null;
        lines.push(item.text);
      }
    }
    return hasUser ? lines.join("\n") : null;
  }

  canApply(candidate: string): boolean {
    if (this.isClosed || this.isRunning || this.candidate !== candidate)
      return false;
    const { input } = this.ports;
    const reply = this.currentReply();
    if (
      input.task !== "explain" &&
      reply !== null &&
      reviewScriptReply(reply, input).candidate === candidate
    )
      return true;
    this.fail("Agent 回复已变化或会话已关闭，未写入草稿。请重新发送。");
    return false;
  }

  private update(message = "", candidate: string | null = null) {
    this.candidate = candidate;
    if (this.target && !this.isClosed)
      this.ports.publish({
        phase: "chat",
        target: this.target,
        isRunning: this.isRunning,
        candidate,
        message,
      });
  }

  private send(text: string, display?: MessageDisplay): boolean {
    const { project } = this.ports;
    if (this.isClosed || !this.target || this.isRunning || !text.trim())
      return false;
    // 首轮要求仍在原表单中。追问一旦提交，嵌入输入框就会清空，失败时要能找回。
    if (!display) this.latestFollowUp = text;
    this.isRunning = true;
    this.firstItem =
      project.sessions.readLiveSession?.(this.target)?.items.length ?? 0;
    this.received = 0;
    this.hasStarted = false;
    clearTimeout(this.deadline);
    this.deadline = setTimeout(
      () =>
        this.fail("超过 3 分钟仍未收到完整回复，已停止。请缩小请求后重试。"),
      180000,
    );
    this.update();
    try {
      if (
        project.conversation.send(
          this.target,
          display ? text : requestText(text),
          undefined,
          display ? { display } : undefined,
        )
      )
        return true;
    } catch {
      // 外部提供方的原始错误可能含有请求或身份信息。
    }
    this.fail("消息未发出，当前 Agent 可能已断开。请检查连接后重试。");
    return false;
  }

  followUp(text: string): boolean {
    return this.send(text.trim());
  }

  private fail(message: string) {
    if (this.isClosed) return;
    const retryRequest = this.latestFollowUp;
    void this.close();
    this.ports.publish({ phase: "failed", message, retryRequest });
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.isClosed = true;
    this.candidate = null;
    this.latestFollowUp = undefined;
    clearTimeout(this.deadline);
    const { host, project } = this.ports;
    // 取消可能早于目录或会话创建完成。等到拿到租约才释放，迟到的会话不会再发消息。
    this.closing = Promise.resolve(this.target ? undefined : this.opening)
      .then(async () => {
        try {
          if (this.target)
            await project.sessions.closePluginSession?.(this.target);
        } finally {
          if (this.token)
            await host.git.action?.("", {
              kind: "assistWorkspace",
              release: this.token,
            });
        }
      })
      .catch(() => {
        logger.warn("脚本助手未能完全释放临时会话或工作目录");
      });
    for (const unsubscribe of this.release.splice(0)) {
      try {
        unsubscribe();
      } catch {
        logger.warn("脚本助手取消事件订阅失败");
      }
    }
    try {
      if (this.isRunning && this.target)
        project.conversation.cancel(this.target);
    } catch {
      logger.warn("脚本助手中止当前回复失败，继续关闭会话");
    }
    return this.closing;
  }
}
