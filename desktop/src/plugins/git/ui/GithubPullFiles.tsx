import { useId, useMemo, useState } from "react";
import { reviewFileTree } from "../review/fileTree.ts";
import { ReviewFileTree } from "./ReviewFileTree.tsx";
import { ActionButton, Badge } from "../../../shared/ui/controls.tsx";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import {
  CheckIcon,
  ChevronRightIcon,
  FileDiffIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  MessageCircleIcon,
} from "../../../shared/ui/icons.tsx";
import type {
  GithubPage,
  GithubPullFile,
  GithubRepository,
} from "../review/codehubReview.ts";
import type { GithubViewedFiles } from "../review/viewedFiles.ts";
import { reviewModel } from "../review/review.ts";
import { GitReviewDiff } from "./GitReviewDiff.tsx";
import { GitLineTotals } from "./GitLineStats.tsx";
import type { GithubNoteLocation } from "./GithubPullNotes.tsx";

export function GithubPullFiles({
  page,
  repository,
  number,
  revision,
  total,
  viewedFiles,
  revealComment,
  notes,
  onFocusNote,
  onAddComment,
}: {
  page: GithubPage<GithubPullFile>;
  repository: GithubRepository;
  number: number;
  revision: string;
  total?: number;
  viewedFiles: GithubViewedFiles;
  revealComment?: GithubNoteLocation;
  notes: readonly GithubNoteLocation[];
  onAddComment?: (path: string, side: "old" | "new", line: number) => void;
  onFocusNote: (key: string) => void;
}) {
  const [selectedPath, select] = useState(revealComment?.path);
  const [query, setQuery] = useState("");
  const [saveError, setSaveError] = useState(false);
  const [viewed, setViewed] = useState<ReadonlySet<string>>(
    () => new Set(viewedFiles.read(repository, number, revision)),
  );
  const treeId = useId();
  const [isTreeOpen, setTreeOpen] = useState(true);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const needle = query.trim().toLowerCase();
  const { root, ordered: visible } = useMemo(
    () => reviewFileTree(page.items, needle),
    [page.items, needle],
  );
  function toggleFolder(path: string) {
    const next = new Set(collapsed);
    if (!next.delete(path)) next.add(path);
    setCollapsed(next);
  }
  function selectFile(path: string) {
    select(path);
    if (collapsed.size)
      setCollapsed(
        new Set([...collapsed].filter((dir) => !path.startsWith(dir + "/"))),
      );
  }
  const index = Math.max(
    0,
    visible.findIndex((item) => item.filename === selectedPath),
  );
  const file = visible[index];
  const patch = file?.patch;
  const model = useMemo(
    () => (patch ? reviewModel({ patch, notice: null }) : null),
    [patch],
  );
  const line =
    file?.filename === revealComment?.path ? revealComment?.line : undefined;
  const location = useMemo(
    () =>
      line == null
        ? undefined
        : {
            first: line,
            last: line,
            side:
              revealComment?.side === "LEFT"
                ? ("old" as const)
                : ("new" as const),
          },
    [line, revealComment?.side],
  );
  const locations = useMemo(() => {
    const result = new Map<string, string>();
    for (const note of notes) {
      const key = note.side + ":" + note.line;
      if (note.path === file?.filename && !result.has(key))
        result.set(key, note.key);
    }
    return result;
  }, [notes, file?.filename]);
  const isRevealUnavailable =
    selectedPath === revealComment?.path &&
    revealComment &&
    !needle &&
    (file?.filename !== revealComment.path ||
      (location &&
        !model?.rows.some(
          (row) =>
            (location.side === "old" ? row.old : row.next) === location.first,
        )));
  const hasViewed = file !== undefined && viewed.has(file.filename);
  const viewedCount = page.items.filter((item) =>
    viewed.has(item.filename),
  ).length;
  const fileCount = total ?? page.items.length;

  if (!page.items.length)
    return <EmptyState icon={<FileDiffIcon />} title="没有文件变更" />;

  function toggleViewed(path: string) {
    const next = new Set(viewed);
    if (!next.delete(path)) next.add(path);
    try {
      viewedFiles.save(repository, number, revision, [...next]);
      setViewed(next);
      setSaveError(false);
    } catch {
      setSaveError(true);
    }
  }

  return (
    <section
      aria-label="文件差异"
      className="@container/files h-full min-h-0 min-w-0 bg-base"
    >
      <div className="flex h-full min-h-0 flex-col @[40rem]/files:flex-row">
        {isTreeOpen && (
          <nav
            id={treeId}
            aria-label="变更文件"
            className="flex min-h-0 min-w-0 shrink-0 flex-col border-b border-line bg-surface max-h-[40%] @[40rem]/files:max-h-none @[40rem]/files:w-[clamp(12rem,26%,17rem)] @[40rem]/files:border-r @[40rem]/files:border-b-0"
          >
            <div className="flex shrink-0 items-center justify-between gap-1 px-3 pt-2 pb-1.5">
              <h3 className="text-ui-sm font-semibold">变更文件</h3>
              <Badge
                compact
                tone={viewedCount === fileCount ? "ok" : "neutral"}
              >
                {viewedCount}/{fileCount} 已阅
              </Badge>
            </div>
            <PageFilterSearch
              label="筛选变更文件"
              placeholder="按路径筛选"
              className="mx-2 mb-1 shrink-0"
              compact
              value={query}
              onChange={(value) => {
                setQuery(value);
                setCollapsed(new Set());
              }}
            />
            {file && (
              <ReviewFileTree
                root={root}
                activePath={file.filename}
                viewed={viewed}
                collapsed={collapsed}
                onToggle={toggleFolder}
                onSelect={selectFile}
              />
            )}
          </nav>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {page.hasMore && (
            <p className="px-3 py-1 text-ui-caption text-ink-mute">
              当前加载前 100 个文件，可在 CodeHub 查看全部。
            </p>
          )}
          {file ? (
            <>
              <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2">
                <IconButton
                  aria-label={isTreeOpen ? "收起文件树" : "展开文件树"}
                  data-hint={isTreeOpen ? "收起文件树" : "展开文件树"}
                  aria-controls={isTreeOpen ? treeId : undefined}
                  aria-expanded={isTreeOpen}
                  onClick={() => setTreeOpen(!isTreeOpen)}
                >
                  {isTreeOpen ? (
                    <PanelLeftCloseIcon className="ui-icon-16" />
                  ) : (
                    <PanelLeftOpenIcon className="ui-icon-16" />
                  )}
                </IconButton>
                <span
                  className="min-w-0 flex-1 truncate text-ui-sm font-mono"
                  data-hint={file.filename}
                >
                  {file.previous_filename ? file.previous_filename + " → " : ""}
                  {file.filename}
                </span>
                <GitLineTotals
                  added={file.additions}
                  removed={file.deletions}
                />
                <ActionButton
                  tone="secondary"
                  size="compact"
                  aria-pressed={hasViewed}
                  data-hint="已阅进度保存在此设备"
                  onClick={() => toggleViewed(file.filename)}
                  leadingIcon={
                    hasViewed ? (
                      <CheckIcon className="ui-icon-14 text-ok-ink" />
                    ) : undefined
                  }
                >
                  {hasViewed ? "已阅" : "标记已阅"}
                </ActionButton>
                <IconButton
                  aria-label="上一文件"
                  data-hint="上一文件"
                  disabled={index === 0}
                  onClick={() => selectFile(visible[index - 1]!.filename)}
                >
                  <ChevronRightIcon className="ui-icon-16 rotate-180" />
                </IconButton>
                <IconButton
                  aria-label="下一文件"
                  data-hint="下一文件"
                  disabled={index + 1 >= visible.length}
                  onClick={() => selectFile(visible[index + 1]!.filename)}
                >
                  <ChevronRightIcon className="ui-icon-16" />
                </IconButton>
              </div>
              {saveError && (
                <p
                  role="alert"
                  className="px-3 py-2 text-ui-sm text-danger-ink"
                >
                  无法保存已阅进度，请重试。
                </p>
              )}
              {isRevealUnavailable && (
                <p role="status" className="px-3 py-2 text-ui-sm text-warn-ink">
                  当前补丁未包含批注对应的位置。
                </p>
              )}
              <div
                key={file.filename}
                className="min-h-0 flex-1 overflow-auto p-3"
              >
                {model ? (
                  <div className="overflow-hidden rounded-control border border-line">
                    <GitReviewDiff
                      model={model}
                      location={location}
                      onAddComment={
                        onAddComment
                          ? (side, line) =>
                              onAddComment(file.filename, side, line)
                          : undefined
                      }
                      lineAction={
                        locations.size
                          ? (side, number) => {
                              const key = locations.get(
                                (side === "old" ? "LEFT" : "RIGHT") +
                                  ":" +
                                  number,
                              );
                              return (
                                key && (
                                  <IconButton
                                    aria-label={"查看第 " + number + " 行批注"}
                                    data-hint="查看批注"
                                    iconSize="compact"
                                    onClick={() => onFocusNote(key)}
                                  >
                                    <MessageCircleIcon className="ui-icon-14 text-brand" />
                                  </IconButton>
                                )
                              );
                            }
                          : undefined
                      }
                    />
                  </div>
                ) : (
                  <EmptyState
                    title="没有可显示的文本差异"
                    description={
                      file.notice ?? "CodeHub 未返回该文件的文本补丁。"
                    }
                  />
                )}
              </div>
            </>
          ) : (
            <EmptyState
              title="没有匹配的文件"
              description="试试文件名或路径的一部分。"
            />
          )}
        </div>
      </div>
    </section>
  );
}
