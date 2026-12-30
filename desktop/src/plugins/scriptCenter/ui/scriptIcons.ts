import type { ScriptLanguage } from "../../host/types.ts";

// 导入时已确定解释器，树、卡片和详情可直接共用 Desktop 文件图标，不必逐行再推断扩展名。
export const scriptIcons: Record<ScriptLanguage, string> = {
  python: "python",
  node: "javascript",
  powershell: "console",
  shell: "console",
  batch: "console",
};
