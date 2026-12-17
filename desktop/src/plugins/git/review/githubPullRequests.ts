const githubApi = "https://api.github.com";

export interface GithubRepository {
  readonly owner: string;
  readonly name: string;
}

export interface GithubReviewTarget {
  readonly repository: GithubRepository;
  readonly number?: number;
}

export interface GithubPullRequest {
  readonly number: number;
  readonly title: string;
  readonly body: string | null;
  readonly state: "open" | "closed";
  readonly draft?: boolean;
  readonly merged?: boolean;
  readonly user: { readonly login: string } | null;
  readonly base: { readonly ref: string };
  readonly head: { readonly ref: string; readonly sha: string };
  readonly additions?: number;
  readonly deletions?: number;
  readonly changed_files?: number;
  readonly created_at?: string;
  readonly merged_at?: string | null;
  readonly closed_at?: string | null;
  readonly merged_by?: { readonly login: string } | null;
  readonly labels?: readonly { readonly id: number; readonly name: string }[];
  readonly requested_reviewers?: readonly { readonly login: string }[];
  readonly requested_teams?: readonly {
    readonly id?: number;
    readonly slug: string;
    readonly name: string;
  }[];
}

export interface GithubPullFile {
  readonly filename: string;
  readonly previous_filename?: string;
  readonly additions: number;
  readonly deletions: number;
  readonly patch?: string;
}

export interface GithubReviewComment {
  readonly id: number;
  readonly user: { readonly login: string } | null;
  readonly path: string;
  readonly line: number | null;
  readonly original_line: number | null;
  readonly side?: "LEFT" | "RIGHT";
  readonly body: string;
}

export interface GithubPage<T> {
  readonly items: readonly T[];
  readonly hasMore: boolean;
}

export function parseGithubReviewTarget(
  input: string,
): GithubReviewTarget | null {
  const value = input.trim();
  let path = value;
  if (value.includes("://")) {
    try {
      const url = new URL(value);
      if (url.origin !== "https://github.com" || url.username || url.password)
        return null;
      path = url.pathname.slice(1);
    } catch {
      return null;
    }
  }
  const match =
    /^([a-z\d-]+)\/([a-z\d_.-]+?)(?:\.git)?(?:\/pull\/([1-9]\d*)(?:\/(?:files|commits|checks))?)?\/?$/i.exec(
      path,
    );
  if (!match || match[2] === "." || match[2] === "..") return null;
  const number = match[3] ? Number(match[3]) : undefined;
  if (number !== undefined && !Number.isSafeInteger(number)) return null;
  return { repository: { owner: match[1]!, name: match[2]! }, number };
}

export function githubPullUrl(repository: GithubRepository, number: number) {
  return new URL(
    [repository.owner, repository.name, "pull", String(number)]
      .map(encodeURIComponent)
      .join("/"),
    "https://github.com/",
  ).href;
}

export function githubPullPath(
  { owner, name }: GithubRepository,
  number?: number,
) {
  const root =
    "/repos/" +
    encodeURIComponent(owner) +
    "/" +
    encodeURIComponent(name) +
    "/pulls";
  return number === undefined ? root : root + "/" + number;
}

export type GithubRead = (
  path: string,
  signal: AbortSignal,
) => Promise<Response>;

async function githubResponse(
  path: string,
  signal: AbortSignal,
  read?: GithubRead,
) {
  const response = await (read ?? readPublic)(path, signal);
  if (response.status === 404)
    throw new Error(
      read
        ? "找不到该仓库或 PR，请检查地址及访问权限。"
        : "找不到该仓库或 PR。请检查地址，当前支持公开仓库。",
    );
  if (response.status === 403 || response.status === 429)
    throw new Error("GitHub 拒绝访问或限制了请求，请检查授权或稍后重试。");
  if (!response.ok)
    throw new Error("GitHub 返回错误（" + response.status + "），请稍后重试。");
  return response;
}

