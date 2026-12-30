import type { HostStorage, ScriptStorageHost } from "../../host/types.ts";
import type { LibraryScript, ScriptRun } from "../types.ts";
import { describeUnknownError } from "../../../shared/errors.ts";
import { asRecord } from "../../../shared/valueGuards.ts";
import { emptyLibrary } from "./model.ts";
import {
  parseRuns,
  parseView,
  validateLibrary,
  type PersistentData,
} from "./storage.ts";
type Snapshot = Awaited<ReturnType<ScriptStorageHost["load"]>>;
type Changes = Record<string, string | null>;
const scriptKey = (id: string) => "script/" + id;
const versionsKey = (id: string) => "versions/" + id;

/** 网页预览没有本机数据库。按登录身份隔离，整包原子替换，避免配额异常留下半份文件。 */
export function previewStorage(
  storage: Pick<HostStorage, "getItem" | "setItem">,
): ScriptStorageHost {
  const key = (owner: string) =>
    "aaw-desktop/script-center-preview.v1/" + encodeURIComponent(owner);
  function read(owner: string): Snapshot {
    const raw = storage.getItem(key(owner));
    if (raw === null) return { revision: 0, entries: {} };
    const obj = asRecord(JSON.parse(raw));
    const entries = asRecord(obj?.entries);
    if (
      !obj ||
      typeof obj.revision !== "number" ||
      !Number.isSafeInteger(obj.revision) ||
      obj.revision < 0 ||
      !entries ||
      Object.values(entries).some((value) => typeof value !== "string")
    )
      throw new Error("网页脚本库格式不完整");
    return {
      revision: obj.revision,
      entries: entries as Record<string, string>,
    };
  }
  return {
    load: (owner) => Promise.resolve().then(() => read(owner)),
    save: async (owner, expected, changes) => {
      function save() {
        const current = read(owner);
        if (current.revision !== expected)
          return { revision: current.revision, conflict: true };
        const entries = { ...current.entries };
        for (const [name, value] of Object.entries(changes)) {
          if (value === null) delete entries[name];
          else entries[name] = value;
        }
        const revision = expected + 1;
        storage.setItem(key(owner), JSON.stringify({ revision, entries }));
        return { revision, conflict: false };
      }
      if (typeof navigator !== "undefined" && navigator.locks)
        return navigator.locks.request(key(owner), save);
      return save();
    },
  };
}

function decodeLibrary(entries: Snapshot["entries"], inline: Set<string>) {
  const keys = Object.keys(entries);
  const records = keys.filter((k) => k.startsWith("script/"));
  const archives = new Set(keys.filter((k) => k.startsWith("versions/")));
  if (entries.index === undefined) {
    if (records.length || archives.size) throw new Error("找不到脚本索引");
    return emptyLibrary();
  }
  const index = asRecord(JSON.parse(entries.index));
  if (
    !index ||
    index.schema !== 1 ||
    !Array.isArray(index.ids) ||
    records.length !== index.ids.length
  )
    throw new Error("脚本索引格式不兼容或存在缺失项");
  const scripts = index.ids.map((id: unknown) => {
    if (typeof id !== "string") throw new Error("无效的脚本标识");
    const raw = entries[scriptKey(id)];
    if (!raw) throw new Error("找不到索引中的脚本");
    const record = asRecord(JSON.parse(raw));
    if (!record || record.id !== id) throw new Error("脚本与索引不一致");
    const key = versionsKey(id);
    if (archives.delete(key)) {
      const archive = asRecord(JSON.parse(entries[key]!));
      if (
        !archive ||
        archive.id !== id ||
        !Array.isArray(archive.previous) ||
        !archive.previous.length ||
        archive.previous.length !== record.previousCount ||
        archive.head !== asRecord(record.revision)?.number ||
        record.previous !== undefined
      )
        throw new Error("脚本与历史版本不一致");
      const current = { ...record };
      delete current.previousCount;
      return { ...current, previous: archive.previous };
    } else if (record.previousCount !== undefined) {
      throw new Error("缺少脚本历史版本");
    } else if (Array.isArray(record.previous) && record.previous.length) {
      // 旧数据随该脚本下次修改一起拆分。单纯打开不会写库或增加修订号。
      inline.add(id);
    }
    return record;
  });
  if (archives.size) throw new Error("存在无对应脚本的历史版本");
  return validateLibrary({ schema: 1, folders: index.folders, scripts });
}
export async function readCenter(storage: ScriptStorageHost, owner: string) {
  const { revision, entries } = await storage.load(owner);
  const inline = new Set<string>();
  const library = decodeLibrary(entries, inline);
  const view = parseView(entries.view ?? null);
  const ids = new Set(library.scripts.map((s) => s.id));
  if (
    view.layouts.some((l) =>
      l.tiles.some(
        (t) => t.key.startsWith("script:") && !ids.has(t.key.slice(7)),
      ),
    )
  )
    throw new Error("概览引用了不存在的脚本");
  const data: PersistentData = {
    library,
    view,
    ...parseRuns(entries.history ?? null),
  };
  return { revision, data, inline };
}

