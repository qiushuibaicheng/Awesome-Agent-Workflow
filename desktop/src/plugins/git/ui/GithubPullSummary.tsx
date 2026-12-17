import { useCallback, useState } from "react";
import { Badge, Listbox } from "../../../shared/ui/controls.tsx";
import { GitBranchIcon, MessageCircleIcon } from "../../../shared/ui/icons.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { formatLastOpened } from "../../../shared/workspaceText.ts";
import {
  formatGithubActivityTime,
  githubActivity,
} from "../review/githubActivity.ts";
import {
  listGithubPullActivity,
  type GithubPullRequest,
  type GithubRead,
  type GithubRepository,
} from "../review/githubPullRequests.ts";
import { GithubPullChecks } from "./GithubPullChecks.tsx";
import { GithubReviewResource } from "./GithubReviewResource.tsx";

export function GithubPullSummary({
  repository,
  pr,
  openExternal,
  read,
}: {
  repository: GithubRepository;
  pr: GithubPullRequest;
  openExternal: (url: string) => Promise<void>;
  read?: GithubRead;
}) {
  const reviewers = [
    ...(pr.requested_reviewers ?? []).map((person) => person.login),
    ...(pr.requested_teams ?? []).map((team) => team.name || team.slug),
  ];
  const labels = pr.labels ?? [];
  return (
    <div className="mx-auto grid max-w-6xl content-start items-start gap-5 px-4 py-5 lg:grid-cols-[minmax(0,2fr)_minmax(13rem,1fr)]">
      <div className="min-w-0">
        <section className="space-y-3 border-b border-line pb-4">
          <PageHeader title="PR 描述" size="section" />
          {pr.body?.trim() ? (
            <MarkdownView
              text={pr.body}
              canRenderMedia={false}
              onOpenExternal={openExternal}
            />
          ) : (
            <p className="text-ui-sm text-ink-mute">这个 PR 没有描述。</p>
          )}
        </section>
        <GithubPullActivity
          pr={pr}
          repository={repository}
          openExternal={openExternal}
          read={read}
        />
      </div>
      <aside aria-label="PR 状态详情" className="min-w-0 space-y-3">
        <section className="rounded-control border border-line bg-surface px-4 py-3">
          <PageHeader title="审查者" size="section" />
          <div className="mt-2 flex flex-wrap gap-1.5 text-ui-sm text-ink-mute">
            {reviewers.length
              ? reviewers.map((name, index) => (
                  <Badge key={name + "-" + index}>{name}</Badge>
                ))
              : "无审查者"}
          </div>
        </section>
        <GithubPullChecks
          repository={repository}
          revision={pr.head.sha}
          read={read}
        />
        <section className="rounded-control border border-line bg-surface px-4 py-3">
          <PageHeader title="标签" size="section" />
          <div className="mt-2 flex flex-wrap gap-1.5 text-ui-sm text-ink-mute">
            {labels.length
              ? labels.map((label) => (
                  <Badge key={label.id}>{label.name}</Badge>
                ))
              : "无标签"}
          </div>
        </section>
      </aside>
    </div>
  );
}

function GithubPullActivity({
  repository,
  pr,
  openExternal,
  read,
}: {
  repository: GithubRepository;
  pr: GithubPullRequest;
  openExternal: (url: string) => Promise<void>;
  read?: GithubRead;
}) {
  const [filter, setFilter] = useState<"all" | "discussion">("all");
  const load = useCallback(
    (signal: AbortSignal) =>
      listGithubPullActivity(repository, pr.number, signal, read),
    [repository, pr.number, read],
  );
  return (
    <section className="space-y-3 pt-4">
      <PageHeader
        title="活动"
        size="section"
        actions={
          <Listbox
            label="筛选 PR 活动"
            value={filter}
            options={[
              { value: "all", label: "全部活动" },
              { value: "discussion", label: "评论和审查" },
            ]}
            onChange={(value) =>
              setFilter(value === "discussion" ? "discussion" : "all")
            }
          />
        }
      />
      <GithubReviewResource load={load} loadingLabel="正在读取 PR 活动…">
        {({ items, hasMore }) => {
          const list = githubActivity(pr, items).filter(
            (item) =>
              filter === "all" ||
              item.kind === "comment" ||
              item.kind === "review",
          );
          return list.length ? (
            <>
              <ol aria-label="PR 活动" className="space-y-2">
                {list.map((item) => {
                  const Icon =
                    item.kind === "comment" || item.kind === "review"
                      ? MessageCircleIcon
                      : GitBranchIcon;
                  return (
                    <li
                      key={item.id}
                      className="rounded-control border border-line bg-surface px-3 py-2"
                    >
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-ui-sm">
                        <Icon className="ui-icon-14 shrink-0 self-center text-ink-mute" />
                        <span className="min-w-0 flex-1 break-words text-ink">
                          {item.kind !== "commit" && item.author && (
                            <b className="mr-1 font-medium">{item.author}</b>
                          )}
                          {item.title}
                        </span>
                        {item.date && (
                          <time
                            className="shrink-0 text-ink-mute"
                            dateTime={item.date}
                            data-hint={formatGithubActivityTime(item.date)}
                          >
                            {formatLastOpened(item.date)}
                          </time>
                        )}
                        {item.revision && (
                          <span className="shrink-0 font-mono text-ink-mute">
                            {item.revision}
                          </span>
                        )}
                      </div>
                      {item.detail?.trim() && (
                        <div className="mt-2 border-t border-line pt-2">
                          <MarkdownView
                            text={item.detail}
                            canRenderMedia={false}
                            onOpenExternal={openExternal}
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
              {hasMore && (
                <p className="text-ui-sm text-ink-mute">
                  仅显示前 100 条来源活动，可在 GitHub 查看全部。
                </p>
              )}
            </>
          ) : (
            <p className="text-ui-sm text-ink-mute">暂无评论或审查活动。</p>
          );
        }}
      </GithubReviewResource>
    </section>
  );
}
