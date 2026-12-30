import type { ScriptLanguage } from "../host/types.ts";

export type Page = "overview" | "script" | "history" | "artifacts";
export type DetailTab = "params" | "source" | "history" | "versions";
export type ItemKind = "script" | "folder";
export interface Folder {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
}

/** 仅保存明确填写的参数。每一项产生独立的 argv 数组元素，不拼接 shell 文本。 */
export interface ArgumentField {
  readonly label: string;
  readonly option: string;
  readonly kind: "text" | "file" | "directory" | "flag";
  readonly value: string;
  readonly enabled: boolean;
}
export interface RunProfile {
  readonly id: string;
  readonly name: string;
  readonly fields: readonly ArgumentField[];
  readonly cwd: string;
  readonly timeoutSeconds: number;
  readonly stdin: string;
  readonly outputs: readonly string[];
}
export interface Revision {
  readonly number: number;
  readonly savedAt: number;
  readonly source: string;
  readonly note: string;
}
export interface LibraryScript {
  readonly id: string;
  readonly name: string;
  readonly fileName: string;
  readonly folderId: string | null;
  readonly description: string;
  readonly language: ScriptLanguage;
  readonly favorite: boolean;
  readonly pinned: boolean;
  readonly interpreter: string;
  readonly profiles: readonly RunProfile[];
  readonly profileId: string;
  readonly revision: Revision;
  readonly previous: readonly Revision[];
  /** 导入时转换过编码，导出时默认使用副本名。 */
  readonly isTranscoded?: boolean;
  readonly draft?: string;
  /** 采纳 AI 修改时，保留上一个尚未存为版本的手工草稿。 */
  readonly draftBeforeAssistant?: string;
}
export interface Library {
  readonly schema: 1;
  readonly folders: readonly Folder[];
  readonly scripts: readonly LibraryScript[];
}

export interface ScriptRun {
  readonly id: string;
  readonly scriptId: string;
  readonly name: string;
  readonly fileName: string;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly version: number;
  readonly profile: string;
  readonly origin: "overview" | "detail";
  readonly interpreter: string;
  readonly cwd: string;
  readonly status: "success" | "error" | "stopped" | "timeout";
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly artifacts: readonly string[];
}

export interface DailyTotal {
  readonly scriptId: string;
  readonly day: number;
  readonly count: number;
  readonly completed: number;
  readonly succeeded: number;
  readonly durationMs: number;
}

export type TileKey =
  "trend" | "quick" | "recent" | "failures" | "artifacts" | `script:${string}`;
export interface Tile {
  readonly key: TileKey;
  /** 横向采用 48 个等分，纵坐标以逻辑像素表示。折叠保留展开高度。 */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly folded: boolean;
}
export interface Layout {
  readonly id: string;
  readonly name: string;
  readonly tiles: readonly Tile[];
}
export interface LibraryView {
  readonly schema: 1;
  readonly layouts: readonly Layout[];
  readonly layoutId: string | null;
  readonly expanded: readonly string[];
}
