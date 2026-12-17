import { expect, it, vi } from "vitest";
import {
  createGithubCli,
  type GithubCli,
} from "../../../src/plugins/git/review/githubCli.ts";
import type {
  GithubPullRequest,
  GithubReviewComment,
} from "../../../src/plugins/git/review/githubPullRequests.ts";
import {
  createGithubDraftStorage,
  type GithubDraft,
  type GithubDraftScope,
} from "../../../src/plugins/git/review/githubReviewDrafts.ts";
import { createGithubReviewWorkspace } from "../../../src/plugins/git/review/githubReviewWorkspace.ts";

const scope: GithubDraftScope = {
  viewer: "reviewer",
  repository: { owner: "example", name: "desktop" },
  number: 9,
  revision: "abc",
};
const draft: GithubDraft = {
  id: "88888888-8888-4888-8888-888888888888",
  title: "",
  body: "人工审查稿",
  state: "pending",
  path: "src/review.ts",
  line: 10,
  side: "LEFT",
};
const pull: GithubPullRequest = {
  number: 9,
  title: "修复",
  body: null,
  state: "open",
  user: { login: "author" },
  head: { sha: "abc", ref: "feature" },
  base: { ref: "main" },
};

function setup({ revision = "abc", viewer = "reviewer" } = {}) {
  const storage = new Map<string, string>();
  const backend = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
  };
  createGithubDraftStorage(backend).save(scope, [draft]);
  const remote: GithubReviewComment[] = [];
  const read: GithubCli["read"] = (path) =>
    Promise.resolve(
      Response.json(
        path.includes("/comments")
          ? remote
          : { ...pull, head: { ...pull.head, sha: revision } },
      ),
    );
  const publish: GithubCli["publish"] = (_, __, ___, anchor, body) => {
    remote.push({
      ...anchor,
      id: 23,
      line: anchor.line,
      original_line: anchor.line,
      body,
      user: { login: viewer },
    });
    return Promise.reject(new Error("GitHub 已接收，但 CLI 超时"));
  };
  const cli = {
    read: vi.fn(read),
    publish: vi.fn(publish),
    viewer: () => Promise.resolve(viewer),
    reviewTeams: () => Promise.resolve(new Set<number>()),
  };
  const review = createGithubReviewWorkspace(backend, cli, () =>
    Promise.resolve("[]"),
  );
  return { cli, review };
}

it("超时后核对 GitHub 已收到的评论，不重复发布", async () => {
  const { cli, review } = setup();
  review.edit(scope, draft.id, { title: "更新标题", body: "更新正文" });
  await expect(review.publish(scope, draft.id)).rejects.toThrow("CLI 超时");
  expect(review.readDrafts(scope)[0]).toMatchObject({
    body: "更新正文",
    state: "pending",
  });
  await expect(review.publish(scope, draft.id)).resolves.toMatchObject({
    id: 23,
  });
  expect(cli.publish).toHaveBeenCalledOnce();
  expect(review.readDrafts(scope)[0]).toMatchObject({ state: "published" });
});

it.each([{ revision: "new-commit" }, { viewer: "someone-else" }])(
  "版本或发布账号不匹配时保留草稿：%j",
  async (input) => {
    const { cli, review } = setup(input);
    await expect(review.publish(scope, draft.id)).rejects.toThrow(
      /PR 已更新|GitHub CLI 登录已变更/,
    );
    expect(cli.publish).not.toHaveBeenCalled();
    expect(review.readDrafts(scope)[0]).toMatchObject({ state: "pending" });
  },
);

it("CLI 请求保留分页信息，发布使用独立参数传递编辑正文", async () => {
  const run = vi.fn((_: string, args: readonly string[]) =>
    Promise.resolve({
      code: 0,
      stderr: "",
      stdout: args.includes("POST")
        ? JSON.stringify({
            id: 31,
            line: 10,
            path: draft.path,
            body: draft.body,
          })
        : 'HTTP/2.0 200 OK\r\nLink: <https://api.github.com/next>; rel="next"\r\n\r\n[]\r\n',
    }),
  );
  const cli = createGithubCli(run);
  const response = await cli.read(
    "/repos/example/desktop/pulls",
    new AbortController().signal,
  );
  expect(response.headers.get("link")).toContain('rel="next"');
  await expect(response.json()).resolves.toEqual([]);
  await expect(
    cli.publish(
      scope.repository,
      scope.number,
      scope.revision,
      draft,
      "@编辑的正文",
    ),
  ).resolves.toMatchObject({ id: 31 });
  expect(run).toHaveBeenLastCalledWith("gh", [
    "api",
    "--hostname",
    "github.com",
    "--method",
    "POST",
    "/repos/example/desktop/pulls/9/comments",
    "--raw-field",
    "body=@编辑的正文",
    "--raw-field",
    "commit_id=abc",
    "--raw-field",
    "path=src/review.ts",
    "--field",
    "line=10",
    "--raw-field",
    "side=LEFT",
  ]);
});
