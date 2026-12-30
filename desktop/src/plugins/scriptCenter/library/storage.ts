import { countRun } from "../runs/statistics.ts";
import { baseTiles, removeBlankRows } from "../overview/layout.ts";

import { asRecord } from "../../../shared/valueGuards.ts";
import type {
  DailyTotal,
  Library,
  LibraryView,
  LibraryScript,
  RunProfile,
  ScriptRun,
  Revision,
  Tile,
} from "../types.ts";
import {
  checkSource,
  cleanName,
  emptyView,
  languageKeys,
  selectedProfile,
  validateFile,
} from "./model.ts";

const text = (value: unknown): value is string => typeof value === "string";
const integer = (n: unknown): n is number => Number.isSafeInteger(n);
const id = (value: unknown): value is string =>
  text(value) &&
  value.length > 0 &&
  value.length < 128 &&
  /^[a-z0-9_-]+$/i.test(value);
const folderId = (value: unknown) => value === null || id(value);
const list = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(text);
// Array.isArray 的类型守卫会把只读数组收窄为不受检查的可变数组，保留字段的元素约束。
const arrayField = (value: unknown): boolean => Array.isArray(value);
const distinct = (items: readonly string[]) =>
  new Set(items).size === items.length;
function validProfile(p: RunProfile) {
  return (
    id(p.id) &&
    text(p.name) &&
    cleanName(p.name) === p.name &&
    text(p.cwd) &&
    text(p.stdin) &&
    integer(p.timeoutSeconds) &&
    p.timeoutSeconds >= 1 &&
    p.timeoutSeconds <= 1800 &&
    arrayField(p.fields) &&
    p.fields.every(
      (f) =>
        text(f.label) &&
        text(f.option) &&
        text(f.value) &&
        ["text", "file", "directory", "flag"].includes(f.kind) &&
        typeof f.enabled === "boolean",
    )
  );
}
function validRevision(r: Revision) {
  if (
    !integer(r.number) ||
    r.number < 1 ||
    !integer(r.savedAt) ||
    !Number.isFinite(new Date(r.savedAt).getTime()) ||
    !text(r.note) ||
    !text(r.source)
  )
    return false;
  checkSource(r.source);
  return true;
}
function validScript(s: LibraryScript) {
  if (
    !id(s.id) ||
    !text(s.name) ||
    cleanName(s.name) !== s.name ||
    !folderId(s.folderId) ||
    !languageKeys.includes(s.language) ||
    !text(s.fileName) ||
    validateFile(s.fileName, s.language) !== s.fileName ||
    !text(s.description) ||
    (s.isTranscoded !== undefined && typeof s.isTranscoded !== "boolean") ||
    !text(s.interpreter) ||
    typeof s.favorite !== "boolean" ||
    typeof s.pinned !== "boolean" ||
    !arrayField(s.profiles) ||
    !s.profiles.every(validProfile) ||
    !distinct(s.profiles.map((p) => p.id)) ||
    !validRevision(s.revision) ||
    !arrayField(s.previous) ||
    !s.previous.every(validRevision) ||
    (s.draftBeforeAssistant !== undefined && !text(s.draftBeforeAssistant)) ||
    (s.draft !== undefined && !text(s.draft))
  )
    return false;
  selectedProfile(s);
  return true;
}
// 先索引父节点，遇到已经验证的目录就停止。多份脚本共享一条路径时只走一次。
function checkLocations(data: Library, depthLimit: number) {
  const parents = new Map(data.folders.map((f) => [f.id, f.parentId]));
  const depth = new Map<string, number>();
  const names = new Set<string>();
  function checkName(parent: string | null, name: string) {
    const key = (parent ?? "") + ":" + name.toLowerCase();
    if (names.has(key)) throw new Error("同一位置存在重名项目");
    names.add(key);
  }
  for (const folder of data.folders) {
    checkName(folder.parentId, folder.name);
    const visiting = new Set<string>();
    let current: string | null = folder.id;
    while (current !== null && !depth.has(current)) {
      if (visiting.has(current)) throw new Error("文件夹不能移入自身或子目录");
      visiting.add(current);
      const parent: string | null | undefined = parents.get(current);
      if (parent === undefined) throw new Error("文件夹已不存在");
      current = parent;
    }
    let level = (current === null ? 0 : depth.get(current)!) + visiting.size;
    if (level > depthLimit) throw new Error("目录层级过深");
    for (const id of visiting) depth.set(id, level--);
  }
  names.clear();
  for (const script of data.scripts) {
    checkName(script.folderId, script.name);
    if (script.folderId !== null && !parents.has(script.folderId))
      throw new Error("文件夹已不存在");
  }
}

