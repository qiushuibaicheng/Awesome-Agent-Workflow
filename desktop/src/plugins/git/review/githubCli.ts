import type { HostCommands } from "../../host/types.ts";
import {
  githubPullPath,
  type GithubRead,
  type GithubRepository,
  type GithubReviewComment,
} from "./githubPullRequests.ts";

export function createGithubCli(run: HostCommands["runCommand"]) {
  const command = (args: readonly string[]) =>
    run("gh", ["api", "--hostname", "github.com", ...args]);

  const read: GithubRead = async (path, signal) => {
    signal.throwIfAborted();
    const result = await command(["--include", "--method", "GET", path]);
    signal.throwIfAborted();
    const head = /^HTTP\/\S+ (\d+)[^\r\n]*\r?\n([\s\S]*?)\r?\n\r?\n/.exec(
      result.stdout,
    );
    if (!head)
      throw new Error("无法通过 GitHub CLI 读取数据。请检查登录和仓库权限。");
    const status = Number(head[1]);
    const headers = new Headers();
    for (const line of (head[2] ?? "").split(/\r?\n/)) {
      const index = line.indexOf(":");
      if (index > 0 && line.slice(0, index).toLowerCase() === "link")
        headers.append("link", line.slice(index + 1).trim());
    }
    return new Response(
      status === 204 ? null : result.stdout.slice(head[0].length),
      { status, headers },
    );
  };

  return {
    read,
    async viewer(): Promise<string | null> {
      const result = await command(["/user", "--jq", ".login"]);
      const login = result.stdout.trim();
      return result.code === 0 && /^[\w-]+$/.test(login) ? login : null;
    },
    async reviewTeams(
      signal: AbortSignal,
    ): Promise<ReadonlySet<number> | null> {
      const teams = new Set<number>();
      for (let page = 1; ; page++) {
        const response = await read(
          "/user/teams?per_page=100&page=" + page,
          signal,
        );
        if (!response.ok) return null;
        const body: unknown = await response.json();
        if (!Array.isArray(body)) return null;
        for (const team of body as unknown[]) {
          if (
            typeof team === "object" &&
            team !== null &&
            "id" in team &&
            typeof team.id === "number"
          )
            teams.add(team.id);
        }
        if (!response.headers.get("link")?.includes('rel="next"')) return teams;
      }
    },
    async publish(
      repository: GithubRepository,
      number: number,
      revision: string,
      anchor: {
        readonly path: string;
        readonly line: number;
        readonly side: "LEFT" | "RIGHT";
      },
      body: string,
    ): Promise<GithubReviewComment> {
      const result = await command([
        "--method",
        "POST",
        githubPullPath(repository, number) + "/comments",
        "--raw-field",
        "body=" + body,
        "--raw-field",
        "commit_id=" + revision,
        "--raw-field",
        "path=" + anchor.path,
        "--field",
        "line=" + anchor.line,
        "--raw-field",
        "side=" + anchor.side,
      ]);
      if (result.code !== 0)
        throw new Error(
          "GitHub 未确认发布。请检查登录、仓库权限或差异位置后重试。",
        );
      const data: unknown = JSON.parse(result.stdout);
      if (!isReviewComment(data))
        throw new Error(
          "GitHub 未返回完整批注。再次发布时会先检查是否已同步。",
        );
      return data;
    },
  };
}

function isReviewComment(value: unknown): value is GithubReviewComment {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "number" &&
    "path" in value &&
    typeof value.path === "string" &&
    "body" in value &&
    typeof value.body === "string" &&
    "line" in value &&
    (typeof value.line === "number" || value.line === null)
  );
}

export type GithubCli = ReturnType<typeof createGithubCli>;