async function readPublic(path: string, signal: AbortSignal) {
  let response: Response;
  try {
    response = await fetch(githubApi + path, {
      headers: { Accept: "application/vnd.github+json" },
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error("无法连接 GitHub，请检查网络后重试。", { cause: error });
  }
  return response;
}

async function githubPage<T>(
  path: string,
  signal: AbortSignal,
  read?: GithubRead,
): Promise<GithubPage<T>> {
  const response = await githubResponse(path, signal, read);
  const body: unknown = await response.json();
  if (!Array.isArray(body)) throw new Error("GitHub 返回的列表格式不正确。");
  const items = body as T[];
  return {
    items,
    hasMore: response.headers.get("link")?.includes('rel="next"') ?? false,
  };
}

export const listGithubProjectPulls = (
  repository: GithubRepository,
  signal: AbortSignal,
  read?: GithubRead,
  page = 1,
  state: "all" | "open" = "all",
) =>
  githubPage<GithubPullRequest>(
    githubPullPath(repository) +
      "?state=" +
      state +
      "&sort=updated&per_page=50&page=" +
      page,
    signal,
    read,
  );

export async function readGithubPull(
  repository: GithubRepository,
  number: number,
  signal: AbortSignal,
  read?: GithubRead,
): Promise<GithubPullRequest> {
  const response = await githubResponse(
    githubPullPath(repository, number),
    signal,
    read,
  );
  const body: unknown = await response.json();
  if (
    typeof body !== "object" ||
    body === null ||
    !("number" in body) ||
    body.number !== number
  )
    throw new Error("GitHub 返回的 PR 格式不正确。");
  return body as GithubPullRequest;
}

export const listGithubPullFiles = (
  repository: GithubRepository,
  number: number,
  signal: AbortSignal,
  read?: GithubRead,
) =>
  githubPage<GithubPullFile>(
    githubPullPath(repository, number) + "/files?per_page=100",
    signal,
    read,
  );

export const listGithubReviewComments = (
  repository: GithubRepository,
  number: number,
  signal: AbortSignal,
  read?: GithubRead,
  page = 1,
) =>
  githubPage<GithubReviewComment>(
    githubPullPath(repository, number) + "/comments?per_page=100&page=" + page,
    signal,
    read,
  );

export interface GithubCheckRun {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly app?: { readonly name: string } | null;
}

export async function listGithubPullChecks(
  { owner, name }: GithubRepository,
  revision: string,
  signal: AbortSignal,
  read?: GithubRead,
): Promise<GithubPage<GithubCheckRun>> {
  const response = await githubResponse(
    "/repos/" +
      encodeURIComponent(owner) +
      "/" +
      encodeURIComponent(name) +
      "/commits/" +
      encodeURIComponent(revision) +
      "/check-runs?per_page=100",
    signal,
    read,
  );
  const body: unknown = await response.json();
  if (
    typeof body !== "object" ||
    body === null ||
    !("check_runs" in body) ||
    !Array.isArray(body.check_runs)
  )
    throw new Error("GitHub 返回的检查结果格式不正确。");
  return {
    items: body.check_runs as GithubCheckRun[],
    hasMore: response.headers.get("link")?.includes('rel="next"') ?? false,
  };
}
export interface GithubTimelineEvent {
  readonly event: string;
  readonly id?: number;
  readonly node_id?: string;
  readonly sha?: string;
  readonly message?: string;
  readonly created_at?: string;
  readonly submitted_at?: string;
  readonly actor?: { readonly login?: string } | null;
  readonly user?: { readonly login?: string } | null;
  readonly author?: { readonly name?: string; readonly date?: string } | null;
  readonly committer?: { readonly date?: string } | null;
  readonly body?: string | null;
  readonly state?: string;
}

export const listGithubPullActivity = (
  { owner, name }: GithubRepository,
  number: number,
  signal: AbortSignal,
  read?: GithubRead,
) =>
  githubPage<GithubTimelineEvent>(
    "/repos/" +
      encodeURIComponent(owner) +
      "/" +
      encodeURIComponent(name) +
      "/issues/" +
      number +
      "/timeline?per_page=100",
    signal,
    read,
  );
