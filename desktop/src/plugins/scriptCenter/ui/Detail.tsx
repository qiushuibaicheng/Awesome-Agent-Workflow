import { deferredView } from "./deferredView.ts";
import { useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ActionButton, Badge, Listbox } from "../../../shared/ui/controls.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { FileDisplayIcon } from "../../../shared/ui/file-icons/fileDisplay.tsx";
import { scriptIcons } from "./scriptIcons.ts";
import {
  SquareTerminalIcon,
  StarFilledIcon,
  StarOutlineIcon,
  PencilIcon,
  SparklesIcon,
  SlidersHorizontalIcon,
} from "../../../shared/ui/icons.tsx";
import { ScriptChanges } from "../assistant/ScriptChanges.tsx";
import type { DetailTab, LibraryScript } from "../types.ts";
import { languages, saveRevision, selectedProfile } from "../library/model.ts";
import type { ScriptCenter } from "../library/state.ts";
import { executableOf } from "../runs/execution.ts";
import { Records } from "../runs/History.tsx";
import { Output } from "../runs/RunDialogs.tsx";
import { formatTime } from "../runs/format.ts";
import { RunButton } from "./common.tsx";
import { ParameterValues } from "./Profiles.tsx";

const ScriptCodeEditor = deferredView(
  async () => (await import("./ScriptCodeEditor.tsx")).ScriptCodeEditor,
  <p role="status" className="text-ui-sm text-ink-mute">
    正在打开源码…
  </p>,
);

// 输入时直接沿用编辑器维护的行数。首次打开或外部替换的快照按相同换行规则统计一次。
const linesByScript = new WeakMap<LibraryScript, number>();
function sourceLines(script: LibraryScript) {
  const known = linesByScript.get(script);
  if (known !== undefined) return known;
  const text = script.draft ?? script.revision.source;
  const breaks = /\r\n?|\n/g;
  let lines = 1;
  while (breaks.test(text)) lines++;
  linesByScript.set(script, lines);
  return lines;
}

