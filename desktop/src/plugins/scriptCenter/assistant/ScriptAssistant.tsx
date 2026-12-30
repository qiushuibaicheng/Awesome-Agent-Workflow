import { useLayoutEffect, useRef, useState } from "react";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import {
  ActionButton,
  Listbox,
  Spinner,
  Checkbox,
} from "../../../shared/ui/controls.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { SparklesIcon, XIcon } from "../../../shared/ui/icons.tsx";
import {
  dialogInputClass,
  settingsTextareaClass,
} from "../../../shared/ui/inputStyles.ts";
import type { HostService } from "../../host/service.ts";
import type { ScriptLanguage } from "../../host/types.ts";
import type { ProjectService } from "../../project/service.ts";
import type { AgentsService } from "../../agents/service.ts";
import { languages, languageKeys } from "../library/model.ts";
import {
  AssistantSession,
  desktopOnly,
  unavailable,
  type AssistantState,
} from "./session.ts";
import {
  buildPrompt,
  isSameDraft,
  outputLimit,
  prepareLog,
  sourceLimit,
  taskLabel,
  type AssistantTask,
  type AssistantScript,
  type PromptInput,
} from "./prompt.ts";
import { ScriptChanges } from "./ScriptChanges.tsx";

interface Props {
  readonly host: HostService;
  readonly project: ProjectService;
  readonly agents: AgentsService;
  readonly script: AssistantScript | null;
  readonly errorOutput?: string;
  readonly onApply: (
    source: string,
    language: ScriptLanguage,
    name: string,
  ) => void;
  readonly onClose: () => void;
}

const placeholders: Record<AssistantTask, string> = {
  generate: "例如，合并目录下的 CSV 文件，保留第一行表头，并按订单号去重。",
  explain: "可以点明想了解的部分，也可以直接发送，了解用途、输入输出与副作用。",
  modify: "例如，增加只预览的参数，预览时不要修改原文件。",
  repair: "描述预期行为和实际现象，或附加检查过的错误输出。",
};
const languageOptions = languageKeys.map((value) => ({
  value,
  label: languages[value].label,
}));
const tasks = (["modify", "explain", "repair"] as const).map((value) => ({
  value,
  label: taskLabel[value],
}));

function useAgentOptions(agents: AgentsService) {
  const config = useRegisteredSnapshot(agents.configuration, (state) => state);
  const ids = new Set([
    config?.activeAgentId || agents.selectedId,
    ...agents.listBuiltins().map((agent) => agent.id),
    ...(config?.agents ?? []).map((agent) => agent.id),
    ...(config?.discoveredAgents ?? []).map((agent) => agent.id),
  ]);
  return [...ids].flatMap((id) => {
    const adapter = id && agents.resolve(id);
    if (!adapter) return [];
    const mode = agents.executableConfiguration(adapter.id)?.runtime?.value;
    const label = mode
      ? `${adapter.displayName} · ${mode.toUpperCase()}`
      : adapter.displayName;
    return [{ value: adapter.id, label }];
  });
}

