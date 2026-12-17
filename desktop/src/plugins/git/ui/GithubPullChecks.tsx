import { useCallback } from "react";
import { Badge } from "../../../shared/ui/controls.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import {
  listGithubPullChecks,
  type GithubCheckRun,
  type GithubRepository,
  type GithubRead,
} from "../review/githubPullRequests.ts";
import { GithubReviewResource } from "./GithubReviewResource.tsx";

function checkState(run: GithubCheckRun) {
  if (run.status !== "completed")
    return {
      label: run.status === "in_progress" ? "运行中" : "等待中",
      tone: "info",
    } as const;
  switch (run.conclusion) {
    case "success":
      return { label: "通过", tone: "ok" } as const;
    case "failure":
    case "timed_out":
      return {
        label: run.conclusion === "timed_out" ? "超时" : "失败",
        tone: "danger",
      } as const;
    case "cancelled":
      return { label: "已取消", tone: "neutral" } as const;
    case "skipped":
      return { label: "已跳过", tone: "neutral" } as const;
    case "action_required":
      return { label: "需要处理", tone: "warn" } as const;
    default:
      return { label: "已完成", tone: "neutral" } as const;
  }
}

export function GithubPullChecks({
  repository,
  revision,
  read,
}: {
  repository: GithubRepository;
  revision: string;
  read?: GithubRead;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      listGithubPullChecks(repository, revision, signal, read),
    [repository, revision, read],
  );
  return (
    <section className="min-w-0 rounded-control border border-line bg-surface">
      <div className="border-b border-line px-4 py-3">
        <PageHeader
          size="section"
          title="提交检查"
          description={revision.slice(0, 7)}
        />
      </div>
      <GithubReviewResource load={load} loadingLabel="正在读取检查结果…">
        {({ items, hasMore }) =>
          items.length ? (
            <>
              <ul
                aria-label="提交检查结果"
                className="max-h-72 divide-y divide-line overflow-auto"
              >
                {items.map((run) => {
                  const state = checkState(run);
                  return (
                    <li
                      key={run.id}
                      className="flex min-w-0 items-center gap-3 px-4 py-2 text-ui-sm"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block break-words font-medium text-ink">
                          {run.name}
                        </span>
                        {run.app?.name && (
                          <span className="text-ink-mute">{run.app.name}</span>
                        )}
                      </span>
                      <Badge tone={state.tone}>{state.label}</Badge>
                    </li>
                  );
                })}
              </ul>
              {hasMore && (
                <p className="px-4 py-2 text-ui-sm text-ink-mute">
                  仅显示前 100 项检查，可在 GitHub 查看全部。
                </p>
              )}
            </>
          ) : (
            <p className="px-4 py-3 text-ui-sm text-ink-mute">
              这个提交暂无检查记录。
            </p>
          )
        }
      </GithubReviewResource>
    </section>
  );
}