type Props = { center: ScriptCenter; script: LibraryScript };
function Source({ script, center }: Props) {
  const source = script.draft ?? script.revision.source;
  const dirty = source !== script.revision.source;
  const canRecover = script.draftBeforeAssistant !== undefined;
  const saving = useStore(center.store, (s) => s.saving);
  const saveError = useStore(center.store, (s) => s.saveError);
  const version = "v" + script.revision.number;
  const status = saveError
    ? (dirty ? "草稿" : version) + " · 修改尚未写入本机"
    : saving
      ? (dirty ? "草稿" : version) + " · 正在保存…"
      : dirty
        ? "本机草稿 · 请保存版本后再运行"
        : "已保存 " + version;
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function save() {
    let next: LibraryScript;
    try {
      next = saveRevision(script, source, "编辑源码");
      center.changeScript(script.id, (current) => {
        if (current !== script) throw new Error("脚本已变化，请核对后再保存");
        return next;
      });
    } catch (error) {
      center.report(error);
      return;
    }
    try {
      await center.flush();
    } catch {
      // 写入失败时工作区展示重试、备份和冲突处理入口。
      return;
    }
    const current = center.state();
    if (
      mounted.current &&
      !current.saveError &&
      current.selectedId === script.id &&
      current.library.scripts.includes(next)
    )
      center.notify("已保存新版本 v" + next.revision.number);
  }
  return (
    <div className="flex min-h-72 min-w-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto min-w-0 text-ui-sm text-ink-mute">
          {status} · {sourceLines(script)} 行
        </span>
        <ActionButton
          tone="ghost"
          size="compact"
          disabled={!dirty && !canRecover}
          onClick={() => center.show({ kind: "discardDraft", id: script.id })}
        >
          {canRecover ? "恢复采纳前的草稿" : "放弃草稿"}
        </ActionButton>
        <ActionButton
          tone="secondary"
          size="compact"
          disabled={!dirty}
          onClick={() => void save()}
        >
          保存版本
        </ActionButton>
      </div>
      <ScriptCodeEditor
        value={source}
        language={script.language}
        onChange={(value, lines) => {
          center.changeScript(
            script.id,
            (s) => {
              const next = {
                ...s,
                draft: value === s.revision.source ? undefined : value,
              };
              linesByScript.set(next, lines);
              return next;
            },
            true,
          );
        }}
      />
    </div>
  );
}
function Versions({ script, center }: Props) {
  const [preview, setPreview] = useState<number | null>(null);
  return (
    <div className="divide-y divide-line">
      {[script.revision, ...script.previous].map((version) => {
        const matchesCurrent = version.source === script.revision.source;
        return (
          <div key={version.number} className="py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">v{version.number}</span>
              <span className="min-w-0 flex-1 truncate">{version.note}</span>
              <span className="text-ui-sm text-ink-mute">
                {formatTime(version.savedAt)}
              </span>
              <ActionButton
                tone="ghost"
                size="compact"
                onClick={() =>
                  setPreview(preview === version.number ? null : version.number)
                }
              >
                {preview === version.number
                  ? "收起"
                  : matchesCurrent
                    ? "查看源码"
                    : "查看差异"}
              </ActionButton>
              {version !== script.revision ? (
                <ActionButton
                  tone="secondary"
                  size="compact"
                  disabled={matchesCurrent}
                  onClick={() =>
                    center.show({
                      kind: "restore",
                      id: script.id,
                      version: version.number,
                    })
                  }
                >
                  {matchesCurrent ? "与当前版本相同" : "恢复"}
                </ActionButton>
              ) : (
                <Badge>当前版本</Badge>
              )}
            </div>
            {preview === version.number && !matchesCurrent && (
              <div className="mt-3 flex h-64 min-w-0 flex-col overflow-hidden rounded-control border border-line">
                <span className="border-b border-line bg-surface-subtle px-3 py-2 text-ui-sm text-ink-mute">
                  当前版本与 v{version.number} 的差异
                </span>
                <ScriptChanges
                  before={script.revision.source}
                  after={version.source}
                  name={script.fileName}
                />
              </div>
            )}
            {preview === version.number && matchesCurrent && (
              <pre className="mt-3 max-h-80 overflow-auto rounded-control bg-surface-subtle p-3 font-mono text-ui-sm">
                {version.source}
              </pre>
            )}
          </div>
        );
      })}
      <p className="pt-3 text-ui-sm text-ink-mute">
        保留当前版本及最近 15 个源码版本。恢复不会改变参数或解释器。
      </p>
    </div>
  );
}

