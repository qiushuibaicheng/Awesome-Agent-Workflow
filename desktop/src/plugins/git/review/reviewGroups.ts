import type { HostStorage } from "../../host/types.ts";
import { isPendingReview, listOpenGithubPulls } from "./githubReviewDrafts.ts";
import type { GithubRepository, GithubRead } from "./githubPullRequests.ts";

export const reviewGroupOrder = ["merge", "inspection", "created"] as const;
export type ReviewGroup = (typeof reviewGroupOrder)[number];

export const reviewGroupNames: Record<ReviewGroup, string> = {
  merge: "待合并",
  inspection: "待检视",
  created: "已创建",
};

export function moveReviewGroup(
  order: readonly ReviewGroup[],
  group: ReviewGroup,
  to: number,
): readonly ReviewGroup[] {
  const from = order.indexOf(group);
  if (from < 0 || from === to || to < 0 || to >= order.length) return order;
  const next = [...order];
  next.splice(from, 1);
  next.splice(to, 0, group);
  return next;
}

export function createReviewGroupPreferences(storage: HostStorage) {
  const key = (accountId: string) =>
    "aaw-desktop/layout/review-group-order/v1/" + encodeURIComponent(accountId);
  return {
    read(accountId: string): readonly ReviewGroup[] {
      try {
        const saved: unknown = JSON.parse(
          storage.getItem(key(accountId)) ?? "null",
        );
        if (
          Array.isArray(saved) &&
          saved.length === reviewGroupOrder.length &&
          reviewGroupOrder.every((group) => saved.includes(group))
        )
          return saved as ReviewGroup[];
      } catch {
        // 本地偏好损坏或不可用时，仍可查看所有分组。
      }
      return reviewGroupOrder;
    },
    save(accountId: string, order: readonly ReviewGroup[]) {
      storage.setItem(key(accountId), JSON.stringify(order));
    },
  };
}

export interface ReviewItem {
  readonly repository: GithubRepository;
  readonly number: number;
  readonly title: string;
  readonly author?: string;
  readonly revision?: string;
  readonly draft?: boolean;
}

export type ReviewInbox = Record<ReviewGroup, readonly ReviewItem[]>;

export type LoadReviewInbox = (
  accountId: string,
  signal: AbortSignal,
) => Promise<ReviewInbox>;

export const emptyInbox: ReviewInbox = {
  merge: [],
  inspection: [],
  created: [],
};

// GitHub 的个人和团队请求都属于检视。待合并需要明确的合并人任务。
export async function loadGithubInbox(
  repository: GithubRepository,
  viewer: string,
  teams: ReadonlySet<number> | null,
  read: GithubRead,
  signal: AbortSignal,
): Promise<ReviewInbox> {
  const created: ReviewItem[] = [];
  const inspection: ReviewItem[] = [];
  const pulls = await listOpenGithubPulls(repository, signal, read);
  for (const pr of pulls) {
    const item: ReviewItem = {
      repository,
      number: pr.number,
      title: pr.title,
      author: pr.user?.login,
      revision: pr.head?.sha,
      draft: pr.draft,
    };
    if (item.author?.toLowerCase() === viewer.toLowerCase()) created.push(item);
    else if (isPendingReview(pr, viewer, teams)) inspection.push(item);
  }
  return { merge: [], inspection, created };
}