/** 无效或不认识的版本不可当作空数据，否则用户下一个点击就会覆盖原件。 */
export function validateLibrary(
  input: unknown,
  depthLimit = Infinity,
): Library {
  const data = input as Library;
  if (
    data.schema !== 1 ||
    !arrayField(data.folders) ||
    !arrayField(data.scripts) ||
    !data.folders.every(
      (f) =>
        id(f.id) &&
        text(f.name) &&
        cleanName(f.name) === f.name &&
        folderId(f.parentId),
    ) ||
    !data.scripts.every(validScript) ||
    !distinct([...data.folders, ...data.scripts].map((item) => item.id))
  )
    throw new Error("脚本库格式不完整或版本不兼容");
  checkLocations(data, depthLimit);
  // 旧版参数方案可能包含手填文件路径。仅读取时不改写磁盘，下次编辑或导出不再携带它们。
  const hasOutputs = (profile: RunProfile) => "outputs" in profile;
  const legacy = (script: LibraryScript) => script.profiles.some(hasOutputs);
  if (!data.scripts.some(legacy)) return data;
  return {
    ...data,
    scripts: data.scripts.map((script) =>
      legacy(script)
        ? {
            ...script,
            profiles: script.profiles.map((p) => withoutField(p, "outputs")),
          }
        : script,
    ),
  };
}
function withoutField<T extends object>(
  value: T,
  key: "outputs" | "artifacts",
): T {
  if (!(key in value)) return value;
  const current = { ...value };
  Reflect.deleteProperty(current, key);
  return current;
}
const isRetired = ({ key }: { key: string }) => key === "artifacts";
function validTile(t: Tile) {
  return (
    text(t.key) &&
    (isRetired(t) ||
      ["trend", "quick", "recent", "failures"].includes(t.key) ||
      (t.key.startsWith("script:") && id(t.key.slice(7)))) &&
    integer(t.x) &&
    integer(t.y) &&
    integer(t.width) &&
    integer(t.height) &&
    t.x >= 0 &&
    t.x + t.width <= 48 &&
    t.width >= 10 &&
    t.y >= 0 &&
    t.height >= 116 &&
    t.height <= 1600 &&
    t.y <= 10000000 &&
    typeof t.folded === "boolean"
  );
}
export function parseView(raw: string | null): LibraryView {
  if (raw === null) return emptyView();
  const data = JSON.parse(raw) as LibraryView;
  if (
    data.schema !== 1 ||
    !list(data.expanded) ||
    !arrayField(data.layouts) ||
    !folderId(data.layoutId) ||
    !data.layouts.every(
      (l) =>
        id(l.id) &&
        text(l.name) &&
        cleanName(l.name) === l.name &&
        arrayField(l.tiles) &&
        l.tiles.length > 0 &&
        l.tiles.every(validTile) &&
        distinct(l.tiles.map((t) => t.key)),
    ) ||
    !distinct(data.layouts.map((p) => p.id)) ||
    (data.layoutId !== null &&
      !data.layouts.some((p) => p.id === data.layoutId))
  )
    throw new Error("概览方案格式不完整或版本不兼容");
  return {
    ...data,
    layouts: data.layouts.map((layout) => {
      if (!layout.tiles.some(isRetired)) return layout;
      const tiles = layout.tiles.filter((tile) => !isRetired(tile));
      return {
        ...layout,
        tiles: tiles.length ? removeBlankRows(tiles) : baseTiles(),
      };
    }),
  };
}
export function parseRuns(
  raw: string | null,
): Pick<PersistentData, "runs" | "daily"> {
  if (raw === null) return { runs: [], daily: [] };
  const data = asRecord(JSON.parse(raw));
  if (
    !data ||
    data.schema !== 1 ||
    !Array.isArray(data.runs) ||
    !data.runs.every(
      (run: ScriptRun) =>
        id(run.id) &&
        id(run.scriptId) &&
        text(run.name) &&
        text(run.fileName) &&
        integer(run.startedAt) &&
        integer(run.durationMs) &&
        run.durationMs >= 0 &&
        Number.isFinite(new Date(run.startedAt).getTime()) &&
        integer(run.version) &&
        text(run.profile) &&
        ["overview", "detail"].includes(run.origin) &&
        text(run.interpreter) &&
        text(run.cwd) &&
        ["success", "error", "stopped", "timeout"].includes(run.status) &&
        integer(run.exitCode) &&
        text(run.stdout) &&
        text(run.stderr) &&
        typeof run.truncated === "boolean",
    )
  )
    throw new Error("运行记录格式不完整或版本不兼容");
  const runs = (data.runs as ScriptRun[]).map((run) =>
    withoutField(run, "artifacts"),
  );
  if (data.daily === undefined)
    return {
      runs,
      daily: runs.reduce<readonly DailyTotal[]>(
        (days, r) => countRun(days, r),
        [],
      ),
    };
  if (
    !Array.isArray(data.daily) ||
    !data.daily.every(
      (r: DailyTotal) =>
        id(r.scriptId) &&
        integer(r.day) &&
        integer(r.count) &&
        integer(r.completed) &&
        integer(r.succeeded) &&
        integer(r.durationMs) &&
        r.count >= r.completed &&
        r.completed >= r.succeeded &&
        r.succeeded >= 0 &&
        r.durationMs >= 0,
    )
  )
    throw new Error("运行统计格式不完整或版本不兼容");
  return { runs, daily: data.daily as DailyTotal[] };
}
export interface PersistentData {
  readonly library: Library;
  readonly view: LibraryView;
  readonly runs: readonly ScriptRun[];
  readonly daily: readonly DailyTotal[];
}
