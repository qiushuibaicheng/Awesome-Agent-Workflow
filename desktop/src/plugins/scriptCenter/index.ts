import type { Context } from "cordis";
import { createElement, useCallback, useEffect, useMemo } from "react";
import { createStore } from "zustand/vanilla";
import { deferredView } from "./ui/deferredView.ts";
import { initialState } from "./library/initial.ts";
import { useStore } from "zustand";
import { createSnapshotView } from "../../shared/state/readonlySnapshot.ts";
import { CodeSlashIcon } from "../../shared/ui/icons.tsx";
import type { AccountSnapshot } from "../account/types.ts";
import type { ScriptCenter } from "./library/state.ts";
import { createTreeSelector } from "./sidebar/metadata.ts";
import type { ScriptSidebar as SidebarPanel } from "./sidebar/ScriptSidebar.tsx";
import type { ScriptCenterService } from "./service.ts";

export const name = "scriptCenter";
export const inject = ["host", "project", "agents", "account", "workbench"];
const section = "script-center";
function Sidebar({
  center,
  ScriptSidebar,
}: {
  center: ScriptCenter;
  ScriptSidebar: typeof SidebarPanel;
}) {
  const ready = useStore(center.store, (s) => s.ready);
  useEffect(() => {
    void center.load();
  }, [center]);
  const page = useStore(center.store, (s) => s.page);
  const folders = useStore(center.store, (s) => s.library.folders);
  const tree = useMemo(() => createTreeSelector(), []);
  const scripts = useStore(center.store, tree);
  const selectedId = useStore(center.store, (s) => s.selectedId);
  const runningId = useStore(center.store, (s) => s.active?.scriptId ?? null);
  const initialExpanded = useStore(center.store, (s) => s.view.expanded);
  const onExpandedChange = useCallback(
    (expanded: readonly string[]) => {
      if (center.state().ready)
        center.changeView((view) => ({ ...view, expanded }));
    },
    [center],
  );
  if (!ready) return null;
  return createElement(ScriptSidebar, {
    folders,
    scripts,
    page,
    selectedId,
    runningId,
    initialExpanded,
    onExpandedChange,
    onAction: center.navigate,
  });
}
export function apply(ctx: Context) {
  const { host, project, agents, workbench } = ctx;
  const store = createStore(initialState);
  const state = store.getState;
  let center: ScriptCenter | undefined;
  let unsubscribe: (() => void) | undefined;
  let disposed = false;
  // 两个视图可以同时挂载。模块由浏览器合并加载，运行时与账号订阅只创建一次。
  async function activate() {
    const { createCenter } = await import("./library/state.ts");
    if (disposed) return;
    if (center) return center;
    const instance = createCenter(
      host,
      (message, variant = "ok") =>
        workbench.showToast({ message, variant, durationMs: 3000 }),
      store,
    );
    const sync = ({ currentUser: user }: AccountSnapshot) =>
      instance.setOwner(user ? user.source + ":" + user.id : null);
    center = instance;
    sync(ctx.account.state.getState());
    unsubscribe = ctx.account.state.subscribe(sync);
    return instance;
  }
  const SidebarView = deferredView(async () => {
    const [instance, { ScriptSidebar }] = await Promise.all([
      activate(),
      import("./sidebar/ScriptSidebar.tsx"),
    ]);
    return () =>
      instance
        ? createElement(Sidebar, { center: instance, ScriptSidebar })
        : null;
  });
  const ScriptWorkspace = deferredView(
    async () => {
      const [instance, { ScriptWorkspace: Workspace }] = await Promise.all([
        activate(),
        import("./ui/ScriptWorkspace.tsx"),
      ]);
      return () =>
        instance
          ? createElement(Workspace, {
              center: instance,
              host,
              project,
              agents,
            })
          : null;
    },
    createElement(
      "p",
      { role: "status", className: "p-6 text-ui-sm text-ink-mute" },
      "正在打开脚本中心…",
    ),
  );
  const summary = createSnapshotView(store, (s) => ({
    page: s.page,
    running: s.active !== null,
    count: s.library.scripts.length,
  }));
  const service: ScriptCenterService = {
    status: summary.snapshot,
    open: () => workbench.navigation.getState().openSidebar(section),
  };
  ctx.provide("scriptCenter", service);
  ctx.effect(
    () => () => {
      disposed = true;
      unsubscribe?.();
      summary.dispose();
      center?.dispose();
    },
    "scriptCenter:resources",
  );
  ctx.effect(() =>
    workbench.register("sidebar", {
      id: section,
      label: "脚本中心",
      order: 50,
      Icon: CodeSlashIcon,
      View: SidebarView,
      WorkArea: ScriptWorkspace,
    }),
  );
  ctx.effect(() => {
    if (typeof window === "undefined") return () => {};
    const savePending = () => {
      if (center && state().saving) void center.flush().catch(center.report);
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      savePending();
      if (state().saveError || state().pendingOther) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const whenHidden = () => {
      if (document.visibilityState === "hidden") savePending();
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("visibilitychange", whenHidden);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("visibilitychange", whenHidden);
    };
  }, "scriptCenter:beforeunload");
  ctx.effect(() =>
    workbench.registerExit({
      id: section,
      describeWork: () =>
        state().active || state().stoppingPrevious
          ? "有脚本正在本机执行，退出会停止脚本"
          : state().pendingOther
            ? "其他账号的脚本修改尚未保存，请切回原账号处理"
            : state().saveError || state().saving
              ? "脚本库尚未保存"
              : null,
      subscribeWork: (listener) =>
        store.subscribe((next, prior) => {
          if (
            !!next.active !== !!prior.active ||
            next.stoppingPrevious !== prior.stoppingPrevious ||
            next.pendingOther !== prior.pendingOther ||
            next.saveError !== prior.saveError ||
            next.saving !== prior.saving
          )
            listener();
        }),
      check: async () => {
        try {
          await center?.flushForExit();
          return true;
        } catch {
          if (state().pendingOther)
            center?.notify(
              "还有其他账号的脚本修改未保存，请切回原账号处理后再退出",
              "warn",
            );
          service.open();
          return false;
        }
      },
      checkpoint: () => center?.flushForExit(),
      flushForUpdate: () => center?.flushForExit(),
      prepare: () => center?.shutdown(),
    }),
  );
}
