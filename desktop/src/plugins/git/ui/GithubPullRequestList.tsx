import { useCallback, useState } from "react";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { ActionButton, Badge } from "../../../shared/ui/controls.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import {
  ChevronRightIcon,
  GitBranchIcon,
  GripVerticalIcon,
} from "../../../shared/ui/icons.tsx";
import type {
  GithubRepository,
  GithubReviewTarget,
} from "../review/githubPullRequests.ts";
import { githubDraftKey, githubRepoKey } from "../review/githubReviewDrafts.ts";
import type { GithubReviewWorkspace } from "../review/githubReviewWorkspace.ts";
import {
  emptyInbox,
  loadGithubInbox,
  reviewGroupNames,
  type LoadReviewInbox,
  type ReviewGroup,
  type ReviewItem,
} from "../review/reviewGroups.ts";
import { GithubReviewResource } from "./GithubReviewResource.tsx";
import { useReviewGroupOrder } from "./useReviewGroupOrder.ts";

export function GithubPullRequestList({
  accountId,
  inbox,
  repository,
  selected,
  onSelect,
  review,
  cwd,
  toolPaths,
}: {
  accountId?: string;
  inbox?: LoadReviewInbox;
  repository?: GithubRepository;
  selected?: GithubReviewTarget;
  onSelect: (item: ReviewItem) => void;
  review?: GithubReviewWorkspace;
  cwd?: string | null;
  toolPaths?: () => object;
}) {
  const status = useRegisteredSnapshot(review?.state, (state) => state);
  const login = status?.viewer;
  const teams = status?.teams;
  const read = review?.read;
  const batch = status?.batch;
  const [collapsed, setCollapsed] = useState<
    Partial<Record<ReviewGroup, boolean>>
  >({});
  const { list, order, drag, notice, hasSaveError, headerProps } =
    useReviewGroupOrder(accountId, review?.groupPreferences);
  const [attempt, setAttempt] = useState(0);
  const [feedback, setFeedback] = useState<{
    readonly text: string;
    readonly errors: readonly string[];
  }>();
  const load = useCallback(
    async (signal: AbortSignal) => {
      if (!accountId) return emptyInbox;
      if (inbox) return inbox(accountId, signal);
      if (!repository || !login || !read) return emptyInbox;
      return loadGithubInbox(repository, login, teams ?? null, read, signal);
    },
    [accountId, inbox, repository, login, read, teams],
  );

  async function runReview() {
    if (!review || !cwd || !login || !repository || inbox) return;
    setFeedback(undefined);
    try {
      const result = await review.run(repository, cwd, toolPaths?.() ?? {});
      const text =
        result.completed || result.failures.length
          ? "已审查 " +
            result.completed +
            " 个 PR，新增 " +
            result.generated +
            " 条本地建议。"
          : "当前没有待你审查的 PR。";
      setFeedback({ text, errors: result.failures });
      setAttempt((value) => value + 1);
    } catch (error) {
      setFeedback({
        text: "",
        errors: [error instanceof Error ? error.message : "无法开始审查。"],
      });
    }
  }

  return (
    <div
      aria-label="PR 分组"
      role="navigation"
      ref={list}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <span className="sr-only" role="status">
        {notice}
      </span>
      {hasSaveError && (
        <p role="alert" className="px-2 text-ui-sm text-warn-ink">
          无法保存顺序，本次调整仅在当前页面生效。
        </p>
      )}
      <GithubReviewResource
        key={attempt}
        load={load}
        loadingLabel="正在读取 PR…"
      >
        {(groups) =>
          order.map((group, index) => {
            const label = reviewGroupNames[group];
            const items = groups[group];
            const isCollapsed = !!collapsed[group];
            const isDragged = drag?.group === group;
            const isTarget = drag?.to === index && !isDragged;
            return (
              <section
                key={group}
                aria-label={label}
                className={
                  "relative mb-3 last:mb-0" + (isDragged ? " opacity-50" : "")
                }
              >
                {isTarget && (
                  <div
                    aria-hidden="true"
                    className={
                      "pointer-events-none absolute inset-x-2 h-0.5 rounded-pill bg-ink-mute " +
                      (order.indexOf(drag.group) < index
                        ? "-bottom-1"
                        : "-top-1")
                    }
                  />
                )}
                <div className="flex items-center">
                  <NavigationRow
                    data-review-header=""
                    aria-expanded={!isCollapsed}
                    aria-label={label}
                    aria-keyshortcuts="ArrowUp ArrowDown"
                    data-hint="点击展开或收起，拖动或按上下方向键排序"
                    className="group flex-1 cursor-grab touch-none select-none text-ink-mute hover:text-ink active:cursor-grabbing"
                    {...headerProps(group, () =>
                      setCollapsed((prev) => ({
                        ...prev,
                        [group]: !prev[group],
                      })),
                    )}
                  >
                    <span className="inline-flex items-center gap-1 text-ui-base font-medium">
                      {label}
                      <ChevronRightIcon
                        aria-hidden="true"
                        className={
                          "ui-icon-14 transition-all " +
                          (isCollapsed
                            ? ""
                            : "rotate-90 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100")
                        }
                      />
                    </span>
                    <GripVerticalIcon
                      aria-hidden="true"
                      className="ui-icon-14 ml-auto text-ink-faint opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                    />
                  </NavigationRow>
                  {group === "inspection" &&
                    items.length > 0 &&
                    !inbox &&
                    login &&
                    repository &&
                    review && (
                      <ActionButton
                        size="compact"
                        tone="ghost"
                        disabled={!!batch || !cwd}
                        data-hint={
                          !cwd
                            ? "打开本地项目以运行 Agent"
                            : "为待检视的 PR 生成本地建议"
                        }
                        onClick={() => void runReview()}
                      >
                        一键审查
                      </ActionButton>
                    )}
                </div>
                {!isCollapsed && (
                  <>
                    {items.length === 0 && (
                      <p className="px-2 py-1 text-ui-base text-ink-faint">
                        没有 Pull Request
                      </p>
                    )}
                    {items.map((item) => {
                      const repo = githubRepoKey(item.repository);
                      const scope =
                        login && item.revision
                          ? {
                              repository: item.repository,
                              number: item.number,
                              viewer: login,
                              revision: item.revision,
                            }
                          : undefined;
                      const pending = scope
                        ? ((
                            status?.scopes[githubDraftKey(scope)] ??
                            review?.readDrafts(scope)
                          )?.filter((draft) => draft.state === "pending")
                            .length ?? 0)
                        : 0;
                      return (
                        <NavigationRow
                          key={repo + "/" + item.number}
                          aria-current={
                            selected?.number === item.number &&
                            githubRepoKey(selected.repository) === repo
                              ? "true"
                              : undefined
                          }
                          data-hint={item.title}
                          onClick={() => onSelect(item)}
                        >
                          <GitBranchIcon className="ui-icon-14 shrink-0 text-ink-mute" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-ink">
                              {item.title}
                            </span>
                            <span className="block truncate text-ui-caption text-ink-mute">
                              {item.repository.name} #{item.number}
                              {item.author ? " · " + item.author : ""}
                              {pending > 0
                                ? " · " + pending + " 条本地建议"
                                : ""}
                            </span>
                          </span>
                          {item.draft && (
                            <Badge tone="neutral" compact>
                              草稿
                            </Badge>
                          )}
                        </NavigationRow>
                      );
                    })}
                  </>
                )}
              </section>
            );
          })
        }
      </GithubReviewResource>
      {repository && batch?.repository === githubRepoKey(repository) && (
        <p className="px-1 text-ui-sm text-ink-mute" role="status">
          {batch.label}
        </p>
      )}
      {feedback && (
        <div className="space-y-1 px-1 text-ui-sm" role="status">
          {feedback.text && <p className="text-ink-mute">{feedback.text}</p>}
          {feedback.errors.length > 0 && (
            <Disclosure
              className="text-warn-ink"
              summary={feedback.errors.length + " 项审查未完成"}
            >
              <ul className="space-y-1">
                {feedback.errors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            </Disclosure>
          )}
        </div>
      )}
    </div>
  );
}
