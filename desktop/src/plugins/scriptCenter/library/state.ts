import { initialState } from "./initial.ts";
import { runLabels } from "../runs/format.ts";
import { countRun } from "../runs/statistics.ts";
import { sameLayout, currentTiles, baseTiles } from "../overview/layout.ts";
import { createStore, type StoreApi } from "zustand/vanilla";
import { describeUnknownError } from "../../../shared/errors.ts";
import { downloadText } from "../../../shared/ui/markdown/downloadText.ts";
import type { HostService } from "../../host/service.ts";
import type { ScriptInterpreter } from "../../host/types.ts";
import type { SidebarAction } from "../sidebar/ScriptSidebar.tsx";
import type {
  DetailTab,
  ItemKind,
  Library,
  LibraryScript,
  LibraryView,
  Page,
  ScriptRun,
  Tile,
} from "../types.ts";
import {
  appendOutput,
  execute,
  forHistory,
  maxHistory,
  prepareLaunch,
  type Launch,
} from "../runs/execution.ts";
import { addImport, readScriptFile, type IncomingScript } from "./imports.ts";
import {
  duplicateScript,
  limitName,
  moveItem,
  removeItem,
  requireScript,
  updateScript,
} from "./model.ts";
import type { PersistentData } from "./storage.ts";
import {
  createWriter,
  readCenter,
  previewStorage,
  type SaveProblem,
} from "./persistence.ts";

type Overlay =
  | {
      kind: "create";
      folderId: string | null;
      proposal?: Pick<LibraryScript, "name" | "language"> & { source: string };
    }
  | { kind: "edit" | "interpreter" | "profile" | "export"; id: string }
  | { kind: "rename" | "move" | "delete"; id: string; itemKind: ItemKind }
  | { kind: "addFolder"; folderId: string | null }
  | { kind: "import"; folderId: string | null }
  | {
      kind: "convert";
      folderId: string | null;
      files: readonly IncomingScript[];
    }
  | {
      kind: "assistant";
      id: string | null;
      folderId: string | null;
      errorOutput?: string;
    }
  | { kind: "run"; launch: Launch }
  | { kind: "receipt"; run: ScriptRun }
  | { kind: "discard"; next: SidebarAction }
  | { kind: "clearHistory" | "reload" | "backup" | "recover" }
  | { kind: "discardDraft"; id: string }
  | { kind: "restore"; id: string; version: number };

