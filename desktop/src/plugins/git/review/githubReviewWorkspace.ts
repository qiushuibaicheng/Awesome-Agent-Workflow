import { createStore } from "zustand";
import type { HostStorage } from "../../host/types.ts";
import {
  githubPullUrl,
  listGithubPullFiles,
  listGithubReviewComments,
  readGithubPull,
  type GithubRepository,
} from "./githubPullRequests.ts";
import { createReviewGroupPreferences } from "./reviewGroups.ts";
import type { GithubCli } from "./githubCli.ts";
import type { GithubReviewAgent } from "./githubReviewAgent.ts";
import {
  createGithubDraftStorage,
  emptyDrafts,
  githubCommentBody,
  githubDraftKey,
  githubRepoKey,
  isPendingReview,
  listGithubPendingPulls,
  mergeGithubDrafts,
  readAgentDrafts,
  reviewBodyLimit,
  reviewMarker,
  reviewTitleLimit,
  type GithubDraft,
  type GithubDraftScope,
  type GithubReviewText,
} from "./githubReviewDrafts.ts";

interface ReviewSnapshot {
  readonly viewer: string | null;
  readonly teams: ReadonlySet<number> | null;
  readonly isConnecting: boolean;
  readonly batch: {
    readonly repository: string;
    readonly label: string;
  } | null;
  readonly scopes: Readonly<Record<string, readonly GithubDraft[]>>;
  readonly publishing: Readonly<Record<string, true | undefined>>;
}

