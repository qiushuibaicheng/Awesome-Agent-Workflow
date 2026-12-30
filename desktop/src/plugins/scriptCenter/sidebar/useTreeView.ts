import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  favoritesKey,
  filterTree,
  indexLibrary,
  type LanguageFilter,
  type LibraryIndex,
  type ScriptSidebarProps,
} from "./tree.ts";

export const folderRow = (id: string | null) =>
  id === null ? "root" : "f:" + id;
export const scriptRow = (id: string, alias: boolean) =>
  (alias ? "a:" : "s:") + id;

function mergeOpen(
  index: LibraryIndex,
  before: ReadonlySet<string>,
  additions: readonly string[],
) {
  const next = new Set(
    [...before].filter((id) => id === favoritesKey || index.byFolder.has(id)),
  );
  for (const id of additions) next.add(id);
  return next.size === before.size && [...next].every((id) => before.has(id))
    ? before
    : next;
}

/** 新建或移动后只展开目的路径。改名、保存代码或刷新运行状态不改变折叠状态。 */
function changedPath(previous: LibraryIndex, next: LibraryIndex) {
  for (const folder of next.byFolder.values()) {
    if (previous.byFolder.get(folder.id)?.parentId !== folder.parentId)
      return { path: next.ancestors(folder.id), key: folderRow(folder.id) };
  }
  for (const script of next.byScript.values()) {
    if (previous.byScript.get(script.id)?.folderId !== script.folderId)
      return {
        path: next.ancestors(script.folderId),
        key: scriptRow(script.id, false),
      };
  }
}

export function useTreeView(props: ScriptSidebarProps) {
  const {
    folders,
    scripts,
    initialExpanded,
    onExpandedChange,
    page,
    selectedId,
  } = props;
  const index = useMemo(
    () => indexLibrary(folders, scripts),
    [folders, scripts],
  );
  const [query, setQuery] = useState("");
  const [language, setLanguage] = useState<LanguageFilter>("all");
  const view = useMemo(
    () => filterTree(index, query, language),
    [index, query, language],
  );
  const [isSearchOpen, showSearch] = useState(false);
  const [isRootOpen, showRoot] = useState(true);
  const [alias, setAlias] = useState<string | null>(null);
  const active =
    page === "script" && selectedId
      ? index.byScript.get(selectedId)
      : undefined;
  const isAlias = active?.favorite && active.id === alias;
  const selection = active ? scriptRow(active.id, !!isAlias) : undefined;
  const path = active
    ? isAlias
      ? [favoritesKey]
      : index.ancestors(active.folderId)
    : [];
  const [open, setOpen] = useState(() =>
    mergeOpen(index, new Set(initialExpanded), path),
  );
  const [closedMatches, setClosedMatches] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [reveal, setReveal] = useState<{ key: string } | null>(
    selection ? { key: selection } : null,
  );
  const [observed, setObserved] = useState({ index, selection });
  const list = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const focusRequest = useRef<string | null>(null);

  if (observed.index !== index || observed.selection !== selection) {
    const change =
      observed.index !== index ? changedPath(observed.index, index) : undefined;
    const isJump = selection !== undefined && observed.selection !== selection;
    const next = mergeOpen(index, open, [
      ...(change?.path ?? []),
      ...(isJump ? path : []),
    ]);
    if (next !== open) setOpen(next);
    setObserved({ index, selection });
    if (isJump || change) {
      showRoot(true);
      setReveal({ key: (isJump ? selection : change?.key) ?? "root" });
      if (
        change ||
        (view.isFiltered && active && !view.matches.has(active.id))
      ) {
        setQuery("");
        setLanguage("all");
        setClosedMatches(new Set());
      } else if (view.isFiltered && path.some((id) => closedMatches.has(id))) {
        setClosedMatches(
          new Set([...closedMatches].filter((id) => !path.includes(id))),
        );
      }
    }
    if (!active && alias) setAlias(null);
  }

  const last = useRef(new Set(initialExpanded));
  useEffect(() => {
    if (!onExpandedChange) return;
    if (
      last.current.size === open.size &&
      [...open].every((id) => last.current.has(id))
    )
      return;
    last.current = new Set(open);
    onExpandedChange([...open]);
  }, [open, onExpandedChange]);

  useLayoutEffect(() => {
    if (!reveal) return;
    const show = () => {
      const pane = list.current;
      if (!pane) return;
      const row = pane.querySelector<HTMLElement>(
        `[data-script-row="${CSS.escape(reveal.key)}"]`,
      );
      if (!row || row.closest("[inert]")) return;
      if (focusRequest.current === reveal.key)
        row.focus({ preventScroll: true });
      const box = pane.getBoundingClientRect(),
        target = row.getBoundingClientRect();
      if (target.bottom > box.bottom)
        pane.scrollTop += target.bottom - box.bottom + 4;
      else if (target.top < box.top) pane.scrollTop += target.top - box.top - 4;
    };
    show();
    focusRequest.current = null;
    // 共享树动效完成后再校正一次多层展开带来的位移。
    const timer = window.setTimeout(show, 205);
    return () => window.clearTimeout(timer);
  }, [reveal]);

  function toggle(id: string, force?: boolean) {
    if (view.isFiltered) {
      setClosedMatches((before) => {
        const next = new Set(before);
        if (force ?? next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    } else {
      setOpen((before) => {
        const next = new Set(before);
        if (force ?? !next.has(id)) next.add(id);
        else next.delete(id);
        return next;
      });
    }
  }
  function expandAll(isOpen: boolean) {
    showRoot(true);
    const ids = [favoritesKey, ...index.byFolder.keys()];
    if (view.isFiltered) setClosedMatches(new Set(isOpen ? [] : ids));
    else setOpen(new Set(isOpen ? ids : []));
  }
  function filter(value: string, by: LanguageFilter) {
    setQuery(value);
    setLanguage(by);
    // 搜索优先展示原件，折叠重复的收藏入口，但仍可把结果直接拖到收藏。
    setClosedMatches(new Set([favoritesKey]));
    showRoot(true);
    if (list.current) list.current.scrollTop = 0;
  }
  function toggleSearch() {
    if (isSearchOpen) filter("", language);
    else showRoot(true);
    showSearch(!isSearchOpen);
  }
  useEffect(() => {
    if (isSearchOpen) search.current?.focus();
  }, [isSearchOpen]);
  function revealScript(id: string) {
    const script = index.byScript.get(id);
    if (!script) return;
    if (alias === id) setAlias(null);
    filter("", "all");
    setOpen((before) =>
      mergeOpen(index, before, index.ancestors(script.folderId)),
    );
    const key = scriptRow(id, false);
    focusRequest.current = key;
    setReveal({ key });
  }

  return {
    ...view,
    index,
    selection,
    isRootOpen,
    showRoot,
    list,
    search,
    query,
    language,
    isSearchOpen,
    setAlias,
    toggleSearch,
    filter,
    revealScript,
    expandAll,
    toggle,
    isExpanded: (id: string) =>
      view.isFiltered ? !closedMatches.has(id) : open.has(id),
  };
}
