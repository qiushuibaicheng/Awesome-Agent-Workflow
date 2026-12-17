import type { HostStorage } from "../../host/types.ts";
import {
  listGithubProjectPulls,
  type GithubRead,
  type GithubPullFile,
  type GithubPullRequest,
  type GithubRepository,
  type GithubReviewComment,
} from "./githubPullRequests.ts";
import { parsePatch } from "../diff/patch.ts";

export interface GithubReviewAnchor {
  readonly path: string;
  readonly line: number;
  readonly side: "LEFT" | "RIGHT";
}

export interface GithubReviewText {
  readonly title: string;
  readonly body: string;
}

export interface GithubDraft extends GithubReviewAnchor, GithubReviewText {
  readonly id: string;
  readonly state: "pending" | "skipped" | "published";
}

export interface GithubDraftScope {
  readonly viewer: string;
  readonly repository: GithubRepository;
  readonly number: number;
  readonly revision: string;
}

export const emptyDrafts: readonly GithubDraft[] = Object.freeze([]);
export const reviewBodyLimit = 8_000;
export const reviewTitleLimit = 160;

export function githubRepoKey(repository: GithubRepository) {
  return repository.owner.toLowerCase() + "/" + repository.name.toLowerCase();
}

export function githubDraftKey(scope: GithubDraftScope) {
  return [
    scope.viewer.toLowerCase(),
    githubRepoKey(scope.repository),
    scope.number,
    scope.revision,
  ].join("/");
}

export function isPendingReview(
  pr: GithubPullRequest,
  viewer: string | null,
  teams?: ReadonlySet<number> | null,
) {
  if (
    !viewer ||
    pr.state !== "open" ||
    pr.draft ||
    pr.user?.login.toLowerCase() === viewer.toLowerCase()
  )
    return false;
  return (
    !!pr.requested_reviewers?.some(
      (user) => user.login.toLowerCase() === viewer.toLowerCase(),
    ) ||
    !!pr.requested_teams?.some(
      (team) => team.id !== undefined && teams?.has(team.id),
    )
  );
}

export async function listOpenGithubPulls(
  repository: GithubRepository,
  signal: AbortSignal,
  read: GithubRead,
) {
  const open = new Map<number, GithubPullRequest>();
  for (let page = 1; ; page++) {
    const result = await listGithubProjectPulls(
      repository,
      signal,
      read,
      page,
      "open",
    );
    for (const pr of result.items)
      if (pr.state === "open") open.set(pr.number, pr);
    if (!result.hasMore) return [...open.values()];
  }
}

export async function listGithubPendingPulls(
  repository: GithubRepository,
  viewer: string,
  signal: AbortSignal,
  read: GithubRead,
  teams?: ReadonlySet<number> | null,
) {
  const pulls = await listOpenGithubPulls(repository, signal, read);
  return pulls.filter((pr) => isPendingReview(pr, viewer, teams));
}

export function reviewMarker(id: string) {
  return "<!-- aaw-review:" + id + " -->";
}

export function githubCommentBody(draft: GithubDraft) {
  const heading = draft.title ? draft.title + "\n\n" : "";
  return heading + draft.body.trim() + "\n\n" + reviewMarker(draft.id);
}

export function displayReviewBody(comment: GithubReviewComment) {
  return comment.body.replace(/\n\n<!-- aaw-review:[a-f\d-]+ -->\s*$/i, "");
}

function isReviewText(value: unknown): value is GithubReviewText {
  return (
    typeof value === "object" &&
    value !== null &&
    "title" in value &&
    typeof value.title === "string" &&
    "body" in value &&
    typeof value.body === "string"
  );
}

function isReviewAnchor(value: object): value is GithubReviewAnchor {
  return (
    "path" in value &&
    typeof value.path === "string" &&
    !!value.path &&
    "line" in value &&
    typeof value.line === "number" &&
    Number.isSafeInteger(value.line) &&
    value.line > 0 &&
    "side" in value &&
    (value.side === "LEFT" || value.side === "RIGHT")
  );
}

function isDraft(value: unknown): value is GithubDraft {
  return (
    isReviewText(value) &&
    isReviewAnchor(value) &&
    "id" in value &&
    typeof value.id === "string" &&
    /^[a-f\d-]{36}$/i.test(value.id) &&
    "state" in value &&
    (value.state === "pending" ||
      value.state === "skipped" ||
      value.state === "published")
  );
}

export function createGithubDraftStorage(
  storage: Pick<HostStorage, "getItem" | "setItem">,
) {
  const key = (scope: GithubDraftScope) =>
    "aaw-desktop/github-review-drafts/v1/" + githubDraftKey(scope);
  return {
    read(scope: GithubDraftScope): readonly GithubDraft[] {
      try {
        const parsed: unknown = JSON.parse(
          storage.getItem(key(scope)) ?? "null",
        );
        return Array.isArray(parsed) ? parsed.filter(isDraft) : emptyDrafts;
      } catch {
        return emptyDrafts;
      }
    },
    save(scope: GithubDraftScope, drafts: readonly GithubDraft[]) {
      storage.setItem(key(scope), JSON.stringify(drafts));
    },
  };
}

export function readAgentDrafts(
  output: string,
  files: readonly GithubPullFile[],
) {
  let notes: unknown;
  const text = output
    .trim()
    .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
  try {
    notes = JSON.parse(text);
  } catch {
    throw new Error("Agent 未返回有效的审查结果，请重试。");
  }
  if (!Array.isArray(notes))
    throw new Error("Agent 未返回审查建议列表，请重试。");

  const lines = new Map(
    files.map(({ filename, patch }) => [
      filename,
      patch ? parsePatch(patch) : [],
    ]),
  );
  const drafts: GithubDraft[] = [];
  for (const note of notes as unknown[]) {
    if (!isReviewText(note) || !isReviewAnchor(note)) continue;
    const title = note.title.trim().slice(0, reviewTitleLimit);
    const body = note.body.trim();
    if (
      !body ||
      body.length > reviewBodyLimit ||
      !lines
        .get(note.path)
        ?.some(
          (row) => (note.side === "LEFT" ? row.old : row.next) === note.line,
        )
    )
      continue;
    drafts.push({
      path: note.path,
      line: note.line,
      side: note.side,
      title,
      body,
      id: crypto.randomUUID(),
      state: "pending",
    });
  }
  if (notes.length && drafts.length === 0)
    throw new Error("Agent 建议没有可定位的差异行，请重试。");
  return drafts;
}

export function mergeGithubDrafts(
  existing: readonly GithubDraft[],
  generated: readonly GithubDraft[],
) {
  const byLine = ({ path, line, side }: GithubReviewAnchor) =>
    JSON.stringify([path, line, side]);
  const known = new Set(existing.map(byLine));
  return [
    ...existing,
    ...generated.filter((draft) => {
      const key = byLine(draft);
      if (known.has(key)) return false;
      known.add(key);
      return true;
    }),
  ];
}
