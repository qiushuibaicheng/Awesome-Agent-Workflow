import type {
  GithubPullRequest,
  GithubTimelineEvent,
} from "./githubPullRequests.ts";

export interface GithubActivityItem {
  readonly id: string;
  readonly kind:
    | "commit"
    | "opened"
    | "merged"
    | "closed"
    | "reopened"
    | "comment"
    | "review";
  readonly title: string;
  readonly author?: string;
  readonly date?: string;
  readonly detail?: string | null;
  readonly revision?: string;
}

const stateTitles: Readonly<Record<string, string>> = {
  approved: "批准了此 PR",
  changes_requested: "请求修改",
  commented: "提交了审查意见",
  dismissed: "撤销了审查意见",
};

export function githubActivity(
  pr: GithubPullRequest,
  events: readonly GithubTimelineEvent[],
): GithubActivityItem[] {
  const items: GithubActivityItem[] = [
    {
      id: "opened",
      kind: "opened",
      title: "打开了此 PR",
      author: pr.user?.login,
      date: pr.created_at,
    },
  ];
  const mergedAt = pr.merged_at;
  let hasMerged = false;
  for (const [index, event] of events.entries()) {
    const id =
      event.node_id ?? event.sha ?? event.event + "-" + (event.id ?? index);
    const date = event.created_at ?? event.submitted_at;
    const author = event.actor?.login ?? event.user?.login;
    switch (event.event) {
      case "committed":
        items.push({
          id,
          kind: "commit",
          title: event.message?.split("\n", 1)[0] || "提交了更改",
          author: event.author?.name,
          date: event.author?.date ?? event.committer?.date ?? date,
          revision: event.sha?.slice(0, 7),
        });
        break;
      case "merged":
        hasMerged = true;
        items.push({ id, kind: "merged", title: "合并了此 PR", author, date });
        break;
      case "closed":
        if (!mergedAt || date !== (pr.closed_at ?? mergedAt))
          items.push({
            id,
            kind: "closed",
            title: "关闭了此 PR",
            author,
            date,
          });
        break;
      case "reopened":
        items.push({
          id,
          kind: "reopened",
          title: "重新打开了此 PR",
          author,
          date,
        });
        break;
      case "commented":
        items.push({
          id,
          kind: "comment",
          title: "留下了评论",
          author,
          date,
          detail: event.body,
        });
        break;
      case "reviewed":
        items.push({
          id,
          kind: "review",
          author,
          date,
          detail: event.body,
          title: stateTitles[event.state?.toLowerCase() ?? ""] ?? "提交了审查",
        });
        break;
    }
  }
  if (mergedAt && !hasMerged)
    items.push({
      id: "merged",
      kind: "merged",
      title: "合并了此 PR",
      author: pr.merged_by?.login,
      date: mergedAt,
    });
  return items.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
}

export function formatGithubActivityTime(date: string): string {
  const value = new Date(date);
  if (!Number.isFinite(value.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(value);
}
