import { useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  GithubPullRequest,
  GithubReviewComment,
} from "../../src/plugins/git/review/githubPullRequests.ts";
import { createGithubReviewWorkspace } from "../../src/plugins/git/review/githubReviewWorkspace.ts";
import { createGithubViewedFiles } from "../../src/plugins/git/review/viewedFiles.ts";
import { GithubPullRequestList } from "../../src/plugins/git/ui/GithubPullRequestList.tsx";
import { GithubPullRequestReview } from "../../src/plugins/git/ui/GithubPullRequestReview.tsx";
import "../../src/shared/styles/index.css";

const repository = { owner: "example", name: "desktop" };
const patch =
  "@@ -40,2 +40,3 @@\n export function review() {\n+  runReview();\n }\n";
const draft = {
  path: "src/review.ts",
  line: 41,
  side: "RIGHT",
  title: "核对 PR 版本",
  body: "写入前检查提交版本。",
};
const other = { ...draft, title: "团队审查建议" };
const latest: GithubPullRequest = {
  number: 17,
  title: "修复 PR 切换时的审查状态",
  state: "open",
  draft: false,
  body: "切换 PR 时更新审查会话。",
  user: { login: "colleague" },
  head: { ref: "fix/review", sha: "aabbcc" },
  base: { ref: "main" },
  requested_reviewers: [{ login: "reviewer" }],
  changed_files: 1,
  additions: 1,
  deletions: 0,
};
const projectPulls: readonly GithubPullRequest[] = [
  latest,
  {
    ...latest,
    number: 16,
    title: "他人负责审查",
    requested_reviewers: [{ login: "another" }],
  },
  {
    ...latest,
    number: 15,
    title: "团队负责审查",
    requested_reviewers: [],
    requested_teams: [{ id: 5, name: "Desktop", slug: "desktop" }],
  },
  { ...latest, number: 14, title: "已关闭的 PR", state: "closed" },
  {
    ...latest,
    number: 13,
    title: "我创建的草稿",
    user: { login: "reviewer" },
    draft: true,
  },
];
const existing: GithubReviewComment = {
  id: 100,
  path: draft.path,
  line: 40,
  original_line: 40,
  side: "RIGHT",
  body: "这条批注来自 GitHub。",
  user: { login: "teammate" },
};

const storedRemoteKey = "example-review-fixture-remote";
const postsKey = "example-review-fixture-post-attempts";
const storedRemote: GithubReviewComment[] = JSON.parse(
  sessionStorage.getItem(storedRemoteKey) ?? "[]",
) as GithubReviewComment[];
const review = createGithubReviewWorkspace(
  localStorage,
  {
    viewer: () => Promise.resolve("reviewer"),
    reviewTeams: () => Promise.resolve(new Set([5])),
    read: (path, signal) => {
      signal.throwIfAborted();
      const url = new URL(path, "https://api.github.com");
      if (url.pathname.endsWith("/pulls")) {
        const open = url.searchParams.get("state") === "open";
        const page = url.searchParams.get("page");
        return Promise.resolve(
          Response.json(
            page === "2"
              ? [projectPulls[2]]
              : projectPulls.filter((pr) =>
                  open ? pr.state === "open" && pr.number !== 15 : true,
                ),
            open && page !== "2"
              ? {
                  headers: {
                    link: '<https://api.github.com/next>; rel="next"',
                  },
                }
              : undefined,
          ),
        );
      }
      if (url.pathname.endsWith("/files"))
        return Promise.resolve(
          Response.json([
            { filename: draft.path, additions: 1, deletions: 0, patch },
          ]),
        );
      if (url.pathname.endsWith("/comments"))
        return Promise.resolve(Response.json([existing, ...storedRemote]));
      if (url.pathname.endsWith("/check-runs"))
        return Promise.resolve(Response.json({ check_runs: [] }));
      if (url.pathname.endsWith("/timeline"))
        return Promise.resolve(Response.json([]));
      const pr = projectPulls.find(({ number }) =>
        url.pathname.endsWith("/" + number),
      );
      return Promise.resolve(
        Response.json(pr ?? null, { status: pr ? 200 : 404 }),
      );
    },
    async publish(_, __, ___, anchor, body) {
      const attempts = Number(sessionStorage.getItem(postsKey) ?? "0") + 1;
      sessionStorage.setItem(postsKey, String(attempts));
      if (attempts === 1)
        return Promise.reject(new Error("模拟 GitHub 未确认发布。"));
      const comment = {
        ...anchor,
        body,
        original_line: anchor.line,
        id: 101,
        user: { login: "reviewer" },
      };
      storedRemote.push(comment);
      sessionStorage.setItem(storedRemoteKey, JSON.stringify(storedRemote));
      return comment;
    },
  },
  (_, __, ___, pr) =>
    Promise.resolve(JSON.stringify(pr.number === 15 ? [other] : [draft])),
);

const viewedFiles = createGithubViewedFiles(localStorage);
const workbench = {
  openExternal: () => Promise.resolve(),
  showToast: () => {},
};
const params = new URLSearchParams(location.search);
const accountId = params.get("account") ?? "demo";
const inbox = params.has("inbox")
  ? (id: string) =>
      Promise.resolve({
        merge: [{ repository, number: 16, title: id + " 的合并任务" }],
        inspection: [{ repository, number: 17, title: "分配给我的检视任务" }],
        created: [{ repository, number: 16, title: id + " 的合并任务" }],
      })
  : undefined;
export function Fixture() {
  const [number, select] = useState(17);
  const [isWarm, setWarm] = useState(true);
  return (
    <div className="grid h-dvh grid-cols-[minmax(12rem,18rem)_minmax(0,1fr)] bg-base text-ink">
      <div className="flex min-h-0 min-w-0 flex-col border-r border-line bg-sidebar px-2 py-2">
        <button
          type="button"
          className="mb-2 rounded-control bg-raised"
          onClick={() => {
            setWarm(!isWarm);
            document.documentElement.classList.toggle("theme-warm", !isWarm);
          }}
        >
          切换主题
        </button>
        <GithubPullRequestList
          repository={repository}
          accountId={accountId}
          inbox={inbox}
          selected={{ repository, number }}
          onSelect={(item) => select(item.number)}
          review={review}
          cwd="/desktop"
        />
      </div>
      <GithubPullRequestReview
        key={number}
        repository={repository}
        number={number}
        viewedFiles={viewedFiles}
        workbench={workbench}
        review={review}
      />
    </div>
  );
}
await review.connect();
createRoot(document.getElementById("root")!).render(<Fixture />);
