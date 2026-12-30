import { useEffect, useLayoutEffect, useState } from "react";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { useStore } from "zustand";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { XIcon } from "../../../shared/ui/icons.tsx";
import type { HostService } from "../../host/service.ts";
import type { ProjectService } from "../../project/service.ts";
import type { AgentsService } from "../../agents/service.ts";
import type { ScriptCenter } from "../library/state.ts";
import { Overview } from "../overview/Overview.tsx";
import { History } from "../runs/History.tsx";
import { Detail } from "./Detail.tsx";
import { CenterDialogs } from "./CenterDialogs.tsx";
import "./workspace.css";

export interface WorkspaceProps {
  center: ScriptCenter;
  host: HostService;
  project: ProjectService;
  agents: AgentsService;
}
// 批量导入、连续保存后仍需立刻操作侧栏和画布。成功信息不拦截鼠标，也不叠放。
function SuccessNotice({ center }: { center: ScriptCenter }) {
  const [notice, setNotice] = useState<{ message: string } | null>(null);
  useEffect(
    () =>
      center.observeNotice((message) =>
        setNotice(message ? { message } : null),
      ),
    [center],
  );
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 3000);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  return (
    <div className="pointer-events-none absolute inset-x-4 bottom-4 flex justify-center">
      <div className="toast-in max-w-full rounded-popover shadow-floating">
        <Callout floating tone="ok" role="status" title={notice.message} />
      </div>
    </div>
  );
}

export function ScriptWorkspace(props: WorkspaceProps) {
  const { center } = props;
  const state = useStore(center.store);
  useLayoutEffect(() => center.leave, [center]);
  useEffect(() => {
    void center.load();
  }, [center]);
  const script = state.library.scripts.find((s) => s.id === state.selectedId);
  const problem = state.loadError || state.saveError;
  useEffect(() => {
    if (state.page === "script" && !state.loadError) void center.discover();
  }, [center, state.page, state.loadError]);
  return (
    <section
      data-script-center=""
      aria-label="脚本中心"
      className="relative flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden bg-base text-ui-base text-ink"
    >
      {state.pendingOther && (
        <div
          role="status"
          className="border-b border-line bg-warn-bg px-5 py-2 text-ui-sm text-warn-ink"
        >
          其他账号仍有未保存的脚本修改。退出前请切回原账号处理。
        </div>
      )}
      {problem && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-b border-danger-line bg-danger-bg px-5 py-3 text-danger-ink"
        >
          <span className="min-w-0 flex-1 break-words">
            {state.loadError
              ? "脚本库读取失败，已暂停写入"
              : "修改尚未保存到本机"}
            。{problem}
          </span>
          {!!state.saveError && (
            <ActionButton
              size="compact"
              tone="secondary"
              onClick={() => center.show({ kind: "backup" })}
            >
              导出本地副本
            </ActionButton>
          )}
          {state.saveError && (
            <ActionButton
              size="compact"
              tone="secondary"
              disabled={!!state.active || state.saving}
              onClick={() => center.show({ kind: "reload" })}
            >
              重新加载
            </ActionButton>
          )}
          {!state.conflict && (
            <ActionButton
              size="compact"
              tone="secondary"
              onClick={() => void center.retry()}
            >
              重试
            </ActionButton>
          )}
        </div>
      )}
      {state.error && (
        <div
          role="alert"
          className="flex items-center gap-2 border-b border-danger-line bg-danger-bg px-5 py-2 text-danger-ink"
        >
          <span className="min-w-0 flex-1 break-words">{state.error}</span>
          <IconButton aria-label="关闭提示" onClick={center.clearError}>
            <XIcon />
          </IconButton>
        </div>
      )}
      {!state.ready && !state.loadError && (
        <div role="status" className="m-auto text-ui-sm text-ink-mute">
          正在读取脚本库…
        </div>
      )}
      {state.ready &&
        (state.page === "script" && script ? (
          <Detail key={script.id} center={center} script={script} />
        ) : state.page === "history" || state.page === "artifacts" ? (
          <History
            key={state.page}
            center={center}
            artifacts={state.page === "artifacts"}
          />
        ) : (
          <Overview center={center} />
        ))}
      <SuccessNotice center={center} />
      {state.overlay && (
        <CenterDialogs
          key={state.overlay.kind}
          {...props}
          overlay={state.overlay}
        />
      )}
    </section>
  );
}
