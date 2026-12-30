import { languages } from "../library/model.ts";
import type { Folder, ItemKind, LibraryScript, Page } from "../types.ts";

export type SidebarFolder = Folder;
export type SidebarScript = Pick<
  LibraryScript,
  "id" | "name" | "fileName" | "folderId" | "language" | "favorite" | "pinned"
>;
export type NavigationPage = Exclude<Page, "script">;
export type Source = { readonly kind: ItemKind; readonly id: string };
export type SidebarAction =
  | { type: "nav"; page: NavigationPage }
  | { type: "backup" | "recover" }
  | { type: "open" | "edit" | "duplicate" | "export"; id: string }
  | {
      type: "create" | "generate" | "import" | "addFolder";
      folderId: string | null;
    }
  | ({ type: "rename" | "delete" } & Source)
  | ({ type: "move"; folderId?: string | null } & Source)
  | { type: "favorite" | "pin"; id: string; value: boolean };

export interface ScriptSidebarProps {
  readonly folders: readonly SidebarFolder[];
  readonly scripts: readonly SidebarScript[];
  readonly page: NavigationPage | "script";
  readonly selectedId: string | null;
  readonly runningId: string | null;
  readonly initialExpanded?: readonly string[];
  readonly onExpandedChange?: (ids: readonly string[]) => void;
  readonly onAction: (action: SidebarAction) => void;
}

// 收藏是指向原脚本的入口，不能作为真实父目录写入。
export const favoritesKey = ":favorites:";
export type LanguageFilter = SidebarScript["language"] | "all";
export const normalName = (name: string) =>
  name.trim().normalize("NFC").toLowerCase();

export interface Branch {
  readonly folder: SidebarFolder;
  readonly children: Directory;
}
export interface Directory {
  readonly branches: readonly Branch[];
  readonly scripts: readonly SidebarScript[];
  readonly count: number;
}

export function indexLibrary(
  folders: readonly SidebarFolder[],
  scripts: readonly SidebarScript[],
) {
  const byFolder = new Map(folders.map((f) => [f.id, f]));
  const byScript = new Map(scripts.map((s) => [s.id, s]));
  const children = new Map<string | null, SidebarFolder[]>();
  const contents = new Map<string | null, SidebarScript[]>();
  for (const folder of byFolder.values()) {
    const key =
      folder.parentId && byFolder.has(folder.parentId) ? folder.parentId : null;
    const siblings = children.get(key);
    if (siblings) siblings.push(folder);
    else children.set(key, [folder]);
  }
  for (const script of byScript.values()) {
    const key =
      script.folderId && byFolder.has(script.folderId) ? script.folderId : null;
    const files = contents.get(key);
    if (files) files.push(script);
    else contents.set(key, [script]);
  }
  /** 基于稳定标识回溯，名称中含路径分隔符也不影响移动和定位。 */
  function ancestors(folderId: string | null): string[] {
    const result = new Set<string>();
    for (
      let id = folderId;
      id !== null && byFolder.has(id) && !result.has(id);
    ) {
      result.add(id);
      id = byFolder.get(id)?.parentId ?? null;
    }
    return [...result].reverse();
  }
  function path(folderId: string | null) {
    return ancestors(folderId)
      .map((id) => byFolder.get(id)?.name)
      .join(" / ");
  }
  return { byFolder, byScript, children, contents, ancestors, path };
}
export type LibraryIndex = ReturnType<typeof indexLibrary>;

/** 搜索时保留完整祖先链，临时展开匹配路径，不写入平时的折叠偏好。 */
export function filterTree(
  tree: LibraryIndex,
  query: string,
  language: LanguageFilter,
) {
  const term = normalName(query);
  const isFiltered = !!term || language !== "all";
  const favorites: SidebarScript[] = [];
  const matches = new Set<string>();
  function visit(parentId: string | null, nameMatched: boolean): Directory {
    const branches: Branch[] = [];
    const scripts: SidebarScript[] = [];
    let count = 0;
    for (const folder of tree.children.get(parentId) ?? []) {
      const match = nameMatched || normalName(folder.name).includes(term);
      const children = visit(folder.id, match);
      if (
        children.count ||
        children.branches.length ||
        (match && language === "all")
      ) {
        branches.push({ folder, children });
        count += children.count;
      }
    }
    for (const script of tree.contents.get(parentId) ?? []) {
      if (language !== "all" && script.language !== language) continue;
      if (
        !nameMatched &&
        ![script.name, script.fileName, languages[script.language].label].some(
          (s) => normalName(s).includes(term),
        )
      )
        continue;
      scripts.push(script);
      if (isFiltered) matches.add(script.id);
      if (script.favorite) favorites.push(script);
    }
    return { scripts, branches, count: count + scripts.length };
  }
  const root = visit(null, !term);
  return { root, favorites, isFiltered, matches };
}

export type DropResult =
  | { readonly action: SidebarAction; readonly label: string }
  | { readonly reason: string };

/** 拖动结束时再用最新目录判断一次，防止悬停期间目标已变化。 */
export function planDrop(
  tree: LibraryIndex,
  source: Source,
  folderId: string | null,
): DropResult {
  const script = source.kind === "script" && tree.byScript.get(source.id);
  const folder = source.kind === "folder" && tree.byFolder.get(source.id);
  const item = script || folder;
  if (!item) return { reason: "拖动的项目已移除" };
  if (folderId === favoritesKey) {
    if (!script) return { reason: "只能收藏脚本" };
    return script.favorite
      ? { reason: "已在我的收藏中" }
      : {
          action: { type: "favorite", id: script.id, value: true },
          label: "添加到我的收藏",
        };
  }
  if (folderId !== null && !tree.byFolder.has(folderId))
    return { reason: "目标文件夹已移除" };
  if (folder && tree.ancestors(folderId).includes(folder.id))
    return { reason: "不能移到自身或下级文件夹" };
  if ((script ? script.folderId : folder && folder.parentId) === folderId) {
    return { reason: "已在此位置" };
  }
  const peers = script
    ? tree.contents.get(folderId)
    : tree.children.get(folderId);
  const name = normalName(item.name);
  if (peers?.some((other) => normalName(other.name) === name)) {
    return { reason: script ? "此处已有同名脚本" : "此处已有同名文件夹" };
  }
  return {
    action: { type: "move", ...source, folderId },
    label: `移到 ${folderId === null ? "我的脚本" : tree.path(folderId)}`,
  };
}
