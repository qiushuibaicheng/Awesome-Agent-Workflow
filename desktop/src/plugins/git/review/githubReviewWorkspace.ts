import { createStore } from "zustand";
import type { HostStorage } from "../../host/types.ts";
import type { CodehubCli } from "../codehub/cli.ts";
import {
  commentsOf,
  projectOf,
  readGithubPull,
  type GithubRepository,
  type GithubRead,
} from "./codehubReview.ts";
import { createReviewGroupPreferences } from "./reviewGroups.ts";
import {
  createGithubDraftStorage,
  githubCommentBody,
  githubDraftKey,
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

export function createCodehubReviewWorkspace(
  storage: HostStorage,
  cli: CodehubCli,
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

  async function verifyViewer(expected?: string) {
    const user = await cli.user();
    assertOpen();
    const viewer = user?.username ?? user?.name ?? user?.id?.toString() ?? null;
    state.setState({ viewer });
    if (!viewer)
      throw new Error("无法读取 CodeHub 用户，请检查 CodeAgent 登录状态。");
    if (expected && viewer !== expected)
      throw new Error("CodeHub 账号已变更，请刷新待办。");
  }
  const run: (
    repository: GithubRepository,
    cwd: string,
    toolPaths: object,
  ) => Promise<{
    completed: number;
    generated: number;
    failures: string[];
  }> = () =>
    Promise.resolve({
      completed: 0,
      generated: 0,
      failures: ["CodeHub 暂不支持批量一键审查"],
    });
  const read: GithubRead = Object.assign(
    () => Promise.resolve(new Response(null, { status: 204 })),
    { codehub: cli },
  );
  function validate(input: GithubReviewText) {
    const title = input.title.trim(),
      body = input.body.trim();
    if (
      !body ||
      title.length > reviewTitleLimit ||
      body.length > reviewBodyLimit
    )
      throw new Error("请输入有效的批注标题和正文。");
    return { title, body };
  }
  return {
    state,
    groupPreferences: createReviewGroupPreferences(storage),
    read,
    readDrafts: get,
    connect() {
      if (connection) return connection;
      state.setState({ isConnecting: true });
      connection = verifyViewer().finally(() => {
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

    add(scope: GithubDraftScope, draft: GithubDraft, input: GithubReviewText) {
      assertOpen();
      save(scope, [
        ...get(scope),
        { ...draft, ...validate(input), state: "pending" },
      ]);
    },
    edit(scope: GithubDraftScope, id: string, input: GithubReviewText) {
      assertOpen();
      if (state.getState().publishing[id]) return;
      const text = validate(input);
      update(scope, id, (draft) =>
        draft.state === "pending" ? { ...draft, ...text } : draft,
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

        const project = projectOf(repository);
        const find = async () => {
          const threads = await cli.threads(project, number, repository.host);
          assertOpen();
          return commentsOf(threads).find(
            (comment) =>
              comment.body.trimEnd().endsWith(reviewMarker(id)) &&
              (!comment.user || comment.user.login === scope.viewer),
          );
        };
        // 超时后可能已经写入。重试先按草稿标记回查，避免重复发布。
        let result = await find();
        if (!result) {
          const pr = await readGithubPull(
            repository,
            number,
            lifetime.signal,
            read,
          );
          if (pr.head.sha !== revision || pr.state !== "open")
            throw new Error("请求已更新或关闭，请打开最新版本后再审查。");
          assertOpen();
          await cli.createReview(
            project,
            number,
            {
              body: githubCommentBody(draft),
              path: draft.path,
              line: String(draft.line),
              side: draft.side === "LEFT" ? "old" : "new",
            },
            repository.host,
          );
          result = await find();
          if (!result)
            throw new Error("提交后暂未读到批注，请刷新确认。草稿已保留。");
        }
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

    async reply(scope: GithubDraftScope, discussion: string, body: string) {
      await verifyViewer(scope.viewer);
      await cli.reply(
        projectOf(scope.repository),
        scope.number,
        discussion,
        body,
        scope.repository.host,
      );
    },
    async resolve(
      scope: GithubDraftScope,
      discussion: string,
      resolved: boolean,
    ) {
      await verifyViewer(scope.viewer);
      await cli.resolve(
        projectOf(scope.repository),
        scope.number,
        discussion,
        resolved,
        scope.repository.host,
      );
    },
    run,
    dispose() {
      lifetime.abort();
    },
  };
}
export type GithubReviewWorkspace = ReturnType<
  typeof createCodehubReviewWorkspace
>;
