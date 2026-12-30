import { asRecord } from "../../../shared/valueGuards.ts";
import type { Library, LibraryScript, Revision, RunProfile } from "../types.ts";
import { addFolder, availableName, newId } from "./model.ts";
import { validateLibrary } from "./storage.ts";

// 文件选择器接受外部文件。在读取整个文件和渲染目录前限制单个输入的开销。
export const maxRecoveryMiB = 128;
const maxRecoveryDepth = 512;

// 只合并脚本，保留参数方案里的路径，但不恢复指定的解释器和运行记录。
// 导入新副本，不改变已有脚本身份、常用区和运行授权。
export function parseBackup(text: string): Library {
  try {
    const json = asRecord(JSON.parse(text));
    if (!json || json.schema !== 1) throw Error();
    const library = validateLibrary(json.library, maxRecoveryDepth);
    for (const s of library.scripts) {
      let number = s.revision.number;
      if (s.previous.length > 15 || number === Number.MAX_SAFE_INTEGER)
        throw Error();
      for (const entry of s.previous) {
        if (entry.number >= number) throw Error();
        number = entry.number;
      }
    }
    return library;
  } catch {
    throw new Error(
      "无法读取脚本库副本，请确认这是脚本中心导出的完整 JSON 文件",
    );
  }
}

export function recoveryName(library: Library) {
  return availableName(library, "folder", null, "找回的脚本");
}

// 不把备份中意外夹带的嵌套字段带回本地存储。
function copyRevision({ number, savedAt, source, note }: Revision): Revision {
  return { number, savedAt, source, note };
}
function copyProfile(p: RunProfile): RunProfile {
  return {
    id: p.id,
    name: p.name,
    cwd: p.cwd,
    timeoutSeconds: p.timeoutSeconds,
    stdin: p.stdin,
    outputs: p.outputs,
    fields: p.fields.map(({ label, kind, option, value, enabled }) => ({
      label,
      kind,
      option,
      value,
      enabled,
    })),
  };
}

export function restoreCopies(
  library: Library,
  backup: Library,
  selected: ReadonlySet<string>,
  name: string,
) {
  const scripts = backup.scripts.filter((item) => selected.has(item.id));
  if (scripts.length !== selected.size || !scripts.length)
    throw new Error("请至少选择一份脚本");
  const parent = new Map(backup.folders.map((f) => [f.id, f.parentId]));
  const needed = new Map<string, string>();
  for (const script of scripts) {
    let id = script.folderId;
    while (id !== null && !needed.has(id)) {
      needed.set(id, newId());
      id = parent.get(id) ?? null;
    }
  }
  const root = addFolder(library, null, name);
  const rootId = root.folders.at(-1)!.id;
  function folder(id: string | null) {
    return id === null ? rootId : needed.get(id)!;
  }
  const result: Library = {
    ...root,
    folders: [
      ...root.folders,
      ...backup.folders
        .filter((f) => needed.has(f.id))
        .map((f) => ({
          id: folder(f.id),
          name: f.name,
          parentId: folder(f.parentId),
        })),
    ],
    scripts: [
      ...root.scripts,
      ...scripts.map((s): LibraryScript => ({
        id: newId(),
        name: s.name,
        fileName: s.fileName,
        folderId: folder(s.folderId),
        description: s.description,
        isTranscoded: s.isTranscoded,
        language: s.language,
        revision: copyRevision(s.revision),
        previous: s.previous.map(copyRevision),
        draft: s.draft,
        draftBeforeAssistant: s.draftBeforeAssistant,
        profiles: s.profiles.map(copyProfile),
        profileId: s.profileId,
        favorite: false,
        pinned: false,
        interpreter: "",
      })),
    ],
  };
  return result;
}
