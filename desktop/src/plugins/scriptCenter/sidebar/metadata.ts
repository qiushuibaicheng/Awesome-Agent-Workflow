import type { Library } from "../types.ts";
import type { SidebarScript } from "./tree.ts";

function matches(row: SidebarScript, item: SidebarScript) {
  return (
    row.id === item.id &&
    row.name === item.name &&
    row.folderId === item.folderId &&
    row.language === item.language &&
    row.fileName === item.fileName &&
    row.favorite === item.favorite &&
    row.pinned === item.pinned
  );
}

/** 文件树只看元数据。编辑正文、参数、解释器或新增版本都不应让树中每个文件重新渲染。 */
export function createTreeSelector() {
  let previous: readonly SidebarScript[] = [];
  let previousScripts: Library["scripts"] = [];
  const cache = new WeakMap<Library["scripts"], readonly SidebarScript[]>();
  return ({
    library: { scripts },
  }: {
    library: Library;
  }): readonly SidebarScript[] => {
    const cached = cache.get(scripts);
    if (cached) return cached;
    if (
      scripts.length !== previous.length ||
      scripts.some(
        (s, i) => s !== previousScripts[i] && !matches(previous[i]!, s),
      )
    ) {
      // 只替换变更行，让现存树行在移动或切换收藏后仍能复用。
      const byId = new Map(previous.map((row) => [row.id, row]));
      previous = scripts.map((item, i) => {
        if (item === previousScripts[i]) return previous[i]!;
        const old = byId.get(item.id);
        if (old && matches(old, item)) return old;
        const { id, name, fileName, folderId, language, favorite, pinned } =
          item;
        return { id, name, fileName, folderId, language, favorite, pinned };
      });
    }
    previousScripts = scripts;
    cache.set(scripts, previous);
    return previous;
  };
}
