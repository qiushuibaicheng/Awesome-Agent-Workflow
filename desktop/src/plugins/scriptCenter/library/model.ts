import type { ScriptLanguage } from "../../host/types.ts";
import type {
  Folder,
  ItemKind,
  Library,
  LibraryScript,
  LibraryView,
  RunProfile,
} from "../types.ts";

export const languages: Record<
  ScriptLanguage,
  { label: string; extensions: readonly string[]; starter: string }
> = {
  python: {
    label: "Python",
    extensions: ["py"],
    starter: 'print("你好，AAW！")\n',
  },
  node: {
    label: "Node.js",
    extensions: ["js", "mjs", "cjs"],
    starter: 'console.log("你好，AAW！");\n',
  },
  powershell: {
    label: "PowerShell",
    extensions: ["ps1"],
    starter: 'Write-Output "你好，AAW！"\n',
  },
  batch: {
    label: "Windows CMD",
    extensions: ["bat", "cmd"],
    starter: "@echo off\r\necho Hello, AAW!\r\n",
  },
  shell: {
    label: "Shell",
    extensions: ["sh", "bash"],
    starter: "printf '%s\\n' '你好，AAW！'\n",
  },
};
export const languageKeys = Object.keys(languages) as ScriptLanguage[];
export const maxSourceBytes = 256 * 1024;
export const emptyLibrary = (): Library => ({
  schema: 1,
  folders: [],
  scripts: [],
});
export const emptyView = (): LibraryView => ({
  schema: 1,
  layouts: [],
  layoutId: null,
  expanded: [],
});
export const newId = () => crypto.randomUUID();
export function fileLanguage(name: string) {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  const extension = name.slice(dot + 1).toLowerCase();
  return languageKeys.find(
    (lang) => extension && languages[lang].extensions.includes(extension),
  );
}
export function newProfile(): RunProfile {
  return {
    id: newId(),
    name: "默认方案",
    fields: [],
    cwd: "",
    timeoutSeconds: 60,
    stdin: "",
    outputs: [],
  };
}
export function selectedProfile(s: LibraryScript): RunProfile {
  const current = s.profiles.find((p) => p.id === s.profileId);
  if (!current) throw new Error("找不到所选的参数方案");
  return current;
}
export function requireScript(library: Library, id: string): LibraryScript {
  const script = library.scripts.find((item) => item.id === id);
  if (!script) throw new Error("脚本已不存在");
  return script;
}
// UI 的 maxlength 以 UTF-16 计数。截短时给扩展名/编号留空间，不能切开一个字符。
export function limitName(value: string, suffix = "") {
  const prefix = value.normalize("NFC").slice(0, 96 - suffix.length);
  return prefix.replace(/[\ud800-\udbff]$/u, "") + suffix;
}
export function defaultFileName(name: string, language: ScriptLanguage) {
  const base = (name.trim() || "script").replace(/[\s<>:"/\\|?*]+/g, "_");
  return limitName(base, "." + languages[language].extensions[0]);
}
export function cleanName(value: string) {
  const name = value.trim().normalize("NFC");
  if (
    !name ||
    name === "." ||
    name === ".." ||
    /[\\/\ud800-\udfff]/u.test(name) ||
    Array.from(name).some((ch) => ch.charCodeAt(0) < 32)
  )
    throw new Error("请填写有效名称，不能包含斜杠或控制字符");
  if (name.length > 96) throw new Error("名称请控制在 96 个字符以内");
  return name;
}
export function validateFile(fileName: string, language: ScriptLanguage) {
  const name = cleanName(fileName);
  if (/[<>:"|?*]/.test(name) || fileLanguage(name) !== language)
    throw new Error(
      `请填写正确的 ${languages[language].label} 文件名，例如 script.${languages[language].extensions[0]}`,
    );
  return name;
}
export function checkSource(source: string) {
  if (!source.trim() || source.includes("\0"))
    throw new Error("脚本内容为空或包含二进制数据");
  // 每个 UTF-16 码元转成 UTF-8 占 1 至 3 字节，代理对共 4 字节。小脚本及其历史无需逐版分配字节数组。
  if (source.length * 3 <= maxSourceBytes) return;
  if (
    source.length > maxSourceBytes ||
    new TextEncoder().encode(source).byteLength > maxSourceBytes
  )
    throw new Error("脚本不能超过 256 KiB");
}
// 脚本库采用不可变快照。搜索和画布同一帧可能解析数百个路径，目录不变就共用索引。
const directoryIndex = new WeakMap<
  readonly Folder[],
  ReadonlyMap<string, Folder>
>();
export function folderPath(
  folders: readonly Folder[],
  id: string | null,
): string[] {
  if (id === null) return [];
  let index = directoryIndex.get(folders);
  if (!index) {
    index = new Map(folders.map((f) => [f.id, f]));
    directoryIndex.set(folders, index);
  }
  const result: string[] = [];
  const visited = new Set<string>();
  while (id !== null) {
    if (visited.has(id)) throw new Error("文件夹不能移入自身或子目录");
    visited.add(id);
    const folder: Folder | undefined = index.get(id);
    if (!folder) throw new Error("文件夹已不存在");
    result.push(folder.name);
    id = folder.parentId;
  }
  return result.reverse();
}
function nameTaken(
  lib: Library,
  kind: ItemKind,
  parent: string | null,
  name: string,
  except?: string,
) {
  const taken = (s: { id: string; name: string }) =>
    s.id !== except &&
    s.name.trim().normalize("NFC").toLowerCase() === name.toLowerCase();
  return kind === "folder"
    ? lib.folders.some((f) => f.parentId === parent && taken(f))
    : lib.scripts.some((s) => s.folderId === parent && taken(s));
}
export function availableName(
  lib: Library,
  kind: ItemKind,
  parent: string | null,
  raw: string,
) {
  const name = cleanName(raw);
  let candidate = name;
  for (let n = 2; nameTaken(lib, kind, parent, candidate); n++)
    candidate = limitName(name, ` (${n})`);
  return candidate;
}
function acceptName(
  lib: Library,
  kind: ItemKind,
  parent: string | null,
  raw: string,
  id?: string,
) {
  const name = cleanName(raw);
  folderPath(lib.folders, parent);
  if (nameTaken(lib, kind, parent, name, id))
    throw new Error(
      kind === "folder" ? "这里已有同名文件夹" : "这里已有同名脚本",
    );
  return name;
}
export function addFolder(
  lib: Library,
  parentId: string | null,
  name: string,
): Library {
  const folder = {
    id: newId(),
    parentId,
    name: acceptName(lib, "folder", parentId, name),
  };
  return { ...lib, folders: [...lib.folders, folder] };
}
export function updateScript(
  lib: Library,
  id: string,
  edit: (s: LibraryScript) => LibraryScript,
): Library {
  const prior = requireScript(lib, id);
  let next = edit(prior);
  if (next.id !== id) throw new Error("脚本标识不能更改");
  if (next === prior) return lib;
  if (prior.folderId !== next.folderId || prior.name !== next.name)
    next = {
      ...next,
      name: acceptName(lib, "script", next.folderId, next.name, id),
    };
  return { ...lib, scripts: lib.scripts.map((s) => (s === prior ? next : s)) };
}
export interface NewScript {
  name: string;
  fileName: string;
  language: ScriptLanguage;
  folderId: string | null;
  source: string;
  description?: string;
  note?: string;
  isTranscoded?: boolean;
  cwd?: string;
}
export function addScript(lib: Library, data: NewScript): Library {
  checkSource(data.source);
  const name = acceptName(lib, "script", data.folderId, data.name);
  const profile = { ...newProfile(), cwd: data.cwd ?? "" };
  const script: LibraryScript = {
    id: newId(),
    name,
    folderId: data.folderId,
    description: data.description?.trim() ?? "",
    isTranscoded: data.isTranscoded || undefined,
    fileName: validateFile(data.fileName, data.language),
    language: data.language,
    interpreter: "",
    profiles: [profile],
    profileId: profile.id,
    favorite: false,
    pinned: lib.scripts.filter((s) => s.pinned).length < 5,
    revision: {
      number: 1,
      savedAt: Date.now(),
      source: data.source,
      note: data.note ?? "创建脚本",
    },
    previous: [],
  };
  return { ...lib, scripts: [...lib.scripts, script] };
}
export function duplicateScript(lib: Library, id: string): Library {
  const s = requireScript(lib, id);
  const name = availableName(
    lib,
    "script",
    s.folderId,
    limitName(s.name, " 副本"),
  );
  const script: LibraryScript = {
    ...s,
    draftBeforeAssistant: undefined,
    id: newId(),
    name,
    favorite: false,
    pinned: false,
    revision: {
      ...s.revision,
      number: 1,
      savedAt: Date.now(),
      note: "复制自 " + s.name,
    },
    previous: [],
  };
  return { ...lib, scripts: [...lib.scripts, script] };
}
export function saveRevision(
  s: LibraryScript,
  source: string,
  note: string,
): LibraryScript {
  checkSource(source);
  if (source === s.revision.source) return s;
  const revision = {
    number: s.revision.number + 1,
    savedAt: Date.now(),
    source,
    note: note.trim() || "修改脚本",
  };
  return {
    ...s,
    revision,
    draft: undefined,
    draftBeforeAssistant: undefined,
    previous: [s.revision, ...s.previous].slice(0, 15),
  };
}
export function restoreRevision(
  s: LibraryScript,
  number: number,
): LibraryScript {
  const previous = s.previous.find((v) => v.number === number);
  if (!previous) throw new Error("找不到这个版本");
  if (previous.source === s.revision.source)
    throw new Error("源码与当前版本相同，无需恢复。草稿会保留。");
  return saveRevision(s, previous.source, "恢复自 v" + number);
}
export function applyProposal(
  script: LibraryScript,
  source: string,
): LibraryScript {
  checkSource(source);
  const current = script.draft ?? script.revision.source;
  if (current === source) return script;
  return {
    ...script,
    draft: source === script.revision.source ? undefined : source,
    // 连续采纳多轮建议时，仍保留用户原来的本机草稿直到保存版本。
    draftBeforeAssistant: script.draftBeforeAssistant ?? script.draft,
  };
}
export function discardDraft(script: LibraryScript): LibraryScript {
  return {
    ...script,
    draft: script.draftBeforeAssistant,
    draftBeforeAssistant: undefined,
  };
}
export function moveItem(
  lib: Library,
  kind: ItemKind,
  id: string,
  destination: string | null,
): Library {
  if (kind === "script")
    return updateScript(lib, id, (s) =>
      s.folderId === destination ? s : { ...s, folderId: destination },
    );
  const current = lib.folders.find((f) => f.id === id);
  if (!current) throw new Error("文件夹已不存在");
  if (current.parentId === destination) return lib;
  acceptName(lib, "folder", destination, current.name, id);
  const folders = lib.folders.map((f) =>
    f === current ? { ...f, parentId: destination } : f,
  );
  folderPath(folders, id);
  return { ...lib, folders };
}
export function renameItem(
  lib: Library,
  kind: ItemKind,
  id: string,
  raw: string,
): Library {
  const name = cleanName(raw);
  if (kind === "script") return updateScript(lib, id, (s) => ({ ...s, name }));
  const folder = lib.folders.find((f) => f.id === id);
  if (!folder) throw new Error("文件夹已不存在");
  acceptName(lib, kind, folder.parentId, name, id);
  return {
    ...lib,
    folders: lib.folders.map((f) => (f === folder ? { ...f, name } : f)),
  };
}
export function removeItem(lib: Library, kind: ItemKind, id: string): Library {
  if (kind === "folder") {
    if (
      lib.scripts.some((s) => s.folderId === id) ||
      lib.folders.some((f) => f.parentId === id)
    )
      throw new Error("请先移出文件夹里的脚本和子文件夹");
    return { ...lib, folders: lib.folders.filter((f) => f.id !== id) };
  }
  return { ...lib, scripts: lib.scripts.filter((s) => s.id !== id) };
}
