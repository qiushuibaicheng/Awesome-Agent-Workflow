import { describeUnknownError } from "../../../shared/errors.ts";
import {
  isAbsolutePath,
  isRemoteProjectPath,
  joinPath,
  normalizePath,
  pathKey,
} from "../../../shared/panelPaths.ts";
import type {
  DocumentFileHost,
  ScriptHost,
  ScriptInterpreter,
  ScriptOutput,
  ScriptRunRequest,
  ScriptRunResult,
} from "../../host/types.ts";
import type {
  ArgumentField,
  LibraryScript,
  RunProfile,
  ScriptRun,
} from "../types.ts";
import { checkSource, newId, selectedProfile } from "../library/model.ts";

export interface Launch {
  readonly script: LibraryScript;
  readonly profile: RunProfile;
  readonly origin: ScriptRun["origin"];
  readonly request: ScriptRunRequest;
  readonly outputs: readonly string[];
}
export function argumentsOf(fields: readonly ArgumentField[]): string[] {
  const args: string[] = [];
  for (const field of fields) {
    if (!field.enabled) continue;
    const option = field.option.trim();
    if (option) args.push(option);
    if (field.kind !== "flag") args.push(field.value);
    else if (!option) throw new Error("开关参数需要填写选项名，例如 --verbose");
  }
  if (args.some((a) => a.includes("\0"))) throw new Error("参数中包含无效字符");
  if (
    args.length > 256 ||
    args.reduce((sum, arg) => sum + new TextEncoder().encode(arg).length, 0) >
      128 * 1024
  )
    throw new Error("运行参数不能超过 256 项，合计不超过 128 KiB");
  return args;
}
export function localPath(name: string, path: string) {
  if (
    !isAbsolutePath(path) ||
    isRemoteProjectPath(path) ||
    /^[\\/]{2}/.test(path) ||
    path.startsWith("\\") ||
    path.includes("\0")
  )
    throw new Error(`${name}需要本机绝对路径`);
  return path;
}
export function executableOf(
  script: LibraryScript,
  candidates: readonly ScriptInterpreter[],
) {
  return (
    script.interpreter ||
    candidates.find((item) => item.language === script.language)?.path ||
    ""
  );
}
export function prepareLaunch(
  script: LibraryScript,
  candidates: readonly ScriptInterpreter[],
  origin: ScriptRun["origin"],
): Launch {
  if (script.draft !== undefined && script.draft !== script.revision.source)
    throw new Error("有未保存的源码，请先保存或放弃草稿");
  checkSource(script.revision.source);
  const interpreter = executableOf(script, candidates);
  if (!interpreter) throw new Error("请在脚本详情中选择解释器");
  const profile = selectedProfile(script);
  const { cwd, outputs, args } = prepareProfile(profile, script.language);
  return {
    script,
    profile,
    origin,
    outputs,
    request: {
      language: script.language,
      fileName: script.fileName,
      interpreter: localPath("解释器", interpreter),
      source: script.revision.source,
      args,
      cwd: cwd || undefined,
      timeoutMs: profile.timeoutSeconds * 1000,
      stdin: profile.stdin || undefined,
    },
  };
}
export function prepareProfile(
  profile: RunProfile,
  language: LibraryScript["language"],
) {
  const cwd = profile.cwd.trim();
  if (cwd) localPath("工作目录", cwd);
  if (
    !Number.isInteger(profile.timeoutSeconds) ||
    profile.timeoutSeconds < 1 ||
    profile.timeoutSeconds > 1800
  )
    throw new Error("超时时间应为 1 至 1800 秒的整数");
  if (profile.outputs.length > 20)
    throw new Error("每个方案最多跟踪 20 个产物路径");
  const outputs = profile.outputs.map((raw) => {
    const path = raw.trim();
    if (!path) throw new Error("请填写产物路径或移除空行");
    if (!isAbsolutePath(path) && !cwd)
      throw new Error("请为相对产物路径设置工作目录");
    return normalizePath(
      localPath("产物", isAbsolutePath(path) ? path : joinPath(cwd, path)),
    );
  });
  const args = argumentsOf(profile.fields);
  if (language === "batch" && args.some((arg) => /[\p{Cc}"%!&|<>^]/u.test(arg)))
    throw new Error("批处理参数含 cmd 特殊字符，请改用标准输入");
  if (new TextEncoder().encode(profile.stdin).length > 256 * 1024)
    throw new Error("标准输入超过 256 KiB");
  return { cwd, outputs: distinctOutputs(outputs), args };
}
/** 按本机路径身份去重，保留方案中首个路径的大小写和顺序。 */
export function distinctOutputs(paths: readonly string[]) {
  const unique = new Map<string, string>();
  for (const path of paths) {
    const key = pathKey(path);
    if (!unique.has(key)) unique.set(key, path);
  }
  return [...unique.values()];
}
export const liveOutputLimit = 128 * 1024;
export const maxHistory = 100;
const savedOutputLimit = 12 * 1024;
export function appendOutput(previous: string, text: string) {
  return previous.length >= liveOutputLimit
    ? previous
    : (previous + text)
        .slice(0, liveOutputLimit)
        .replace(/[\uD800-\uDBFF]$/, "");
}
/** 只收录用户已经在方案里声明、结束后仍存在的本地文件。 */
async function availableOutputs(
  paths: readonly string[],
  files: Pick<DocumentFileHost, "stat">,
  signal: AbortSignal,
) {
  if (!paths.length || signal.aborted) return [];
  // 进程已退出。慢磁盘不能拖住停止和退出，整批只等两秒，保留已核实的结果。
  return new Promise<string[]>((resolve) => {
    const found = new Set<string>();
    const timer = setTimeout(finish, 2000);
    let isDone = false;
    function finish() {
      if (isDone) return;
      isDone = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve(paths.filter((path) => found.has(path)));
    }
    signal.addEventListener("abort", finish, { once: true });
    void Promise.allSettled(
      paths.map(async (path) => {
        if (isDone) return;
        const file = await files.stat(path);
        if (!isDone && !file.directory) found.add(path);
      }),
    ).then(finish);
  });
}
export async function execute(
  launch: Launch,
  runtime: ScriptHost,
  files: Pick<DocumentFileHost, "stat">,
  signal: AbortSignal,
  onOutput: (event: ScriptOutput) => void,
): Promise<ScriptRun> {
  const startedAt = Date.now();
  let result: ScriptRunResult;
  try {
    result = await runtime.run(launch.request, signal, onOutput);
  } catch (error) {
    result = {
      ok: false,
      code: -1,
      stdout: "",
      stderr: describeUnknownError(error),
      failure: signal.aborted ? "cancelled" : "spawn",
      durationMs: Date.now() - startedAt,
      truncated: false,
    };
  }
  const status =
    result.failure === "cancelled"
      ? "stopped"
      : result.failure === "timeout"
        ? "timeout"
        : result.ok
          ? "success"
          : "error";
  return {
    id: newId(),
    scriptId: launch.script.id,
    name: launch.script.name,
    fileName: launch.script.fileName,
    startedAt,
    durationMs: Math.max(0, Math.round(result.durationMs)),
    version: launch.script.revision.number,
    profile: launch.profile.name,
    origin: launch.origin,
    interpreter: launch.request.interpreter,
    cwd: launch.request.cwd ?? "",
    status,
    exitCode: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    truncated: result.truncated,
    artifacts:
      status === "success"
        ? await availableOutputs(launch.outputs, files, signal)
        : [],
  };
}
export function forHistory(run: ScriptRun): ScriptRun {
  const limited = (value: string) =>
    value.length <= savedOutputLimit
      ? value
      : value.slice(0, savedOutputLimit / 2).replace(/[\uD800-\uDBFF]$/, "") +
        "\n… 中间部分已省略 …\n" +
        value.slice(-savedOutputLimit / 2).replace(/^[\uDC00-\uDFFF]/, "");
  return {
    ...run,
    stdout: limited(run.stdout),
    stderr: limited(run.stderr),
    truncated:
      run.truncated ||
      run.stdout.length > savedOutputLimit ||
      run.stderr.length > savedOutputLimit,
  };
}