// 旧版 schema 1 在加载时要求这两个数组存在。仅写出空数组，兼容回退，不记录路径。
function scriptRecord(script: LibraryScript) {
  return {
    ...script,
    profiles: script.profiles.map((profile) => ({ ...profile, outputs: [] })),
  };
}
function runRecord(run: ScriptRun) {
  return { ...run, artifacts: [] };
}
export function serializeBackup({
  library,
  view,
  runs,
  daily,
}: PersistentData) {
  return JSON.stringify(
    {
      schema: 1,
      library: { ...library, scripts: library.scripts.map(scriptRecord) },
      view,
      runs: runs.map(runRecord),
      daily,
    },
    null,
    2,
  );
}

/** 索引记录顺序，源码单独存储。改名或输入草稿不重新序列化整个脚本库。 */
export function diffRecords(
  before: PersistentData,
  next: PersistentData,
  inline?: ReadonlySet<string>,
): Changes {
  const changes: Changes = {};
  if (next.library !== before.library) {
    const a = before.library,
      b = next.library;
    const ids = b.scripts.map((s) => s.id);
    const prior = new Map(a.scripts.map((s) => [s.id, s]));
    if (
      a.folders !== b.folders ||
      ids.length !== a.scripts.length ||
      ids.some((id, i) => a.scripts[i]?.id !== id)
    ) {
      changes.index = JSON.stringify({ schema: 1, folders: b.folders, ids });
    }
    for (const s of b.scripts) {
      const old = prior.get(s.id);
      prior.delete(s.id);
      if (old === s) continue;
      if (!s.previous.length) {
        changes[scriptKey(s.id)] = JSON.stringify(scriptRecord(s));
        if (old?.previous.length) changes[versionsKey(s.id)] = null;
        continue;
      }
      // 输入草稿和调整参数只传当前内容。保存新版本才在同一事务内换掉历史。
      changes[scriptKey(s.id)] = JSON.stringify({
        ...scriptRecord(s),
        previous: undefined,
        previousCount: s.previous.length,
      });
      if (
        old?.previous !== s.previous ||
        old.revision.number !== s.revision.number ||
        inline?.has(s.id)
      ) {
        changes[versionsKey(s.id)] = JSON.stringify({
          id: s.id,
          head: s.revision.number,
          previous: s.previous,
        });
      }
    }
    for (const [id, old] of prior) {
      changes[scriptKey(id)] = null;
      if (old.previous.length) changes[versionsKey(id)] = null;
    }
  }
  if (before.view !== next.view) changes.view = JSON.stringify(next.view);
  if (before.runs !== next.runs || before.daily !== next.daily)
    changes.history = JSON.stringify({
      schema: 1,
      runs: next.runs.map(runRecord),
      daily: next.daily,
    });
  return changes;
}

export interface SaveProblem {
  readonly message: string;
  readonly conflict: boolean;
}
export function createWriter(
  storage: ScriptStorageHost,
  owner: string,
  loaded: Awaited<ReturnType<typeof readCenter>>,
  onSave: (problem: SaveProblem | null, next: PersistentData) => void,
) {
  let { revision, data: saved } = loaded;
  const inline = new Set(loaded.inline);
  let pending: PersistentData | undefined,
    writing: Promise<void> | undefined,
    problem: SaveProblem | null = null;
  async function drain() {
    while (pending) {
      const next = pending;
      pending = undefined;
      if (problem?.conflict) {
        onSave(problem, next);
        continue;
      }
      try {
        const changes = diffRecords(saved, next, inline);
        if (Object.keys(changes).length) {
          const result = await storage.save(owner, revision, changes);
          if (result.conflict) {
            problem = {
              message:
                "另一窗口已更新脚本库。当前修改仍在此窗口，可先导出副本再重新加载。",
              conflict: true,
            };
            onSave(problem, next);
            continue;
          }
          revision = result.revision;
          if (inline.size)
            for (const key of Object.keys(changes)) {
              if (key.startsWith("script/"))
                inline.delete(key.slice("script/".length));
            }
        }
        saved = next;
        problem = null;
      } catch (error) {
        problem = { message: describeUnknownError(error), conflict: false };
      }
      onSave(problem, next);
    }
  }
  function start() {
    writing = Promise.resolve()
      .then(drain)
      .finally(() => {
        writing = undefined;
        if (pending) start();
      });
  }
  return {
    queue({ library, view, runs, daily }: PersistentData) {
      pending = { library, view, runs, daily };
      if (!writing) start();
    },
    get failure() {
      return problem;
    },
    async flush() {
      while (writing) await writing;
      if (problem) throw new Error(problem.message);
    },
  };
}
