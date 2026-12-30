import { useState } from "react";
import { useStore } from "zustand";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { ActionButton, Listbox } from "../../../shared/ui/controls.tsx";
import { settingsInputClass } from "../../../shared/ui/inputStyles.ts";
import type { ScriptCenter } from "../library/state.ts";
import type { ScriptRun } from "../types.ts";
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
export function History({ center }: { center: ScriptCenter }) {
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
  const matches = runs.filter(
    (run) => (filter === "all" || run.status === filter) && matchesRun(run),
  );
  return (
    <div className="sc-work">
      <PageHeader
        title="运行记录"
        count={matches.length}
        description="保留最近 100 次运行和输出摘要。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="搜索运行记录"
              className={`${settingsInputClass} max-w-56`}
              placeholder="搜索脚本或参数方案"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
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
          </div>
        }
      />
      {active && (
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
      <Records
        center={center}
        rows={matches}
        empty={text || filter !== "all" ? "没有匹配的运行记录" : "暂无运行记录"}
      />
    </div>
  );
}