export function createGithubReviewWorkspace(
  storage: HostStorage,
  cli: GithubCli,
  agent: GithubReviewAgent,
) {
  const drafts = createGithubDraftStorage(storage);
  const state = createStore<ReviewSnapshot>(() => ({
    viewer: null,
    teams: null,
    isConnecting: false,
    batch: null,
    scopes: {},
    publishing: {},
  }));
  const lifetime = new AbortController();
  const assertOpen = () => lifetime.signal.throwIfAborted();
  const get = (scope: GithubDraftScope) =>
    state.getState().scopes[githubDraftKey(scope)] ?? drafts.read(scope);
  const save = (scope: GithubDraftScope, next: readonly GithubDraft[]) => {
    drafts.save(scope, next);
    state.setState((current) => ({
      scopes: { ...current.scopes, [githubDraftKey(scope)]: next },
    }));
  };
  const update = (
    scope: GithubDraftScope,
    id: string,
    transform: (draft: GithubDraft) => GithubDraft,
  ) =>
    save(
      scope,
      get(scope).map((draft) => (draft.id === id ? transform(draft) : draft)),
    );
  let connection: Promise<void> | undefined;

  async function verifyViewer(expected: string | null) {
    const login = await cli.viewer();
    assertOpen();
    state.setState((current) => ({
      viewer: login,
      teams: current.viewer === login ? current.teams : null,
    }));
    if (!login || (expected && login.toLowerCase() !== expected.toLowerCase()))
      throw new Error("GitHub CLI 登录已变更，请确认当前账号后重试。");
    return login;
  }

  return {
    state,
    groupPreferences: createReviewGroupPreferences(storage),
    read: cli.read,
    readDrafts: get,
    connect() {
      if (connection) return connection;
      state.setState({ isConnecting: true });
      connection = cli
        .viewer()
        .then(async (viewer) => {
          const teams = viewer
            ? await cli.reviewTeams(lifetime.signal).catch(() => null)
            : null;
          if (!lifetime.signal.aborted) state.setState({ viewer, teams });
        })
        .finally(() => {
          connection = undefined;
          state.setState({ isConnecting: false });
        });
      return connection;
    },
    load(scope: GithubDraftScope) {
      const key = githubDraftKey(scope);
      if (state.getState().scopes[key] === undefined)
        state.setState((current) => ({
          scopes: { ...current.scopes, [key]: drafts.read(scope) },
        }));
    },
    edit(scope: GithubDraftScope, id: string, input: GithubReviewText) {
      assertOpen();
      if (state.getState().publishing[id]) return;
      const title = input.title.trim();
      const body = input.body.trim();
      if (
        !body ||
        title.length > reviewTitleLimit ||
        body.length > reviewBodyLimit
      )
        throw new Error("请输入有效的批注标题和正文。");
      update(scope, id, (draft) =>
        draft.state === "pending" ? { ...draft, title, body } : draft,
      );
    },
    skip(scope: GithubDraftScope, id: string, isSkipped: boolean) {
      assertOpen();
      if (state.getState().publishing[id]) return;
      update(scope, id, (draft) =>
        draft.state === "published"
          ? draft
          : {
              ...draft,
              state: isSkipped ? "skipped" : "pending",
            },
      );
    },
    async publish(scope: GithubDraftScope, id: string) {
      assertOpen();
      const draft = get(scope).find(
        (note) => note.id === id && note.state === "pending",
      );
      if (!draft || state.getState().publishing[id]) return;
      state.setState((current) => ({
        publishing: { ...current.publishing, [id]: true },
      }));
      try {
        await verifyViewer(scope.viewer);
        const { repository, number, revision } = scope;
        const signal = lifetime.signal;
        // 先核对远端是否已经收到过该草稿，避免超时后重试时重复发布。
        for (let page = 1; ; page++) {
          const comments = await listGithubReviewComments(
            repository,
            number,
            signal,
            cli.read,
            page,
          );
          const existing = comments.items.find(
            (comment) =>
              comment.user?.login.toLowerCase() ===
                scope.viewer.toLowerCase() &&
              comment.body.endsWith(reviewMarker(id)) &&
              comment.path === draft.path,
          );
          if (existing) {
            update(scope, id, (note) => ({ ...note, state: "published" }));
            return existing;
          }
          if (!comments.hasMore) break;
        }
        const pr = await readGithubPull(repository, number, signal, cli.read);
        if (pr.head.sha !== revision || pr.state !== "open")
          throw new Error("PR 已更新或关闭。请打开最新版本后再审查。");
        await verifyViewer(scope.viewer);
        const result = await cli.publish(
          repository,
          number,
          revision,
          draft,
          githubCommentBody(draft),
        );
        update(scope, id, (note) => ({ ...note, state: "published" }));
        return result;
      } finally {
        state.setState((current) => {
          const publishing = { ...current.publishing };
          delete publishing[id];
          return { publishing };
        });
      }
    },
    async run(repository: GithubRepository, cwd: string, toolPaths: object) {
      assertOpen();
      if (state.getState().batch) throw new Error("已有一批 PR 正在审查。");
      const repo = githubRepoKey(repository);
      state.setState({
        batch: { repository: repo, label: "正在读取待审查 PR…" },
      });
      const signal = lifetime.signal;
      let completed = 0;
      let generated = 0;
      const failures: string[] = [];
      try {
        const viewer = await verifyViewer(state.getState().viewer);
        const teams = await cli.reviewTeams(signal).catch(() => null);
        assertOpen();
        state.setState({ teams });
        const pending = await listGithubPendingPulls(
          repository,
          viewer,
          signal,
          cli.read,
          teams,
        );
        for (const [index, { number }] of pending.entries()) {
          state.setState({
            batch: {
              repository: repo,
              label:
                "正在审查 " +
                (index + 1) +
                "/" +
                pending.length +
                " · #" +
                number,
            },
          });
          try {
            const pr = await readGithubPull(
              repository,
              number,
              signal,
              cli.read,
            );
            if (!isPendingReview(pr, viewer, teams)) continue;
            const files = await listGithubPullFiles(
              repository,
              number,
              signal,
              cli.read,
            );
            const after = await readGithubPull(
              repository,
              number,
              signal,
              cli.read,
            );
            if (after.head.sha !== pr.head.sha)
              throw new Error("PR 在读取差异时更新，请重试。");
            if (!isPendingReview(after, viewer, teams)) continue;
            const patches = files.items.filter((file) => file.patch);
            if (!patches.length)
              throw new Error("GitHub 未提供可审查的文本差异。");
            if (
              files.hasMore ||
              patches.reduce(
                (total, file) => total + (file.patch?.length ?? 0),
                0,
              ) > 90_000
            )
              throw new Error("差异过大，超出一键审查范围。");
            const output = await agent(
              cwd,
              toolPaths,
              githubPullUrl(repository, number),
              pr,
              patches,
              signal,
            );
            const latest = await readGithubPull(
              repository,
              number,
              signal,
              cli.read,
            );
            if (latest.head.sha !== pr.head.sha)
              throw new Error("PR 在审查期间更新，请重试。");
            if (!isPendingReview(latest, viewer, teams)) continue;
            const scope = { repository, number, viewer, revision: pr.head.sha };
            const existing = get(scope);
            const next = mergeGithubDrafts(
              existing,
              readAgentDrafts(output, patches),
            );
            assertOpen();
            save(scope, next.length ? next : emptyDrafts);
            generated += next.length - existing.length;
            completed++;
          } catch (error) {
            signal.throwIfAborted();
            failures.push(
              "#" +
                number +
                " " +
                (error instanceof Error ? error.message : "审查失败"),
            );
          }
        }
        return { completed, generated, failures };
      } finally {
        state.setState({ batch: null });
      }
    },
    dispose() {
      lifetime.abort();
    },
  };
}

export type GithubReviewWorkspace = ReturnType<
  typeof createGithubReviewWorkspace
>;
