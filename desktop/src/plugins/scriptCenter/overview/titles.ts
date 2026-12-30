import { folderPath } from "../library/model.ts";
import type { Library } from "../types.ts";

/** 同一张概览可能从不同目录收集同名脚本，只有重名时才增加目录信息。 */
export function scriptTitles(library: Library): ReadonlyMap<string, string> {
  const names = new Set<string>();
  const shared = new Set<string>();
  for (const script of library.scripts) {
    const key = script.name.toLowerCase();
    if (names.has(key)) shared.add(key);
    names.add(key);
  }
  const titles = new Map<string, string>();
  for (const script of library.scripts) {
    const path = shared.has(script.name.toLowerCase())
      ? folderPath(library.folders, script.folderId).join(" / ") || "我的脚本"
      : "";
    titles.set(script.id, path ? script.name + " · " + path : script.name);
  }
  return titles;
}
