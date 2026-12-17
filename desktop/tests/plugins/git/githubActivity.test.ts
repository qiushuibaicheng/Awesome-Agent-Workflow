import { expect, it } from "vitest";
import { githubActivity } from "../../../src/plugins/git/review/githubActivity.ts";
import type { GithubPullRequest } from "../../../src/plugins/git/review/githubPullRequests.ts";

const basePull: GithubPullRequest = {
  number: 1,
  title: "测试 PR",
  body: null,
  state: "open",
  user: { login: "owner" },
  base: { ref: "main" },
  head: { ref: "test", sha: "60327c4" },
  created_at: "2026-12-12T03:02:00Z",
};

it("按来源时间展示草稿 PR 的提交和打开记录", () => {
  const items = githubActivity({ ...basePull, draft: true }, [
    {
      event: "committed",
      sha: "60327c44263098e81049bb661a0ba8f9b501de3e",
      message: "test: 添加界面验收样例\n\n请勿合并",
      author: { name: "owner", date: "2026-12-12T03:01:00Z" },
    },
  ]);
  expect(
    items.map(({ kind, title, revision }) => [kind, title, revision]),
  ).toEqual([
    ["commit", "test: 添加界面验收样例", "60327c4"],
    ["opened", "打开了此 PR", undefined],
  ]);
});

it("避免把合并引起的关闭重复显示，并保留审查意见", () => {
  const merged = "2026-12-12T04:00:00Z";
  const items = githubActivity(
    {
      ...basePull,
      state: "closed",
      merged: true,
      merged_at: merged,
      closed_at: merged,
    },
    [
      {
        event: "reviewed",
        user: { login: "reviewer" },
        state: "changes_requested",
        body: "补一个回归测试",
        submitted_at: "2026-12-12T03:42:00Z",
      },
      { event: "merged", actor: { login: "owner" }, created_at: merged },
      { event: "closed", actor: { login: "owner" }, created_at: merged },
    ],
  );
  expect(items.map(({ kind }) => kind)).toEqual(["opened", "review", "merged"]);
  expect(items[1]).toMatchObject({
    detail: "补一个回归测试",
    title: "请求修改",
    author: "reviewer",
  });
});