export function ScriptAssistant({
  script,
  errorOutput,
  agents,
  host,
  project,
  onApply,
  onClose,
}: Props) {
  const [initial] = useState(() => script && { ...script });
  const [language, setLanguage] = useState<ScriptLanguage>(
    initial?.language ?? "python",
  );
  const [name, setName] = useState(initial?.name ?? "");
  const [task, setTask] = useState<AssistantTask>(
    initial ? (errorOutput?.trim() ? "repair" : "modify") : "generate",
  );
  const options = useAgentOptions(agents);
  const [agentId, setAgentId] = useState(agents.selectedId);
  const selected = options.find((choice) => choice.value === agentId);
  const [description, setDescription] = useState("");
  const [log, setLog] = useState(() => prepareLog(errorOutput ?? ""));
  const [hasLog] = useState(!!errorOutput?.trim());
  const [includeLog, setIncludeLog] = useState(false);
  const [state, setState] = useState<AssistantState | null>(null);
  const [isReview, setReview] = useState(false);
  const active = useRef<AssistantSession | null>(null);
  const Embedded = project.conversation.EmbeddedView;
  const source = initial?.source ?? "";
  const input: PromptInput = {
    language,
    task,
    source,
    request: description,
    log: task === "repair" && includeLog ? log.trim() : undefined,
  };
  // 同一弹层内即使脚本稍后切回，已终止的会话也不能恢复。
  const [isStale, setStale] = useState(false);
  if (!isStale && !isSameDraft(initial, script)) setStale(true);
  const isLarge = source.length > sourceLimit;
  const isReady =
    !!selected &&
    !!Embedded &&
    !!project.sessions.readLiveSession &&
    !!project.sessions.closePluginSession &&
    !!host.git.action;
  const needsRequest =
    task === "generate" ||
    task === "modify" ||
    (task === "repair" && !input.log);
  const warning = !host.isNative()
    ? desktopOnly
    : !isReady
      ? unavailable
      : isLarge
        ? `源码超过 ${sourceLimit} 个字符，无法完整发送。请先缩小脚本范围。`
        : "";
  const canSend =
    !isStale && !warning && (!needsRequest || !!description.trim());
  const displayName = name.trim() || `新建 ${languages[language].label} 脚本`;
  const isChat = !isStale && state?.phase === "chat";
  const candidate = state?.phase === "chat" ? state.candidate : null;
  function release() {
    const session = active.current;
    active.current = null;
    void session?.close();
  }
  useLayoutEffect(() => () => release(), []);
  useLayoutEffect(() => {
    if (isStale) release();
  }, [isStale]);
  function reset() {
    release();
    setIncludeLog(false);
    setState(null);
    setReview(false);
  }
  function startModification() {
    reset();
    setTask("modify");
    setDescription("");
  }
  function dismiss() {
    release();
    onClose();
  }
  function send() {
    if (!canSend || !selected || state?.phase === "opening" || isChat) return;
    release();
    setReview(false);
    const agentKey = agents.selectionKey(
      project.projects.workspace.getState().toolPaths,
      agentId,
    );
    const session = new AssistantSession({
      host,
      project,
      agentId,
      agentKey,
      input,
      publish: (next) => {
        if (active.current !== session) return;
        if (next.phase === "failed" && next.retryRequest !== undefined) {
          setDescription(next.retryRequest);
          setIncludeLog(false);
        }
        setState(next);
      },
    });
    active.current = session;
    void session.start();
  }
  return (
    <ModalShell
      label="AI 脚本助手"
      size={isChat ? "settings" : "form"}
      onDismiss={dismiss}
      dismissOnBackdrop={false}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3">
        <SparklesIcon className="ui-icon-16 shrink-0 text-ink-mute" />
        <h2 className="shrink-0 text-ui-base font-semibold">AI 脚本助手</h2>
        <span
          className="min-w-0 flex-1 truncate text-ui-sm text-ink-mute"
          data-hint={displayName}
        >
          {initial || isChat ? displayName : ""}
        </span>
        {isChat && (
          <ActionButton tone="ghost" size="compact" onClick={reset}>
            重新开始
          </ActionButton>
        )}
        <IconButton
          aria-label="关闭脚本助手"
          iconSize="dialog"
          onClick={dismiss}
        >
          <XIcon className="ui-icon-16" />
        </IconButton>
      </header>
      {isStale ? (
        <div className="p-5 text-ui-base" role="alert">
          脚本或草稿已变化，已停止本次对话。请关闭后重新核对当前内容。
        </div>
      ) : state?.phase === "opening" ? (
        <div className="flex items-center gap-3 p-5 text-ui-sm" role="status">
          <Spinner />
          <span className="min-w-0 flex-1 truncate">
            正在连接 {selected?.label}…
          </span>
          <ActionButton tone="secondary" size="compact" onClick={reset}>
            取消
          </ActionButton>
        </div>
      ) : state?.phase === "chat" && Embedded ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2 text-ui-sm text-ink-mute">
            <span className="truncate">
              {selected?.label} · {languages[language].label}
            </span>
            {task === "explain" ? (
              <div className="ml-auto flex shrink-0 items-center gap-2">
                <span>仅解释，不修改脚本</span>
                {!state.isRunning && (
                  <ActionButton
                    tone="ghost"
                    size="compact"
                    onClick={startModification}
                  >
                    新建修改对话
                  </ActionButton>
                )}
              </div>
            ) : (
              <span className="ml-auto shrink-0">
                {isReview ? "更改预览" : "临时对话"}
              </span>
            )}
          </div>
          <div
            hidden={isReview}
            className={isReview ? "hidden" : "flex min-h-0 flex-1 flex-col"}
          >
            <Embedded
              target={state.target}
              ariaLabel="脚本助手对话"
              hideHeader
              placeholder={
                task === "explain" ? "继续提问，了解脚本…" : "继续补充要求…"
              }
              onSend={(text) => active.current?.followUp(text) ?? false}
            />
          </div>
          {state.message && (
            <p
              role="status"
              className="border-t border-line px-4 py-3 text-ui-sm text-ink-mute"
            >
              {state.message}
            </p>
          )}
          {candidate && isReview && (
            <ScriptChanges
              before={source}
              after={candidate}
              name={displayName}
            />
          )}
          {candidate && (
            <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line p-3">
              <span className="mr-auto text-ui-sm text-ink-mute">
                {isReview
                  ? "采纳后只更新草稿，不会执行脚本。"
                  : "AI 提供了可预览的更改。"}
              </span>
              {isReview ? (
                <>
                  <ActionButton
                    tone="secondary"
                    size="regular"
                    onClick={() => setReview(false)}
                  >
                    返回对话
                  </ActionButton>
                  <ActionButton
                    tone="primary"
                    size="regular"
                    onClick={() => {
                      if (
                        !isSameDraft(initial, script) ||
                        !active.current?.canApply(candidate)
                      )
                        return;
                      onApply(candidate, language, displayName);
                      dismiss();
                    }}
                  >
                    采纳为草稿
                  </ActionButton>
                </>
              ) : (
                <ActionButton
                  tone="primary"
                  size="regular"
                  onClick={() => setReview(true)}
                >
                  查看差异
                </ActionButton>
              )}
            </footer>
          )}
        </div>
      ) : (
        <>
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5 text-ui-base">
            <div className="grid gap-3 sm:grid-cols-2">
              {initial ? (
                <div className="min-w-0">
                  <p className="mb-1.5 text-ui-sm text-ink-mute">
                    需要什么帮助
                  </p>
                  <Listbox
                    label="助手任务"
                    value={task}
                    options={tasks}
                    fullWidth
                    onChange={(value) => {
                      if (
                        value === "explain" ||
                        value === "modify" ||
                        value === "repair"
                      ) {
                        setTask(value);
                        setIncludeLog(false);
                      }
                    }}
                  />
                </div>
              ) : (
                <div className="min-w-0">
                  <p className="mb-1.5 text-ui-sm text-ink-mute">脚本语言</p>
                  <Listbox
                    label="脚本语言"
                    value={language}
                    options={languageOptions}
                    fullWidth
                    onChange={(value) => {
                      if (Object.hasOwn(languages, value))
                        setLanguage(value as ScriptLanguage);
                    }}
                  />
                </div>
              )}
              <div className="min-w-0">
                <p className="mb-1.5 text-ui-sm text-ink-mute">
                  本次使用的 Agent
                </p>
                <Listbox
                  label="本次使用的 Agent"
                  value={agentId}
                  options={options}
                  fullWidth
                  disabled={!options.length}
                  placeholder="未配置 Agent"
                  onChange={(id) => {
                    if (id !== agentId) setIncludeLog(false);
                    setAgentId(id);
                  }}
                />
              </div>
            </div>
            {!initial && (
              <label className="block text-ui-sm text-ink-mute">
                脚本名称（仅本地）
                <input
                  className={`${dialogInputClass} mt-1.5`}
                  placeholder={`新建 ${languages[language].label} 脚本`}
                  maxLength={64}
                  value={name}
                  onChange={(e) => setName(e.currentTarget.value)}
                />
              </label>
            )}
            <label className="block text-ui-sm text-ink-mute">
              你的要求
              <textarea
                className={`${settingsTextareaClass} mt-1.5`}
                rows={4}
                maxLength={4000}
                placeholder={placeholders[task]}
                value={description}
                onChange={(e) => setDescription(e.currentTarget.value)}
              />
            </label>
            {state?.phase === "failed" && (
              <p className="text-ui-sm text-ink-mute">
                重新发送会新建对话，只发送本次预览中的内容。
                {state.retryRequest !== undefined &&
                  "已保留最近的追问，请补充必要背景。"}
              </p>
            )}
            {task === "repair" && hasLog && (
              <div>
                <Checkbox
                  label="附加错误输出"
                  checked={includeLog}
                  onChange={setIncludeLog}
                />
                {includeLog && (
                  <>
                    <p className="my-1 text-ui-sm text-ink-mute">
                      仅保留末尾最多 {outputLimit}{" "}
                      个字符，已尝试遮蔽常见凭据。发送前请再次检查并删去敏感信息。
                    </p>
                    <textarea
                      aria-label="本次附加的错误输出"
                      className={`${settingsTextareaClass} font-mono`}
                      rows={4}
                      maxLength={outputLimit}
                      value={log}
                      onChange={(e) => setLog(e.currentTarget.value)}
                    />
                  </>
                )}
              </div>
            )}
            {!isLarge && (
              <Disclosure
                className="rounded-control border border-line bg-base px-3 text-ui-sm"
                layout="row"
                summary={
                  <span className="text-ink-mute">
                    预览发送内容 · 要求
                    {source ? `、源码 ${source.length} 字符` : ""}
                    {input.log ? `、错误输出 ${input.log.length} 字符` : ""}
                  </span>
                }
              >
                <pre className="mb-2 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-ui-sm">
                  {buildPrompt(input).text}
                </pre>
              </Disclosure>
            )}
            <p className="text-ui-sm leading-relaxed text-ink-mute">
              所选 Agent
              可能保留对话原文，发送前请检查凭据和私密信息。助手会拒绝工具授权，返回的脚本需你核对后才能采纳。
            </p>
            {(warning || state?.phase === "failed") && (
              <p className="text-ui-sm text-danger-ink" role="alert">
                {warning || (state?.phase === "failed" ? state.message : "")}
              </p>
            )}
          </div>
          <footer className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-3">
            <ActionButton tone="secondary" size="regular" onClick={dismiss}>
              取消
            </ActionButton>
            <ActionButton
              tone="primary"
              size="regular"
              disabled={!canSend}
              onClick={send}
            >
              {state?.phase === "failed" ? "重新发送" : "确认发送"}
            </ActionButton>
          </footer>
        </>
      )}
    </ModalShell>
  );
}
