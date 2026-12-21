import { useCallback, useState } from "react";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { Badge } from "../../../shared/ui/controls.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import {
  ChevronRightIcon,
  GitBranchIcon,
  GripVerticalIcon,
} from "../../../shared/ui/icons.tsx";
import {
  githubRepoKey,
  type GithubRepository,
  type GithubReviewTarget,
} from "../review/codehubReview.ts";
import { githubDraftKey } from "../review/githubReviewDrafts.ts";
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
  const [collapsed, setCollapsed] = useState<
    Partial<Record<ReviewGroup, boolean>>
  >({});
  const { list, order, drag, notice, hasSaveError, headerProps } =
    useReviewGroupOrder(accountId, review?.groupPreferences);
  const load = useCallback(
    async (signal: AbortSignal) => {
      if (inbox) return accountId ? inbox(accountId, signal) : emptyInbox;
      if (!review) throw new Error("请在 AAW 桌面版中打开 CodeHub 代码审查。");
      await review.connect();
      const { viewer, teams } = review.state.getState();
      return loadGithubInbox(
        repository,
        viewer ?? "",
        teams,
        review.read,
        signal,
      );
    },
    [inbox, accountId, review, repository],
  );
  return (
    <div
      aria-label="审查分组"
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
      <GithubReviewResource load={load} loadingLabel="正在读取 CodeHub 待办…">
        {(groups) => (
          <>
            {groups.warning && (
              <p role="alert" className="px-2 text-ui-sm text-warn-ink">
                {groups.warning}
              </p>
            )}
            {order.map((group, index) => {
              const label = reviewGroupNames[group];
              const items = groups[group];
              if (!items) return null;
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
                  </div>
                  {!isCollapsed && (
                    <>
                      {items.length === 0 && (
                        <p className="px-2 py-1 text-ui-base text-ink-faint">
                          暂无开启中的请求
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
                            data-hint={[
                              item.repository.host,
                              item.repository.owner +
                                "/" +
                                item.repository.name,
                              item.title,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                            onClick={() => onSelect(item)}
                          >
                            <GitBranchIcon className="ui-icon-14 shrink-0 text-ink-mute" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-ink">
                                {item.title}
                              </span>
                              <span className="block truncate text-ui-caption text-ink-mute">
                                {item.repository.host
                                  ? item.repository.host + " · "
                                  : ""}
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
            })}
          </>
        )}
      </GithubReviewResource>
    </div>
  );
}
