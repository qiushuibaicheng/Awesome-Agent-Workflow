import { Channel } from "@tauri-apps/api/core";
import { describeUnknownError } from "../../../shared/errors.ts";
import type { NativeInvoke } from "../adapters/invoke.ts";
import type { HostResources } from "../lifecycle/effects.ts";
import type {
  ScriptHost,
  ScriptInterpreter,
  ScriptOutput,
  ScriptRunResult,
} from "./scriptTypes.ts";

function failed(
  stderr: string,
  failure: "cancelled" | "spawn",
): ScriptRunResult {
  return {
    ok: false,
    code: -1,
    stdout: "",
    stderr,
    failure,
    durationMs: 0,
    truncated: false,
  };
}

/** 宿主退出时兜底取消。终态由原生进程回收后报告，避免把请求停止当作停止成功。 */
export function createScriptHost(
  invoke: NativeInvoke,
  resources: HostResources,
): ScriptHost {
  return {
    storage: {
      load: (owner) =>
        resources.run(() => invoke("script_storage_load", { owner })),
      save: (owner, expectedRevision, changes) =>
        resources.run(() =>
          invoke("script_storage_save", { owner, expectedRevision, changes }),
        ),
    },
    discover: () =>
      resources.run(() =>
        invoke<readonly ScriptInterpreter[]>("script_discover"),
      ),
    run: (request, signal, onOutput) =>
      resources.run(async () => {
        if (signal.aborted) return failed("运行已取消", "cancelled");
        const operationId = crypto.randomUUID();
        let cancelling: Promise<void> | undefined;
        let isFinished = false;
        const requestStop = () =>
          invoke<void>("cancel_command", { operationId });
        // 同一操作的停止请求可重复发送。一次 IPC 失败不能让用户停止和宿主卸载都失效。
        const cancel = () =>
          (cancelling ??= requestStop()
            .catch(() => (isFinished ? undefined : requestStop()))
            .catch((error: unknown) => {
              cancelling = undefined;
              throw error;
            }));
        const abort = () => {
          void cancel().catch(() => {});
        };
        const release = resources.own(cancel);
        const events = new Channel<ScriptOutput>((event) => {
          if (resources.isActive()) onOutput?.(event);
        });
        signal.addEventListener("abort", abort, { once: true });
        try {
          const result = await invoke<ScriptRunResult>("script_run", {
            request,
            operationId,
            events,
          });
          return {
            ...result,
            ok: result.ok === true && result.code === 0 && !result.failure,
            failure: result.failure ?? undefined,
          };
        } catch (error) {
          return failed(describeUnknownError(error), "spawn");
        } finally {
          isFinished = true;
          events.onmessage = () => {};
          signal.removeEventListener("abort", abort);
          await release(() => {});
        }
      }),
  };
}
