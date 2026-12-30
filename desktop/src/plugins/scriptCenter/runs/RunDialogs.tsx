import { folderPath } from "../library/model.ts";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActionButton, Checkbox } from "../../../shared/ui/controls.tsx";
import { CopyButton } from "../../../shared/ui/CopyButton.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import {
  ArrowDownToLineIcon,
  Maximize2Icon,
  Minimize2Icon,
  SparklesIcon,
  SquareIcon,
} from "../../../shared/ui/icons.tsx";
import type { ScriptCenter, ActiveRun } from "../library/state.ts";
import type { ScriptRun } from "../types.ts";
import { elapsed, formatTime } from "../runs/format.ts";
import { Dialog, RunStatus } from "../ui/common.tsx";
import type { Launch } from "./execution.ts";

export function RunConfirm({
  center,
  launch,
}: {
  center: ScriptCenter;
  launch: Launch;
}) {
  const [remember, setRemember] = useState(false);
  const { script, request, profile } = launch;
  return (
    <Dialog
      title={"在本机运行「" + script.name + "」"}
      close={() => center.show(null)}
      wide
      confirm="确认运行"
      submit={() => center.confirmRun(launch, remember)}
    >
      <div className="rounded-control bg-warn-bg px-3 py-2 text-ui-sm leading-relaxed text-warn-ink">
        脚本可以使用当前用户的文件和网络权限。仅运行你已检查并信任的脚本。
      </div>
      <dl className="sc-pairs">
        <dt>脚本</dt>
        <dd>
          {[
            ...folderPath(center.state().library.folders, script.folderId),
            script.fileName,
          ].join(" / ")}{" "}
          · v{script.revision.number} · 独立快照
        </dd>
        <dt>解释器</dt>
        <dd className="font-mono">{request.interpreter}</dd>
        <dt>工作目录</dt>
        <dd>{request.cwd || "临时目录 · 运行结束后清理"}</dd>
        <dt>运行方案</dt>
        <dd>
          {profile.name} · 超时 {profile.timeoutSeconds} 秒
        </dd>
        <dt>参数</dt>
        <dd className="font-mono">
          {request.args.length ? JSON.stringify(request.args) : "无"}
        </dd>
        {request.stdin && (
          <>
            <dt>标准输入</dt>
            <dd className="max-h-28 overflow-auto font-mono whitespace-pre-wrap">
              {request.stdin}
            </dd>
          </>
        )}
      </dl>
      <Disclosure defaultOpen summary="查看本次运行的源码快照" layout="row">
        <pre className="mt-2 max-h-56 overflow-auto rounded-control border border-line bg-base p-3 font-mono text-ui-sm">
          {request.source}
        </pre>
      </Disclosure>
      <div className="flex items-center gap-2">
        <Checkbox
          accessibleName="本次打开期间允许直接运行此配置"
          label="本次打开期间，脚本和配置不变时允许直接运行"
          checked={remember}
          onChange={setRemember}
        />
      </div>
    </Dialog>
  );
}
const noSubscription = () => () => {};
const noOutput = () => undefined;

