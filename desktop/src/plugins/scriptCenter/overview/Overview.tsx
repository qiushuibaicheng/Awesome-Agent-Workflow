import { memo } from "react";
import { Trend } from "./Trend.tsx";
import { useStore } from "zustand";
import { Canvas } from "./Canvas.tsx";
import { ActionButton, StatusDot } from "../../../shared/ui/controls.tsx";
import {
  PlusIcon,
  ImportIcon,
  SparklesIcon,
} from "../../../shared/ui/icons.tsx";
import { FileDisplayIcon } from "../../../shared/ui/file-icons/fileDisplay.tsx";
import { scriptIcons } from "../ui/scriptIcons.ts";
import type { ScriptCenter } from "../library/state.ts";
import { selectedProfile } from "../library/model.ts";
import type { LibraryScript, TileKey } from "../types.ts";
import { ArtifactList, Records } from "../runs/History.tsx";

import { RunButton, RunStatus } from "../ui/common.tsx";
import { formatTime, elapsed, runLabels } from "../runs/format.ts";

function FileLabel({
  center,
  script,
  title,
}: {
  center: ScriptCenter;
  script: LibraryScript;
  title?: string;
}) {
  return (
    <ActionButton
      tone="ghost"
      align="start"
      className="sc-file"
      labelOverflow="truncate"
      data-hint={
        title && title !== script.name
          ? title + " · " + script.fileName
          : script.fileName
      }
      leadingIcon={
        <FileDisplayIcon
          name={scriptIcons[script.language]}
          className="ui-icon-20 shrink-0"
        />
      }
      onClick={() => center.open(script.id)}
    >
      {title ?? script.name}
    </ActionButton>
  );
}
function Start({ center }: { center: ScriptCenter }) {
  return (
    <div className="flex flex-1 flex-col justify-center gap-3 p-4">
      <p className="font-medium">添加第一个脚本</p>
      <p className="text-ui-sm leading-relaxed text-ink-mute">
        导入本地脚本副本，或让 AI 起草。常用脚本可以从这里直接运行。
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton
          size="regular"
          tone="primary"
          leadingIcon={<ImportIcon />}
          onClick={() => center.navigate({ type: "import", folderId: null })}
        >
          导入脚本
        </ActionButton>
        <ActionButton
          size="regular"
          tone="secondary"
          leadingIcon={<PlusIcon />}
          onClick={() => center.navigate({ type: "create", folderId: null })}
        >
          新建脚本
        </ActionButton>
        <ActionButton
          tone="ghost"
          leadingIcon={<SparklesIcon />}
          onClick={() => center.navigate({ type: "generate", folderId: null })}
        >
          AI 生成
        </ActionButton>
        <ActionButton
          tone="ghost"
          size="compact"
          onClick={() => center.navigate({ type: "recover" })}
        >
          从备份找回
        </ActionButton>
      </div>
    </div>
  );
}
export function SummaryCard({
  center,
  card,
  titles,
  quick: scripts,
  script,
}: {
  center: ScriptCenter;
  card: TileKey;
  titles: ReadonlyMap<string, string>;
  quick: readonly LibraryScript[];
  script?: LibraryScript;
}) {
  const count = useStore(center.store, (s) => s.library.scripts.length);
  const runs = useStore(center.store, (s) => s.runs);
  const daily = useStore(center.store, (s) => s.daily);
  const active = useStore(center.store, (s) => s.active);
  if (card === "trend") return <Trend daily={daily} />;
  if (card === "quick") {
    return (
      <>
        <div className="sc-card-head">
          常用脚本
          <span className="text-ui-sm font-normal text-ink-mute">
            {scripts.length} 个
          </span>
        </div>
        {!count ? (
          <Start center={center} />
        ) : scripts.length ? (
          <div className="sc-pins">
            {scripts.map((s) => (
              <div
                key={s.id}
                className="flex min-w-0 items-center gap-1 border-b border-line px-3 last:border-none"
              >
                <FileLabel
                  center={center}
                  script={s}
                  title={titles.get(s.id)}
                />
                <span className="sc-preset max-w-[34%] truncate text-ui-sm text-ink-mute">
                  {selectedProfile(s).name}
                </span>
                <RunButton
                  center={center}
                  script={s}
                  compact
                  displayName={titles.get(s.id)}
                />
              </div>
            ))}
          </div>
        ) : (
          <p className="p-5 text-ui-sm text-ink-mute">
            在左侧右键脚本，选择设为常用。独立卡片不重复显示。
          </p>
        )}
      </>
    );
  }
  if (card === "recent" || card === "failures" || card === "artifacts") {
    const files = card === "artifacts";
    const rows = runs.filter((r) =>
      files
        ? r.artifacts.length > 0
        : card === "recent" || r.status === "error" || r.status === "timeout",
    );
    return (
      <>
        <div className="sc-card-head">
          {files ? "最近产物" : card === "recent" ? "最近运行" : "失败记录"}
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() =>
              center.navigate({
                type: "nav",
                page: files ? "artifacts" : "history",
              })
            }
          >
            {files ? "全部产物" : "全部记录"}
          </ActionButton>
        </div>
        <div className="min-h-0 overflow-auto px-3 pb-3">
          {files ? (
            <ArtifactList
              files={rows
                .flatMap((run) => run.artifacts.map((path) => ({ run, path })))
                .slice(0, 12)}
              center={center}
              compact
            />
          ) : (
            <Records
              rows={rows.slice(0, 12)}
              center={center}
              compact
              empty={card === "failures" ? "最近没有失败记录" : "暂无运行记录"}
            />
          )}
        </div>
      </>
    );
  }
  if (!script) return null;
  const history = runs.filter((r) => r.scriptId === script.id).slice(0, 12);
  const current = active?.scriptId === script.id ? active : null;
  const last = history[0];
  const description = script.description || script.fileName;
  const summary = last
    ? formatTime(last.startedAt) + " · " + elapsed(last.durationMs)
    : description;
  return (
    <>
      <div className="sc-card-head">
        <FileLabel
          center={center}
          script={script}
          title={titles.get(script.id)}
        />
        {current ? (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-ui-sm text-info-ink">
            <StatusDot tone="info" pulse label="运行中" />
            {current.isStopping ? "正在停止" : "运行中"}
          </span>
        ) : (
          last && <RunStatus status={last.status} />
        )}
      </div>
      <div className="sc-script-summary mx-4 min-h-0 flex-1 overflow-hidden text-ui-sm text-ink-mute">
        <p className="truncate" data-hint={summary}>
          {summary}
        </p>
        {last && (
          <p className="mt-2 line-clamp-2 break-words" data-hint={description}>
            {description}
          </p>
        )}
        {history.length > 1 && (
          <div className="sc-recent-status flex items-center gap-2 text-ui-sm text-ink-mute">
            <span>最近 {history.length} 次</span>
            <div className="flex min-w-0 flex-1 items-center gap-1">
              {history
                .slice()
                .reverse()
                .map((r) => (
                  <i
                    key={r.id}
                    data-hint={
                      formatTime(r.startedAt) +
                      " · " +
                      runLabels[r.status] +
                      " · " +
                      elapsed(r.durationMs)
                    }
                    className={`h-2 max-w-6 flex-1 rounded-pill ${r.status === "success" ? "bg-ok-ink/75" : r.status === "stopped" ? "bg-ink-faint" : "bg-danger-ink/80"}`}
                  />
                ))}
            </div>
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <span className="truncate text-ui-sm text-ink-mute">
          {selectedProfile(script).name}
        </span>
        <RunButton
          center={center}
          script={script}
          displayName={titles.get(script.id)}
        />
      </div>
    </>
  );
}
export const Overview = memo(function Overview({
  center,
}: {
  center: ScriptCenter;
}) {
  return (
    <Canvas
      center={center}
      content={(key, titles, quick, script) => (
        <SummaryCard
          center={center}
          card={key}
          titles={titles}
          quick={quick}
          script={script}
        />
      )}
    />
  );
});