export interface ActiveRun {
  readonly scriptId: string;
  readonly name: string;
  readonly startedAt: number;
  readonly output: Pick<
    StoreApi<Pick<ScriptRun, "stdout" | "stderr">>,
    "getState" | "subscribe"
  >;
  readonly isStopping: boolean;
}
export interface CenterState extends PersistentData {
  readonly page: Page;
  readonly selectedId: string | null;
  readonly tab: DetailTab;
  readonly error: string | null;
  readonly ready: boolean;
  readonly loadError: string | null;
  readonly conflict: boolean;
  readonly pendingOther: boolean;
  readonly stoppingPrevious: boolean;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly overlay: Overlay | null;
  readonly editing: readonly Tile[] | null;
  readonly interpreters: readonly ScriptInterpreter[];
  readonly discoveryError: string | null;
  readonly isDiscovering: boolean;
  readonly active: ActiveRun | null;
  readonly latest: ScriptRun | null;
}
type Ports = Pick<HostService, "scripts" | "dialogs" | "isNative"> & {
  readonly storage: Pick<HostService["storage"], "getItem" | "setItem">;
  readonly files: Pick<
    HostService["files"],
    "preview" | "textWindow" | "stat" | "openInFileManager"
  >;
  readonly skills: Pick<HostService["skills"], "writeTextFile">;
};
export function createCenter(
  host: Ports,
  notifyOutside: (
    message: string,
    variant?: "info" | "ok" | "warn" | "danger",
  ) => void = () => {},
  store = createStore(initialState),
) {
  let disposed = false;
  let notice: ((message: string | null) => void) | undefined;
  function observeNotice(receiver: NonNullable<typeof notice>) {
    notice = receiver;
    return () => {
      if (notice === receiver) notice = undefined;
    };
  }
  function notify(
    message: string,
    variant: "info" | "ok" | "warn" | "danger" = "ok",
  ) {
    if (disposed) return;
    if (notice && variant === "ok") notice(message);
    else notifyOutside(message, variant);
  }
  let controller: AbortController | undefined;
  let flight: Promise<void> | undefined;
  let discovery: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let trusted = new WeakMap<LibraryScript, string>();
  let owner: string | null = null;
  let generation = 0;
  let requestId = 0;
  let opened = false;
  let loadRequest = 0;
  let loading: Promise<void> | undefined;
  let writer: ReturnType<typeof createWriter> | undefined;
  let retirement = Promise.resolve();
  // 切换身份时只为原账号暂存尚未能落盘的更改，绝不把旧数据写进新账号。
  const unsaved = new Map<
    string,
    {
      data: PersistentData;
      writer: ReturnType<typeof createWriter>;
      error: string;
      conflict: boolean;
    }
  >();
  function initial(): CenterState {
    return {
      ...initialState(),
      pendingOther: unsaved.size > 0,
      stoppingPrevious: !!flight && !controller,
    };
  }
  const state = store.getState,
    set = store.setState;
  function setOwner(next: string | null) {
    if (disposed || next === owner) return;
    notice?.(null);
    const before = state();
    const oldOwner = owner,
      oldWriter = writer;
    stop();
    controller = undefined;
    clearTimeout(timer);
    generation++;
    requestId++;
    trusted = new WeakMap();
    writer = undefined;
    loading = undefined;
    discovery = undefined;
    owner = next;
    set(initial(), true);
    if (oldWriter && oldOwner) {
      const { library, view, runs, daily } = before;
      const data = { library, view, runs, daily };
      oldWriter.queue(data);
      retirement = retirement.then(async () => {
        try {
          await oldWriter.flush();
          unsaved.delete(oldOwner);
        } catch (error) {
          unsaved.set(oldOwner, {
            data,
            writer: oldWriter,
            error: describeUnknownError(error),
            conflict: oldWriter.failure?.conflict ?? before.conflict,
          });
        }
        if (!disposed) set({ pendingOther: unsaved.size > 0 });
      });
    }
    if (opened && owner) void load();
  }

  function load(replace = false) {
    opened = true;
    if (loading && !replace) return loading;
    if (disposed || !owner || (!replace && state().ready))
      return Promise.resolve();
    if (replace && state().active) throw new Error("请先停止脚本");
    const version = generation,
      id = owner,
      ticket = ++loadRequest,
      before = state(),
      intent = requestId;
    const currentLoad = () =>
      !disposed && version === generation && ticket === loadRequest;
    const valid = () =>
      currentLoad() &&
      (!replace ||
        (intent === requestId &&
          state().overlay === before.overlay &&
          state().library === before.library &&
          state().runs === before.runs &&
          state().view === before.view &&
          state().editing === before.editing));
    loading = retirement
      .then(async () => {
        if (!valid()) return;
        const previous = unsaved.get(id);
        if (previous && !replace) {
          writer = previous.writer;
          unsaved.delete(id);
          set({
            ...previous.data,
            pendingOther: unsaved.size > 0,
            ready: true,
            loadError: null,
            saveError: previous.error,
            conflict: previous.conflict,
          });
          return;
        }
        const storage = host.isNative()
          ? host.scripts?.storage
          : previewStorage(host.storage);
        if (!storage)
          throw new Error("当前窗口没有本机脚本库，请在 Desktop 主窗口打开");
        const loaded = await readCenter(storage, id);
        if (!valid()) return;
        clearTimeout(timer);
        requestId++;
        trusted = new WeakMap();
        const current = createWriter(
          storage,
          id,
          loaded,
          (problem: SaveProblem | null, next: PersistentData) => {
            if (disposed || writer !== current) return;
            set({
              saving:
                state().library !== next.library ||
                state().view !== next.view ||
                state().runs !== next.runs,
              saveError: problem?.message ?? null,
              conflict: !!problem?.conflict,
            });
          },
        );
        writer = current;
        unsaved.delete(id);
        set({ ...initial(), ...loaded.data, ready: true }, true);
      })
      .catch((error: unknown) => {
        if (!valid()) return;
        if (state().ready) {
          show(null);
          report(error);
        } else set({ loadError: describeUnknownError(error) });
      })
      .finally(() => {
        if (currentLoad()) loading = undefined;
      });
    return loading;
  }
  function report(error: unknown) {
    if (!disposed) set({ error: describeUnknownError(error) });
  }
  function persist(debounce = false) {
    clearTimeout(timer);
    if (!writer || disposed || !state().ready) return;
    if (!state().saving) set({ saving: true });
    const write = () => writer?.queue(state());
    // 网页预览没有 Desktop 退出检查，立即入队，避免输入后刷新留在旧稿。
    if (debounce && host.isNative()) timer = setTimeout(write, 400);
    else write();
  }
  async function flush() {
    clearTimeout(timer);
    const current = writer;
    if (current) {
      current.queue(state());
      await current.flush();
    }
    await retirement;
  }
  // 当前账号正常保存不受其他账号影响。退出前重试暂存写入，绝不把冲突数据覆盖到原库。
  async function flushForExit() {
    await flush();
    if (!unsaved.size) return;
    retirement = retirement.then(async () => {
      for (const [id, pending] of unsaved) {
        if (pending.conflict || owner === id) continue;
        pending.writer.queue(pending.data);
        try {
          await pending.writer.flush();
          unsaved.delete(id);
        } catch (cause) {
          pending.error = describeUnknownError(cause);
          pending.conflict = !!pending.writer.failure?.conflict;
        }
      }
      if (!disposed) set({ pendingOther: unsaved.size > 0 });
    });
    await retirement;
    if (unsaved.size)
      throw new Error("还有其他账号的脚本修改未保存，请切回原账号处理后再退出");
  }
  async function retry() {
    try {
      if (state().loadError) await load();
      else await flush();
    } catch (error) {
      if (!state().saveError) report(error);
    }
  }
  async function exportFile(name: string, text: string, extension: string) {
    const epoch = generation;
    if (!host.isNative()) {
      downloadText(
        name,
        text,
        extension === "json"
          ? "application/json;charset=utf-8"
          : "text/plain;charset=utf-8",
      );
      return true;
    }
    const path = await host.dialogs.saveFile({
      defaultPath: name,
      filters: [{ name: "文件", extensions: [extension] }],
    });
    if (!path || epoch !== generation || disposed) return false;
    await host.skills.writeTextFile(path, text);
    if (epoch === generation && !disposed) notify("文件已导出");
    return true;
  }
  function backup() {
    const { library, view, runs, daily } = state();
    return exportFile(
      "AAW-脚本中心-" + Date.now() + ".json",
      JSON.stringify({ schema: 1, library, view, runs, daily }, null, 2),
      "json",
    );
  }
  async function exportScript(script: LibraryScript, draft = false) {
    if (disposed || !state().library.scripts.includes(script))
      throw new Error("脚本已变化，请重新选择导出内容");
    const extension = script.fileName.split(".").at(-1) ?? "txt";
    const source = draft ? script.draft : script.revision.source;
    if (source === undefined) throw new Error("当前脚本没有草稿");
    const suffix = draft ? "-草稿" : script.isTranscoded ? "-副本" : "";
    const name = suffix
      ? limitName(
          script.fileName.slice(0, -extension.length - 1),
          suffix + "." + extension,
        )
      : script.fileName;
    // Windows PowerShell 5.1 需要 UTF-8 标记。CMD 和 Bash 的首行必须从正文开始。
    const contents =
      script.language === "powershell"
        ? "\ufeff" + source.replace(/^\ufeff+/, "")
        : script.language === "batch" || script.language === "shell"
          ? source.replace(/^\ufeff+/, "")
          : source;
    return exportFile(name, contents, extension);
  }
  function ensureWritable() {
    if (disposed || !state().ready || !writer)
      throw new Error("脚本库尚未读取成功，为保护原数据已暂停修改");
  }
  function change(transform: (lib: Library) => Library, debounce = false) {
    ensureWritable();
    const library = transform(state().library);
    if (library === state().library) return;
    set({ library, error: null });
    persist(debounce);
  }
  function changeScript(
    id: string,
    edit: (s: LibraryScript) => LibraryScript,
    debounce = false,
  ) {
    change((lib) => updateScript(lib, id, edit), debounce);
  }
  function changeView(transform: (view: LibraryView) => LibraryView) {
    ensureWritable();
    const view = transform(state().view);
    if (view === state().view) return;
    set({ view });
    persist();
  }
  function show(overlay: Overlay | null) {
    requestId++;
    set({ overlay, error: null });
  }
  function leave() {
    // 工作区卸载时取消尚未开始的请求。已在运行的任务和本机草稿继续保留。
    requestId++;
    if (state().overlay) set({ overlay: null });
  }
  function open(id: string, tab: DetailTab = "params") {
    requireScript(state().library, id);
    requestId++;
    set({
      page: "script",
      selectedId: id,
      tab,
      overlay: null,
      error: null,
      editing: null,
    });
    void discover();
  }
  function remove(kind: ItemKind, id: string) {
    ensureWritable();
    const before = state();
    if (kind === "script" && before.active?.scriptId === id)
      throw new Error("请先停止正在运行的脚本");
    const library = removeItem(before.library, kind, id);
    const view: LibraryView = {
      ...before.view,
      expanded: before.view.expanded.filter((k) => k !== id),
      layouts: before.view.layouts.map((layout) => {
        const tiles = layout.tiles.filter((t) => t.key !== "script:" + id);
        return tiles.length === layout.tiles.length
          ? layout
          : { ...layout, tiles: tiles.length ? tiles : baseTiles() };
      }),
    };
    const selection =
      before.selectedId === id
        ? { selectedId: null, page: "overview" as const }
        : {};
    set({
      ...selection,
      library,
      view,
      overlay: null,
      error: null,
      latest: before.latest?.scriptId === id ? null : before.latest,
      runs: before.runs.filter((run) => run.scriptId !== id),
      daily: before.daily.filter((row) => row.scriptId !== id),
    });
    persist();
  }
  function importFiles(
    files: readonly IncomingScript[],
    folderId: string | null,
    converted = false,
  ) {
    if (!files.length) return;
    if (files.length > 50) throw new Error("一次最多导入 50 个脚本");
    if (!converted && files.some((file) => file.conversion)) {
      show({ kind: "convert", folderId, files });
      return;
    }
    change((lib) =>
      files.reduce((data, item) => addImport(data, item, folderId), lib),
    );
    const added = state().library.scripts.at(-1);
    if (added) open(added.id, "source");
    const epoch = generation;
    void flush().then(
      () => {
        if (
          epoch === generation &&
          !disposed &&
          added &&
          state().library.scripts.includes(added)
        )
          notify(`已导入 ${files.length} 个脚本副本，原文件保持不变`);
      },
      () => {
        // 保存错误与重试入口由工作区显示，不重复提交或提示成功。
      },
    );
  }
  async function pickImports(folderId: string | null) {
    const epoch = generation;
    const request = requestId;
    const current = () =>
      !disposed && epoch === generation && request === requestId;
    if (!host.isNative()) {
      show({ kind: "import", folderId });
      return;
    }
    try {
      const paths = await host.dialogs.pickFiles("选择要导入的本地脚本");
      if (!paths.length || !current()) return;
      if (paths.length > 50) throw new Error("一次最多导入 50 个脚本");
      const files: IncomingScript[] = [];
      for (const path of paths) {
        files.push(await readScriptFile(host.files, path));
        if (!current()) return;
      }
      importFiles(files, folderId);
    } catch (error) {
      if (current()) report(error);
    }
  }
  function navigate(action: SidebarAction) {
    requestId++;
    if (!state().ready) return;
    const { editing, view } = state();
    if (
      editing &&
      action.type !== "favorite" &&
      action.type !== "pin" &&
      action.type !== "move" &&
      action.type !== "rename" &&
      action.type !== "export"
    ) {
      if (!sameLayout(editing, currentTiles(view))) {
        show({ kind: "discard", next: action });
        return;
      }
      set({ editing: null });
    }
    if (state().loadError) {
      report("请先重试读取脚本库");
      return;
    }
    try {
      switch (action.type) {
        case "nav":
          set({
            page: action.page,
            selectedId: null,
            error: null,
            overlay: null,
          });
          break;
        case "open":
          open(action.id);
          break;
        case "create":
        case "addFolder":
          show({ kind: action.type, folderId: action.folderId });
          break;
        case "import":
          void pickImports(action.folderId);
          break;
        case "backup":
        case "recover":
          show({ kind: action.type });
          break;
        case "generate":
          show({ kind: "assistant", id: null, folderId: action.folderId });
          break;
        case "edit":
          show({ kind: "edit", id: action.id });
          break;
        case "rename":
        case "delete":
          show({ kind: action.type, id: action.id, itemKind: action.kind });
          break;
        case "favorite":
        case "pin":
          changeScript(action.id, (s) =>
            action.type === "favorite"
              ? { ...s, favorite: action.value }
              : { ...s, pinned: action.value },
          );
          break;
        case "move": {
          const dest = action.folderId;
          if (dest === undefined)
            show({ kind: "move", itemKind: action.kind, id: action.id });
          else change((lib) => moveItem(lib, action.kind, action.id, dest));
          break;
        }
        case "duplicate": {
          change((lib) => duplicateScript(lib, action.id));
          const last = state().library.scripts.at(-1);
          if (last) open(last.id, "source");
          break;
        }
        case "export": {
          const script = requireScript(state().library, action.id);
          if (script.draft !== undefined) {
            show({ kind: "export", id: script.id });
            break;
          }
          const epoch = generation;
          void exportScript(script).catch((error: unknown) => {
            if (epoch === generation) report(error);
          });
          break;
        }
      }
    } catch (error) {
      report(error);
    }
  }
  function discover(refresh = false) {
    if (discovery) return discovery;
    const runtime = host.scripts;
    if (!runtime || disposed || (!refresh && state().interpreters.length))
      return Promise.resolve();
    const epoch = generation;
    set({ isDiscovering: true });
    discovery = Promise.resolve()
      .then(() => runtime.discover())
      .then((interpreters) => {
        if (!disposed && epoch === generation)
          set({ interpreters, discoveryError: null });
      })
      .catch((error: unknown) => {
        if (!disposed && epoch === generation)
          set({ discoveryError: describeUnknownError(error) });
      })
      .finally(() => {
        if (epoch !== generation) return;
        discovery = undefined;
        if (!disposed) set({ isDiscovering: false });
      });
    return discovery;
  }
  function checkRunAllowed() {
    if (state().stoppingPrevious)
      throw new Error("正在结束上一次运行，请稍后再试");
    if (state().conflict)
      throw new Error("脚本库有未解决的保存冲突，请先核对脚本");
    if (state().saveError)
      throw new Error("脚本库尚未保存，请先重试保存后再运行");
  }
  function confirmRun(launch: Launch, remember = false) {
    ensureWritable();
    checkRunAllowed();
    if (state().active) throw new Error("请等待当前脚本结束或先停止运行");
    if (state().editing) throw new Error("请完成画布编辑后再运行");
    if (requireScript(state().library, launch.script.id) !== launch.script)
      throw new Error("脚本或配置已修改，请重新检查后运行");
    const runtime = host.scripts;
    if (!runtime) throw new Error("本地执行需要在 Desktop 主窗口中使用");
    if (remember) trusted.set(launch.script, launch.request.interpreter);
    requestId++;
    const current = new AbortController();
    controller = current;
    // 只有正在读输出的组件订阅数据流，避免频繁输出触发概览、文件树和表单重绘。
    const output = createStore(() => ({ stdout: "", stderr: "" }));
    set({
      overlay: null,
      error: null,
      ...(state().page === "script" && state().selectedId === launch.script.id
        ? { tab: "params" as const }
        : {}),
      active: {
        scriptId: launch.script.id,
        name: launch.script.name,
        startedAt: Date.now(),
        output,
        isStopping: false,
      },
    });
    flight = execute(launch, runtime, host.files, current.signal, (event) => {
      if (controller !== current || disposed) return;
      const before = output.getState()[event.stream];
      const after = appendOutput(before, event.text);
      if (before !== after) output.setState({ [event.stream]: after });
    })
      .then((result) => {
        if (disposed || controller !== current) return;
        set({
          runs: [forHistory(result), ...state().runs].slice(0, maxHistory),
          latest: result,
          daily: countRun(state().daily, result),
        });
        if (state().page === "overview")
          notify(
            "脚本运行" + runLabels[result.status],
            result.status === "success"
              ? "ok"
              : result.status === "stopped"
                ? "info"
                : "warn",
          );
        persist();
      })
      .catch((error: unknown) => {
        if (controller === current) report(error);
      })
      .finally(() => {
        if (controller === current) {
          controller = undefined;
          flight = undefined;
          if (!disposed) set({ active: null });
        } else if (!controller) {
          flight = undefined;
          if (!disposed) set({ stoppingPrevious: false });
        }
      });
  }
  async function requestRun(id: string, origin: ScriptRun["origin"]) {
    const epoch = generation;
    try {
      const requested = ++requestId;
      checkRunAllowed();
      if (!host.scripts)
        throw new Error(
          "请在 Desktop 主窗口中运行。网页预览可编辑脚本和参数，不会启动本机程序。",
        );
      const script = requireScript(state().library, id);
      if (state().editing || state().active || state().overlay) return;
      if (
        script.draft !== undefined &&
        script.draft !== script.revision.source
      ) {
        open(id, "source");
        throw new Error("有未保存的源码，请先保存或放弃草稿");
      }
      if (state().saving) await flush();
      if (disposed || requested !== requestId) return;
      if (!script.interpreter) await discover();
      if (
        disposed ||
        requested !== requestId ||
        state().editing ||
        state().overlay ||
        state().active
      )
        return;
      if (!state().library.scripts.includes(script)) return;
      if (
        !script.interpreter &&
        !state().interpreters.some((p) => p.language === script.language)
      ) {
        if (state().page !== "script" || state().selectedId !== id) open(id);
        show({ kind: "interpreter", id });
        return;
      }
      let launch: Launch;
      try {
        launch = prepareLaunch(script, state().interpreters, origin);
      } catch (cause) {
        open(id);
        throw cause;
      }
      if (trusted.get(script) === launch.request.interpreter)
        confirmRun(launch);
      else show({ kind: "run", launch });
    } catch (error) {
      if (epoch === generation) report(error);
    }
  }
  function stop() {
    const active = state().active;
    if (active && controller && !controller.signal.aborted) {
      set({ active: { ...active, isStopping: true } });
      controller.abort();
    }
  }
  async function shutdown() {
    stop();
    await flight;
    await flushForExit();
  }
  function dispose() {
    stop();
    persist();
    disposed = true;
  }
  return {
    store,
    state,
    setOwner,
    load: () => load(),
    reload: () => load(true),
    backup,
    exportScript,
    host,
    open,
    leave,
    navigate,
    change,
    changeScript,
    changeView,
    show,
    notify,
    observeNotice,
    report,
    remove,
    importFiles,
    discover,
    requestRun,
    confirmRun,
    stop,
    retry,
    flush,
    flushForExit,
    shutdown,
    dispose,
    setTab: (tab: DetailTab) => {
      requestId++;
      set({ tab, error: null });
    },
    setEditing: (editing: readonly Tile[] | null) => set({ editing }),
    clearError: () => set({ error: null }),
    clearHistory: (clearStatistics: boolean) => {
      ensureWritable();
      if (state().active) throw new Error("请等当前脚本运行结束");
      set({
        overlay: null,
        latest: null,
        runs: [],
        daily: clearStatistics ? [] : state().daily,
      });
      persist();
    },
  };
}
export type ScriptCenter = ReturnType<typeof createCenter>;
