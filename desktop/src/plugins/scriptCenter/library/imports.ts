import { parentPath, pathName } from "../../../shared/panelPaths.ts";
import { describeUnknownError } from "../../../shared/errors.ts";
import { checkScriptSize, scriptText, type ScriptText } from "./decoding.ts";
import type { Library } from "../types.ts";
import type { DocumentFileHost } from "../../host/types.ts";
import {
  addScript,
  availableName,
  fileLanguage,
  limitName,
  validateFile,
} from "./model.ts";
export interface IncomingScript extends ScriptText {
  readonly fileName: string;
  readonly cwd?: string;
}
function checkName(fileName: string) {
  const language = fileLanguage(fileName);
  if (!language)
    throw new Error("仅支持 Python、Node.js、PowerShell、批处理及 Shell 脚本");
  validateFile(fileName, language);
}
function importError(name: string, cause: unknown) {
  return new Error("「" + name + "」" + describeUnknownError(cause));
}
export async function readBrowserScript(file: File): Promise<IncomingScript> {
  try {
    checkName(file.name);
    checkScriptSize(file.size);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length !== file.size) throw new Error("文件已变化，请重新选择");
    return { fileName: file.name, ...scriptText(file.name, bytes) };
  } catch (cause) {
    throw importError(file.name, cause);
  }
}
async function readWholeFile(
  files: Pick<DocumentFileHost, "preview" | "textWindow">,
  path: string,
) {
  const chunk = await files.textWindow?.(path, {
    op: "read",
    offset: 0,
    navigation: true,
  });
  if (chunk) {
    checkScriptSize(chunk.bytes);
    if (chunk.dirty || chunk.edits.length)
      throw new Error("文件有未保存的修改，请在编辑器内保存后再导入");
    const binary = atob(chunk.content);
    if (chunk.offset !== 0 || binary.length !== chunk.bytes)
      throw new Error("文件未完整读取，请重新导入");
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  }
  const preview = await files.preview(path);
  checkScriptSize(preview.bytes);
  if (preview.kind !== "text")
    throw new Error("请选用不超过 256 KiB 的文本脚本");
  const content = new TextEncoder().encode(preview.content);
  if (content.length < preview.bytes)
    throw new Error("文件未完整读取，请重新导入");
  return content;
}
export async function readScriptFile(
  files: Pick<DocumentFileHost, "preview" | "textWindow">,
  path: string,
): Promise<IncomingScript> {
  const fileName = pathName(path);
  try {
    checkName(fileName);
    const raw = await readWholeFile(files, path);
    return { fileName, ...scriptText(fileName, raw), cwd: parentPath(path) };
  } catch (cause) {
    throw importError(fileName, cause);
  }
}
export function addImport(
  library: Library,
  file: IncomingScript,
  folderId: string | null,
) {
  const language = fileLanguage(file.fileName);
  if (!language) throw new Error("不支持此脚本类型");
  const name = availableName(
    library,
    "script",
    folderId,
    limitName(file.fileName.replace(/\.[^.]+$/, "")),
  );
  return addScript(library, {
    name,
    fileName: file.fileName,
    language,
    folderId,
    source: file.source.replace(/^\uFEFF/, ""),
    isTranscoded: !!file.conversion,
    note: file.conversion ? "转为 UTF-8 后导入副本" : "从本地文件导入副本",
    cwd: file.cwd,
  });
}
