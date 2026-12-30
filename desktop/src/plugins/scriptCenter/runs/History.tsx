import { useState } from "react";
import { useStore } from "zustand";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { ActionButton, Listbox } from "../../../shared/ui/controls.tsx";
import { FileIcon } from "../../../shared/ui/icons.tsx";
import { settingsInputClass } from "../../../shared/ui/inputStyles.ts";
import { pathName } from "../../../shared/panelPaths.ts";
import type { ScriptCenter } from "../library/state.ts";
import type { ScriptRun } from "../types.ts";
import { distinctOutputs } from "./execution.ts";
import { elapsed, formatTime, runLabels } from "../runs/format.ts";
import { RunStatus } from "../ui/common.tsx";

export function Records({
  center,
  rows,
  compact = false,
  empty = "暂无运行记录",
}: {
  center: ScriptCenter;
  rows: readonly ScriptRun[];
  compact?: boolean;
  empty?: string;
}) {
  return (
    <div className="sc-records min-w-0">
      <div className="sc-record sc-head text-ui-sm text-ink-mute">
        <span>脚本名称</span>
        <span>状态</span>
        <span>参数方案</span>
        <span>触发方式</span>
        <span>开始时间</span>
        <span>耗时</span>
      </div>
      {rows.map((run) => (
        <ActionButton
          tone="ghost"
          contentLayout="custom"
          key={run.id}
          className="sc-record w-full text-left"
          onClick={() => center.show({ kind: "receipt", run })}
        >
          <span className="truncate font-medium text-ink" data-hint={run.name}>
            {run.name}
          </span>
          <RunStatus status={run.status} />
          <span className="truncate">{run.profile}</span>
          <span>{run.origin === "overview" ? "概览" : "脚本详情"}</span>
          <span className="truncate tabular-nums">
            {formatTime(run.startedAt)}
          </span>
          <span className="tabular-nums">{elapsed(run.durationMs)}</span>
        </ActionButton>
      ))}
      {!rows.length && (
        <div
          className={`flex items-center justify-center text-ui-sm text-ink-mute ${compact ? "py-6" : "py-12"}`}
        >
          {empty}
        </div>
      )}
    </div>
  );
}
export function ArtifactList({
  center,
  files,
  compact = false,
  filtered = false,
}: {
  center: ScriptCenter;
  files: readonly { run: ScriptRun; path: string }[];
  compact?: boolean;
  filtered?: boolean;
}) {
  return (
    <div className="divide-y divide-line">
      {files.map(({ run, path }) => (
        <div
          key={run.id + ":" + path}
          className={
            compact
              ? "flex items-center gap-2 px-1 py-2"
              : "flex flex-wrap items-center gap-3 py-3"
          }
        >
          <FileIcon className="ui-icon-20 text-ink-mute" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium" data-hint={path}>
              {pathName(path)}
            </p>
            <p className="truncate text-ui-sm text-ink-mute">
              {run.name} · {formatTime(run.startedAt)}
              {!compact && " · " + path}
            </p>
          </div>
          {!compact && (
            <ActionButton
              tone="ghost"
              size="compact"
              onClick={() => center.show({ kind: "receipt", run })}
            >
              运行详情
            </ActionButton>
          )}
          <ActionButton
            tone={compact ? "ghost" : "secondary"}
            data-hint={path}
            size="compact"
            onClick={() =>
              void center.host.files
                .openInFileManager(path, "reveal")
                .catch(center.report)
            }
          >
            显示位置
          </ActionButton>
        </div>
      ))}
      {!files.length && (
        <p className="px-2 py-8 text-center text-ui-sm text-ink-mute">
          {filtered
            ? "没有匹配的文件"
            : "在脚本详情的运行参数里添加产物路径，执行成功后可在这里查看。"}
        </p>
      )}
    </div>
  );
}
export function History({
  center,
  artifacts,
}: {
  center: ScriptCenter;
  artifacts: boolean;
}) {
  const runs = useStore(center.store, (s) => s.runs);
  const hasTotals = useStore(center.store, (s) => s.daily.length > 0);
  const active = useStore(center.store, (s) => s.active);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const text = search.trim().toLowerCase();
  const matchesRun = (run: ScriptRun) =>
    !text ||
    [run.name, run.fileName, run.profile].some((value) =>
      value.toLowerCase().includes(text),
    );
  const matches = artifacts
    ? []
    : runs.filter(
        (run) => (filter === "all" || run.status === filter) && matchesRun(run),
      );
  const query = text.replaceAll("\\", "/");
  const files = artifacts
    ? runs.flatMap((run) => {
        const includeAll = matchesRun(run);
        return distinctOutputs(run.artifacts)
          .filter(
            (path) =>
              includeAll ||
              path.toLowerCase().replaceAll("\\", "/").includes(query),
          )
          .map((path) => ({ path, run }));
      })
    : [];
  return (
    <div className="sc-work">
      <PageHeader
        title={artifacts ? "运行产物" : "运行记录"}
        count={artifacts ? files.length : matches.length}
        description={
          artifacts
            ? "显示方案指定且运行成功后存在的文件，文件保留在原处。"
            : "保留最近 100 次运行和输出摘要。"
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label={artifacts ? "搜索运行产物" : "搜索运行记录"}
              className={`${settingsInputClass} max-w-56`}
              placeholder={artifacts ? "查找文件或脚本" : "搜索脚本或参数方案"}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {!artifacts && (
              <>
                <Listbox
                  label="按状态筛选"
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: "all", label: "全部状态" },
                    ...Object.entries(runLabels).map(([value, label]) => ({
                      value,
                      label,
                    })),
                  ]}
                />
                {(runs.length > 0 || hasTotals) && (
                  <ActionButton
                    tone="ghost"
                    size="compact"
                    disabled={!!active}
                    data-hint={active ? "运行结束后可以清空记录" : undefined}
                    onClick={() => center.show({ kind: "clearHistory" })}
                  >
                    {runs.length ? "清空全部记录" : "清除统计"}
                  </ActionButton>
                )}
              </>
            )}
          </div>
        }
      />
      {active && !artifacts && (
        <div
          role="status"
          className="flex items-center gap-3 rounded-control bg-info-bg px-3 py-2 text-ui-sm text-info-ink"
        >
          <span className="min-w-0 flex-1 truncate">
            {active.name} · {active.isStopping ? "正在停止" : "运行中"}
          </span>
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() => center.open(active.scriptId)}
          >
            查看输出
          </ActionButton>
          <ActionButton
            tone="danger"
            size="compact"
            disabled={active.isStopping}
            onClick={center.stop}
          >
            停止
          </ActionButton>
        </div>
      )}
      {artifacts ? (
        <ArtifactList files={files} center={center} filtered={!!text} />
      ) : (
        <Records
          center={center}
          rows={matches}
          empty={
            text || filter !== "all" ? "没有匹配的运行记录" : "暂无运行记录"
          }
        />
      )}
    </div>
  );
}