export function Output({
  center,
  run,
  active,
}: {
  center: ScriptCenter;
  run?: ScriptRun;
  active?: ActiveRun;
}) {
  const live = useSyncExternalStore<
    Pick<ScriptRun, "stdout" | "stderr"> | undefined
  >(
    active?.output.subscribe ?? noSubscription,
    active?.output.getState ?? noOutput,
  );
  const result = live ?? run;
  const [expanded, setExpanded] = useState(false);
  const [paused, setPaused] = useState<ActiveRun["output"]>();
  const viewport = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);
  const following = !!active && paused !== active.output;
  const followLastChunk = useRef(false);
  const expandLabel = expanded ? "还原运行输出" : "放大运行输出";
  useLayoutEffect(() => {
    const pane = viewport.current;
    if (!pane) return;
    if (following || (!active && followLastChunk.current))
      pane.scrollTop = pane.scrollHeight;
    else pane.scrollTop = lastTop.current;
    lastTop.current = pane.scrollTop;
    if (active) followLastChunk.current = following;
  }, [expanded, result, following, active]);
  const script =
    run && center.state().library.scripts.find((s) => s.id === run.scriptId);
  const outdated =
    run &&
    script &&
    (run.version !== script.revision.number || script.draft !== undefined);
  const failure =
    run && !active && run.status !== "success" && run.status !== "stopped";
  const panel = (
    <section
      aria-label="运行输出"
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel border border-line bg-base"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-ui-sm">
        <span className="min-w-0 truncate font-medium text-ink">
          {expanded ? (active?.name ?? run?.name) + " · " : ""}运行输出
        </span>
        {active ? (
          <span role="status" className="text-info-ink">
            {active.isStopping ? "正在停止…" : "运行中"}
          </span>
        ) : (
          run && (
            <>
              <RunStatus status={run.status} />
              <span className="text-ink-mute">
                v{run.version} · {elapsed(run.durationMs)} · 退出码{" "}
                {run.exitCode}
              </span>
            </>
          )
        )}
        <span className="ml-auto" />
        {active && !following && (
          <ActionButton
            size="compact"
            tone="ghost"
            leadingIcon={<ArrowDownToLineIcon />}
            onClick={() => setPaused(undefined)}
          >
            回到底部
          </ActionButton>
        )}
        {active && expanded && (
          <ActionButton
            size="compact"
            tone="danger"
            leadingIcon={<SquareIcon />}
            disabled={active.isStopping}
            onClick={center.stop}
          >
            停止
          </ActionButton>
        )}
        {failure && script && !outdated && (
          <ActionButton
            size="compact"
            tone="ghost"
            leadingIcon={<SparklesIcon />}
            onClick={() => {
              setExpanded(false);
              center.show({
                kind: "assistant",
                id: script.id,
                folderId: script.folderId,
                errorOutput:
                  run.stderr || run.stdout || "退出码 " + run.exitCode,
              });
            }}
          >
            分析失败
          </ActionButton>
        )}
        {result && (
          <>
            <CopyButton
              iconOnly
              label="复制运行输出"
              getText={() =>
                [result.stdout, result.stderr].filter(Boolean).join("\n")
              }
            />
            <IconButton
              aria-label={expandLabel}
              data-hint={expandLabel}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
            </IconButton>
          </>
        )}
      </div>
      <div
        ref={viewport}
        data-run-log=""
        className="min-h-32 flex-1 overflow-auto bg-surface-subtle/40 px-4 py-3"
        onScroll={({ currentTarget: pane }) => {
          lastTop.current = pane.scrollTop;
          const atEnd =
            pane.scrollHeight - pane.clientHeight - pane.scrollTop < 8;
          if (!active) {
            followLastChunk.current = atEnd;
            return;
          }
          if (atEnd !== following) setPaused(atEnd ? undefined : active.output);
        }}
      >
        {failure && outdated && (
          <p className="mb-2 text-ui-sm text-warn-ink">
            这次失败来自 v{run.version}
            ，与当前源码或草稿不同。请先核对版本，再运行需要排查的脚本。
          </p>
        )}
        {result?.stdout && (
          <pre className="font-mono text-ui-sm leading-relaxed break-words whitespace-pre-wrap">
            {result.stdout}
          </pre>
        )}
        {result?.stderr && (
          <pre className="font-mono text-ui-sm leading-relaxed break-words whitespace-pre-wrap text-danger-ink">
            {result.stderr}
          </pre>
        )}
        {!result?.stdout && !result?.stderr && (
          <p className="text-ui-sm text-ink-faint">
            {active
              ? "等待脚本输出…"
              : run
                ? "本次执行未产生控制台输出。"
                : "运行后在这里查看标准输出和错误信息。"}
          </p>
        )}
        {!active && run?.truncated && (
          <p className="pt-2 text-ui-sm text-warn-ink">
            输出已截断，运行记录仅保留摘要。
          </p>
        )}
      </div>
    </section>
  );
  return expanded && result ? (
    <ModalShell
      label="运行输出详情"
      size="preview"
      onDismiss={() => setExpanded(false)}
    >
      {panel}
    </ModalShell>
  ) : (
    panel
  );
}
export function Receipt({
  center,
  run,
}: {
  center: ScriptCenter;
  run: ScriptRun;
}) {
  return (
    <Dialog title="运行详情" close={() => center.show(null)} wide>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 font-semibold break-all text-ink">
          {run.name} · v{run.version}
        </span>
        <ActionButton
          tone="secondary"
          size="compact"
          onClick={() => center.open(run.scriptId)}
        >
          打开脚本
        </ActionButton>
      </div>
      <dl className="sc-pairs">
        <dt>开始时间</dt>
        <dd>
          {formatTime(run.startedAt)} ·{" "}
          {run.origin === "detail" ? "脚本详情" : "概览"}
        </dd>
        <dt>解释器</dt>
        <dd className="font-mono">{run.interpreter}</dd>
        <dt>工作目录</dt>
        <dd className="font-mono">{run.cwd || "临时目录"}</dd>
        <dt>参数方案</dt>
        <dd>{run.profile}</dd>
      </dl>
      <div className="flex min-h-48 flex-col">
        <Output run={run} center={center} />
      </div>
      {run.artifacts.map((path) => (
        <ActionButton
          key={path}
          tone="ghost"
          align="start"
          data-hint={path}
          onClick={() =>
            void center.host.files
              .openInFileManager(path, "reveal")
              .catch(center.report)
          }
        >
          {path}
        </ActionButton>
      ))}
    </Dialog>
  );
}