export function Detail({ center, script }: Props) {
  const state = useStore(center.store);
  const executable = executableOf(script, state.interpreters);
  const profile = selectedProfile(script);
  const rows = state.runs.filter((r) => r.scriptId === script.id);
  const active =
    state.active?.scriptId === script.id ? state.active : undefined;
  const run = state.latest?.scriptId === script.id ? state.latest : rows[0];
  const id = script.id;
  return (
    <div data-script-detail={id} className="sc-work">
      <PageHeader
        title={
          <span className="inline-flex min-w-0 max-w-full items-center gap-1">
            <span className="truncate" data-hint={script.name}>
              {script.name}
            </span>
            <IconButton
              aria-label={script.favorite ? "取消收藏" : "收藏脚本"}
              aria-pressed={script.favorite}
              onClick={() =>
                center.navigate({
                  type: "favorite",
                  id,
                  value: !script.favorite,
                })
              }
            >
              {script.favorite ? (
                <StarFilledIcon className="text-warn-ink" />
              ) : (
                <StarOutlineIcon />
              )}
            </IconButton>
          </span>
        }
        leading={
          <FileDisplayIcon
            name={scriptIcons[script.language]}
            className="ui-icon-40"
          />
        }
        description={
          <span className="flex min-w-0 items-baseline gap-1">
            <span className="min-w-0 truncate" data-hint={script.fileName}>
              {script.fileName}
            </span>
            <span className="shrink-0">
              · {languages[script.language].label} · v{script.revision.number}
            </span>
          </span>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton
              size="regular"
              tone="secondary"
              leadingIcon={<SparklesIcon />}
              onClick={() =>
                center.show({
                  kind: "assistant",
                  id,
                  folderId: script.folderId,
                })
              }
            >
              AI 助手
            </ActionButton>
            <RunButton center={center} script={script} origin="detail" />
            <IconButton
              aria-label="编辑脚本信息"
              data-hint="编辑脚本信息"
              onClick={() => center.show({ kind: "edit", id })}
            >
              <PencilIcon />
            </IconButton>
          </div>
        }
      />
      {script.description && (
        <p className="break-words text-ink-mute">{script.description}</p>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-control border border-line bg-surface-subtle px-3 py-1.5 text-ui-sm">
        <SquareTerminalIcon className="ui-icon-16 text-ink-mute" />
        <span>解释器</span>
        <Badge>{script.interpreter ? "单独指定" : "跟随默认"}</Badge>
        <code
          className="min-w-0 flex-1 truncate text-ink-mute"
          data-hint={executable || undefined}
        >
          {executable ||
            (state.isDiscovering
              ? "正在检测…"
              : center.host.scripts
                ? "未找到解释器"
                : "网页预览 · 未连接本机运行服务")}
        </code>
        <ActionButton
          tone="ghost"
          size="compact"
          onClick={() => center.show({ kind: "interpreter", id })}
        >
          更换
        </ActionButton>
      </div>
      <div className="shrink-0 overflow-x-auto border-b border-line">
        <SegmentedControl<DetailTab>
          groupLabel="脚本详情"
          tabs
          value={state.tab}
          appearance="sliding-underline"
          options={[
            { value: "params", label: "运行参数" },
            {
              value: "source",
              label: "源代码",
              dot: script.draft !== undefined,
            },
            { value: "history", label: "执行记录" },
            { value: "versions", label: "版本历史" },
          ]}
          onChange={center.setTab}
        />
      </div>
      {state.tab === "params" ? (
        <>
          {script.draft !== undefined && (
            <div className="flex flex-wrap items-center gap-2 text-ui-sm text-warn-ink">
              源码有未保存的草稿。
              <ActionButton
                tone="ghost"
                size="compact"
                onClick={() => center.setTab("source")}
              >
                检查草稿
              </ActionButton>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ui-sm text-ink-mute">参数方案</span>
            <Listbox
              label="参数方案"
              value={profile.id}
              options={script.profiles.map((item) => ({
                value: item.id,
                label: item.name,
              }))}
              onChange={(profileId) =>
                center.changeScript(id, (s) => ({ ...s, profileId }))
              }
            />
            <span
              className="min-w-0 flex-1 truncate text-ui-sm text-ink-faint"
              data-hint={profile.cwd || "临时目录"}
            >
              {profile.cwd || "临时目录"} · {profile.timeoutSeconds} 秒
            </span>
            <ActionButton
              tone="ghost"
              size="compact"
              leadingIcon={<SlidersHorizontalIcon />}
              onClick={() => center.show({ kind: "profile", id })}
            >
              配置参数
            </ActionButton>
          </div>
          {!!profile.fields.length && (
            <ParameterValues center={center} script={script} />
          )}
          <p className="text-ui-sm text-ink-mute">
            {profile.fields.length
              ? "更改自动保存到当前方案。"
              : "此方案不带命令行参数。"}
            概览快捷运行沿用这里的配置。
          </p>
          <div className="flex min-h-60 flex-1 flex-col">
            <Output center={center} run={run} active={active} />
          </div>
        </>
      ) : state.tab === "source" ? (
        <Source {...{ center, script }} />
      ) : state.tab === "history" ? (
        <Records center={center} rows={rows} />
      ) : (
        <Versions {...{ center, script }} />
      )}
    </div>
  );
}
