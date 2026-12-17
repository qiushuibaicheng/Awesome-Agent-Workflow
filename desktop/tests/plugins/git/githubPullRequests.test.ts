import { afterEach, expect, it, vi } from "vitest";
import {
  githubPullUrl,
  listGithubPullFiles,
  listGithubPullChecks,
  parseGithubReviewTarget,
  readGithubPull,
} from "../../../src/plugins/git/review/githubPullRequests.ts";

import { createGithubViewedFiles } from "../../../src/plugins/git/review/viewedFiles.ts";

afterEach(() => vi.unstubAllGlobals());

it("从公开 GitHub 仓库地址或 PR 链接提取审查目标", () => {
  const repository = { owner: "pi-ixel", name: "Awesome-Agent-Workflow" };
  expect(
    parseGithubReviewTarget("pi-ixel/Awesome-Agent-Workflow")?.repository,
  ).toEqual(repository);
  expect(
    parseGithubReviewTarget(
      "https://github.com/pi-ixel/Awesome-Agent-Workflow.git/",
    )?.repository,
  ).toEqual(repository);
  expect(
    parseGithubReviewTarget(
      "https://github.com/pi-ixel/Awesome-Agent-Workflow/pull/692/files#diff",
    ),
  ).toEqual({ repository, number: 692 });
  expect(githubPullUrl(repository, 692)).toBe(
    "https://github.com/pi-ixel/Awesome-Agent-Workflow/pull/692",
  );

  for (const invalid of [
    "http://github.com/owner/repo",
    "https://github.com.example/owner/repo",
    "https://me@github.com/owner/repo",
    "owner/repo/pull/0",
    "owner/repo/pull/9007199254740993",
    "owner/..",
  ])
    expect(parseGithubReviewTarget(invalid)).toBeNull();
});

it("读取 GitHub 的文件补丁并识别还有下一页", async () => {
  const repository = { owner: "owner", name: "repo" };
  const files = [
    {
      filename: "src/app.ts",
      additions: 1,
      deletions: 1,
      patch: "@@ -1 +1 @@\n-old\n+new",
    },
  ];
  const fetch = vi.fn(() =>
    Promise.resolve(
      Response.json(files, {
        headers: {
          link: '<https://api.github.com/repos/owner/repo/pulls/42/files?page=2>; rel="next"',
        },
      }),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  const { signal } = new AbortController();
  await expect(listGithubPullFiles(repository, 42, signal)).resolves.toEqual({
    items: files,
    hasMore: true,
  });
  expect(fetch).toHaveBeenCalledWith(
    "https://api.github.com/repos/owner/repo/pulls/42/files?per_page=100",
    expect.objectContaining({ signal }),
  );
});

it("清楚提示无权读取或不存在的 PR", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(null, { status: 404 }))),
  );
  await expect(
    readGithubPull(
      { owner: "owner", name: "repo" },
      42,
      new AbortController().signal,
    ),
  ).rejects.toThrow("当前支持公开仓库");
});

it("按当前提交读取 GitHub 检查，不把分页包装误当作结果", async () => {
  const checks = [
    { id: 10, name: "Desktop CI", status: "completed", conclusion: "success" },
  ];
  const fetch = vi.fn(() =>
    Promise.resolve(Response.json({ total_count: 1, check_runs: checks })),
  );
  vi.stubGlobal("fetch", fetch);
  const { signal } = new AbortController();
  await expect(
    listGithubPullChecks({ owner: "owner", name: "repo" }, "aabbcc", signal),
  ).resolves.toEqual({ items: checks, hasMore: false });
  expect(fetch).toHaveBeenCalledWith(
    "https://api.github.com/repos/owner/repo/commits/aabbcc/check-runs?per_page=100",
    expect.objectContaining({ signal }),
  );
});

it("按仓库、PR 和提交版本恢复已阅文件", () => {
  const persisted = new Map<string, string>();
  const storage = {
    getItem: (key: string) => persisted.get(key) ?? null,
    setItem: (key: string, value: string) => {
      persisted.set(key, value);
    },
  };
  const repo = { owner: "Owner", name: "Repo" };
  createGithubViewedFiles(storage).save(repo, 42, "revision-1", [
    "src/first.ts",
  ]);
  const reopened = createGithubViewedFiles(storage);
  expect(
    reopened.read({ owner: "owner", name: "repo" }, 42, "revision-1"),
  ).toEqual(["src/first.ts"]);
  expect(reopened.read(repo, 42, "revision-2")).toEqual([]);
  expect(reopened.read(repo, 43, "revision-1")).toEqual([]);
  reopened.save(repo, 42, "revision-2", []);
  expect(reopened.read(repo, 42, "revision-1")).toEqual([]);
});
