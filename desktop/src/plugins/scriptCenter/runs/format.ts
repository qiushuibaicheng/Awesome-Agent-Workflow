import type { ScriptRun } from "../types.ts";
export const formatTime = (time: number) =>
  new Date(time).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
export const elapsed = (ms: number) =>
  ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
export const runLabels: Record<ScriptRun["status"], string> = {
  success: "成功",
  error: "失败",
  stopped: "已停止",
  timeout: "超时",
};
