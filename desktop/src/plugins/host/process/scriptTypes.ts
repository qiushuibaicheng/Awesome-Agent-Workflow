import type { CliRunResult } from "./runnerTypes.ts";

/** 一次运行只使用已经确认的脚本快照和解释器。 */
export type ScriptLanguage =
  "python" | "node" | "powershell" | "batch" | "shell";

export interface ScriptInterpreter {
  readonly language: ScriptLanguage;
  readonly path: string;
  readonly name: string;
}

export interface ScriptRunRequest {
  readonly language: ScriptLanguage;
  /** 本机解释器绝对路径。 */
  readonly interpreter: string;
  /** 只用于识别脚本文件类型，不作为临时文件路径。 */
  readonly fileName?: string;
  readonly source: string;
  /** 每一项均为单个参数，不解析命令行字符串。 */
  readonly args: readonly string[];
  /** 未指定时在临时目录执行，结束后目录被清理。需要保留产物时应显式指定。 */
  readonly cwd?: string;
  readonly timeoutMs?: number;
  /** UTF-8 原样写入，不自动补换行。 */
  readonly stdin?: string;
}

export interface ScriptOutput {
  readonly stream: "stdout" | "stderr";
  readonly text: string;
}

export interface ScriptRunResult extends CliRunResult {
  /** 输出已达上限，仍持续排空管道直至退出。 */
  readonly truncated: boolean;
}

/** 每次读取取得同一版本的快照。保存只提交变化项，null 删除，冲突时整批不生效。 */
export interface ScriptStorageHost {
  load(owner: string): Promise<{
    readonly revision: number;
    readonly entries: Readonly<Record<string, string>>;
  }>;
  save(
    owner: string,
    expectedRevision: number,
    changes: Readonly<Record<string, string | null>>,
  ): Promise<{ readonly revision: number; readonly conflict: boolean }>;
}

export interface ScriptHost {
  readonly storage?: ScriptStorageHost;
  /** 仅读取候选路径，不启动解释器。 */
  discover(): Promise<readonly ScriptInterpreter[]>;
  run(
    request: ScriptRunRequest,
    signal: AbortSignal,
    onOutput?: (output: ScriptOutput) => void,
  ): Promise<ScriptRunResult>;
}
