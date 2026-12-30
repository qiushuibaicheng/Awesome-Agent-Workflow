import {
  memo,
  useMemo,
  useId,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../shared/ui/ContextMenu.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { SidebarItemTitle } from "../../../shared/ui/SidebarItemTitle.tsx";
import {
  TreeBranch,
  treeChevronClass,
} from "../../../shared/ui/TreeMotion.tsx";
import { ActionButton, StatusDot } from "../../../shared/ui/controls.tsx";
import { FileDisplayIcon } from "../../../shared/ui/file-icons/fileDisplay.tsx";
import { scriptIcons } from "../ui/scriptIcons.ts";
import {
  ArchiveIcon,
  BarChart3Icon,
  ChevronRightIcon,
  ClockIcon,
  FolderGlyph,
  PlusIcon,
  SearchIcon,
  StarFilledIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import { languages } from "../library/model.ts";
import { createMenu, folderMenu, rootMenu, scriptMenu } from "./menus.tsx";
import {
  favoritesKey,
  type Branch,
  type Directory,
  type ScriptSidebarProps,
  type SidebarAction,
  type SidebarScript,
} from "./tree.ts";
import { useTreeDrag } from "./useTreeDrag.tsx";
import { folderRow, scriptRow, useTreeView } from "./useTreeView.ts";
import "./sidebar.css";

export type { ScriptSidebarProps, SidebarAction } from "./tree.ts";

const pages = [
  { key: "overview", name: "概览", Icon: BarChart3Icon },
  { key: "history", name: "运行记录", Icon: ClockIcon },
  { key: "artifacts", name: "运行产物", Icon: ArchiveIcon },
] as const;

const navigationKeys = new Set([
  "ArrowDown",
  "ArrowUp",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
]);
function focusRelative(event: KeyboardEvent<HTMLElement>) {
  if (!navigationKeys.has(event.key)) return;
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const target = event.target;
  if (!(target instanceof HTMLButtonElement) || !target.dataset.scriptRow)
    return;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      "[data-script-row]",
    ),
  ).filter((row) => !row.closest("[inert]"));
  const position = rows.indexOf(target);
  if (position < 0) return;
  const expanded = target.getAttribute("aria-expanded");
  switch (event.key) {
    case "Home":
      rows[0]?.focus();
      break;
    case "End":
      rows.at(-1)?.focus();
      break;
    case "ArrowDown":
      rows[position + 1]?.focus();
      break;
    case "ArrowUp":
      rows[position - 1]?.focus();
      break;
    case "ArrowRight":
      if (expanded === "false") target.click();
      else if (
        expanded === "true" &&
        rows[position + 1]?.dataset.scriptParent === target.dataset.scriptRow
      )
        rows[position + 1]?.focus();
      break;
    case "ArrowLeft":
      if (expanded === "true") target.click();
      else
        rows
          .find((row) => row.dataset.scriptRow === target.dataset.scriptParent)
          ?.focus();
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
}

// 深层目录仍留出名称空间，完整位置通过工作台统一提示显示。
const inset = (depth: number) =>
  `min(${depth * 0.9}rem, max(0px, 100% - 7.5rem))`;

// TreeBranch 在折叠动画结束后卸载子树。把递归延迟到挂载时，避免悬停和拖动时创建不可见的脚本行。
function BranchContents({ render }: { render: () => ReactNode }) {
  return render();
}

// 长目录保留全部可聚焦的原生行，确保跨屏拖动时指针捕获不丢失。
// 只在视口附近创建文件图形，按组观察，避免每个文件单独监听滚动。
function FileBatch({
  first,
  count,
  render,
}: {
  first: boolean;
  count: number;
  render: (near: boolean) => ReactNode;
}) {
  const group = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(
    first || typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    const node = group.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => setNear(!!entries.at(-1)?.isIntersecting),
      { root: node.closest("nav"), rootMargin: "100% 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      className="sc-file-batch"
      ref={group}
      style={{ containIntrinsicBlockSize: `auto ${count * 2}rem` }}
    >
      {render(near)}
    </div>
  );
}

function menuContext(open: ReturnType<typeof useMenuController>["open"]) {
  function context(label: string, items: () => ContextMenuEntry[]) {
    return {
      onContextMenu: (event: MouseEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        open(label, label, items(), {
          x: event.clientX,
          y: event.clientY,
          side: "bottom",
        });
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (
          event.key !== "ContextMenu" &&
          !(event.key === "F10" && event.shiftKey)
        )
          return;
        event.stopPropagation();
        event.preventDefault();
        open(label, label, items(), {
          trigger: event.currentTarget,
          align: "start",
        });
      },
    };
  }

  return context;
}

type RowActions = Pick<
  ReturnType<typeof useTreeDrag>,
  "begin" | "ignoreDropClick"
> & {
  setAlias: (id: string | null) => void;
  onAction: ScriptSidebarProps["onAction"];
  context: ReturnType<typeof menuContext>;
};

// 仅重绘当前选中、运行或位置发生变化的行，避免上百个文件图标参与每次切换。
const FileRow = memo(function FileRow({
  script,
  near,
  depth,
  alias,
  path,
  isRunning,
  isSelected,
  reveal,
  ...actions
}: RowActions & {
  script: SidebarScript;
  near: boolean;
  depth: number;
  alias: boolean;
  path: string;
  isRunning: boolean;
  isSelected: boolean;
  reveal?: (id: string) => void;
}) {
  const key = scriptRow(script.id, alias);
  const folderId = alias ? favoritesKey : script.folderId;
  const hint = [
    script.name,
    [path, script.fileName].filter(Boolean).join(" / "),
  ].join(" · ");
  const submit = (action: SidebarAction) => {
    if (action.type === "open") actions.setAlias(alias ? script.id : null);
    actions.onAction(action);
  };
  return (
    <div key={key} style={{ marginInlineStart: inset(depth) }}>
      <NavigationRow
        layout="tree"
        aria-label={script.name}
        aria-current={isSelected ? "page" : undefined}
        aria-description={
          [isRunning && "运行中", alias && (path || "我的脚本")]
            .filter(Boolean)
            .join(" · ") || undefined
        }
        data-script-row={key}
        data-script-parent={folderRow(folderId)}
        data-script-drop={folderId ?? ""}
        data-script-file={script.id}
        onPointerDown={(event) =>
          actions.begin(event, { kind: "script", id: script.id }, script.name)
        }
        onClick={(event) => {
          if (!actions.ignoreDropClick(event))
            submit({ type: "open", id: script.id });
        }}
        {...actions.context(`${script.name} 的操作`, () =>
          scriptMenu(
            script,
            submit,
            reveal ? () => reveal(script.id) : undefined,
          ),
        )}
      >
        <span className="ui-icon-12 shrink-0" aria-hidden="true" />
        {near ? (
          <FileDisplayIcon
            name={scriptIcons[script.language]}
            className="ui-icon-16 shrink-0"
          />
        ) : (
          <span aria-hidden="true" className="ui-icon-16 shrink-0" />
        )}
        <SidebarItemTitle hint={hint}>{script.name}</SidebarItemTitle>
        {isRunning && (
          <StatusDot tone="info" pulse label="运行中" hint="运行中" />
        )}
      </NavigationRow>
    </div>
  );
});

export function ScriptSidebar(props: ScriptSidebarProps) {
  const { page, onAction, runningId } = props;
  const prefix = useId();
  const searchButton = useRef<HTMLButtonElement>(null);
  const { list: listRef, search: searchRef, ...tree } = useTreeView(props);
  const { menu, open, dismiss } = useMenuController();
  const drag = useTreeDrag({
    index: tree.index,
    scroller: listRef,
    expand: (id) => tree.toggle(id, true),
    submit: (action) => {
      if (action.type === "favorite") tree.toggle(favoritesKey, true);
      onAction(action);
    },
  });

  const context = useMemo(() => menuContext(open), [open]);
  const { begin, ignoreDropClick } = drag;
  const { setAlias } = tree;
  const actions = { begin, ignoreDropClick, setAlias, context, onAction };
  const rootActions = (isFavoriteGroup = false) =>
    rootMenu(
      onAction,
      tree.language,
      (language) => tree.filter(tree.query, language),
      tree.expandAll,
      isFavoriteGroup
        ? {
            isOpen: tree.isExpanded(favoritesKey),
            toggle: () => tree.toggle(favoritesKey),
          }
        : undefined,
    );
  function scriptRowView(
    script: SidebarScript,
    depth: number,
    alias = false,
    near = true,
  ) {
    const key = scriptRow(script.id, alias);
    return (
      <FileRow
        key={key}
        script={script}
        near={near}
        depth={depth}
        alias={alias}
        {...actions}
        path={tree.index.path(script.folderId)}
        isRunning={runningId === script.id}
        isSelected={tree.selection === key}
        reveal={alias ? tree.revealScript : undefined}
      />
    );
  }
  function fileRows(
    scripts: readonly SidebarScript[],
    depth: number,
    alias = false,
  ) {
    if (scripts.length <= 100)
      return scripts.map((s) => scriptRowView(s, depth, alias));
    const result: ReactNode[] = [];
    const size = 32;
    for (let offset = 0; offset < scripts.length; offset += size) {
      const start = offset;
      result.push(
        <FileBatch
          key={start}
          count={Math.min(size, scripts.length - start)}
          first={start < size * 2}
          render={(near) =>
            scripts
              .slice(start, start + size)
              .map((s) => scriptRowView(s, depth, alias, near))
          }
        />,
      );
    }
    return result;
  }
  function directoryView(directory: Directory, depth: number) {
    return (
      <>
        {directory.branches.map((node) => branchView(node, depth))}
        {fileRows(directory.scripts, depth)}
      </>
    );
  }
  function branchView(node: Branch | null, depth: number) {
    const folder = node?.folder;
    const id = folder?.id ?? favoritesKey;
    const name = folder?.name ?? "我的收藏";
    const key = folderRow(id);
    const isExpanded = tree.isExpanded(id);
    const count = node?.children.count ?? tree.favorites.length;
    const branchId = `${prefix}-branch-${id}`;
    const menuEntries = () =>
      folder ? folderMenu(folder, onAction) : rootActions(true);
    return (
      <div key={key} className="min-w-0">
        <div style={{ marginInlineStart: inset(depth) }}>
          <NavigationRow
            layout="tree"
            aria-label={name}
            aria-controls={branchId}
            aria-expanded={isExpanded}
            data-script-row={key}
            data-script-parent={folderRow(folder?.parentId ?? null)}
            data-script-drop={id}
            onPointerDown={
              folder
                ? (event) => drag.begin(event, { kind: "folder", id }, name)
                : undefined
            }
            onClick={(event) => {
              if (!folder || !drag.ignoreDropClick(event)) tree.toggle(id);
            }}
            {...context(`${name} 的操作`, menuEntries)}
          >
            <ChevronRightIcon
              className={`ui-icon-12 shrink-0 text-ink-mute ${treeChevronClass} ${isExpanded ? "rotate-90" : ""}`}
            />
            {folder ? (
              <FolderGlyph
                isExpanded={isExpanded}
                className="ui-icon-16 shrink-0 text-ink-mute"
              />
            ) : (
              <StarFilledIcon className="ui-icon-16 shrink-0 text-warn" />
            )}
            <SidebarItemTitle
              hint={
                folder ? tree.index.path(id) : "拖入脚本即可收藏，原位置不变"
              }
            >
              {name}
            </SidebarItemTitle>
            {count > 0 && (
              <span className="shrink-0 text-ui-xs text-ink-mute tabular-nums">
                {count}
              </span>
            )}
          </NavigationRow>
        </div>
        <TreeBranch open={isExpanded} id={branchId}>
          <div className="relative min-w-0" role="group" aria-label={name}>
            {depth < 6 && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 border-l border-line"
                style={{ insetInlineStart: `calc(${inset(depth)} + .75rem)` }}
              />
            )}
            <BranchContents
              render={() =>
                node
                  ? directoryView(node.children, depth + 1)
                  : fileRows(tree.favorites, depth + 1, true)
              }
            />
            {count === 0 && !node?.children.branches.length && (
              <div
                className="px-3 py-1 text-ui-sm text-ink-mute"
                data-script-drop={id}
                style={{ marginInlineStart: inset(depth + 1) }}
                onContextMenu={
                  context(`${name} 的操作`, menuEntries).onContextMenu
                }
              >
                {folder ? "空文件夹" : "拖入脚本即可收藏，原位置不变"}
              </div>
            )}
          </div>
        </TreeBranch>
      </div>
    );
  }
  const isEmpty = !tree.root.branches.length && !tree.root.scripts.length;
  return (
    <section
      className="flex min-h-0 flex-1 flex-col gap-2 px-2 py-2"
      data-script-sidebar=""
      aria-label="脚本中心导航"
    >
      <nav aria-label="脚本中心页面" className="shrink-0">
        {pages.map(({ key, name, Icon }) => (
          <NavigationRow
            key={key}
            aria-current={page === key ? "page" : undefined}
            onClick={() => {
              tree.setAlias(null);
              onAction({ type: "nav", page: key });
            }}
          >
            <Icon className="ui-icon-16 shrink-0 text-ink-mute" />
            <SidebarItemTitle>{name}</SidebarItemTitle>
          </NavigationRow>
        ))}
      </nav>
      <div
        className="flex min-h-0 flex-1 flex-col gap-1.5 border-t border-line pt-2"
        onKeyDown={focusRelative}
      >
        <div
          className="flex shrink-0 items-center gap-0.5"
          onContextMenu={context("我的脚本操作", rootActions).onContextMenu}
        >
          <NavigationRow
            layout="tree"
            className="flex-1 font-medium text-ink-mute"
            aria-expanded={tree.isRootOpen}
            aria-controls={prefix}
            data-script-row={folderRow(null)}
            data-script-drop=""
            data-hint="右键整理脚本与文件夹"
            onClick={() => tree.showRoot(!tree.isRootOpen)}
            onKeyDown={context("我的脚本操作", rootActions).onKeyDown}
          >
            <ChevronRightIcon
              className={`ui-icon-12 shrink-0 ${treeChevronClass} ${tree.isRootOpen ? "rotate-90" : ""}`}
            />
            <span className="truncate">我的脚本</span>
          </NavigationRow>
          <IconButton
            ref={searchButton}
            iconSize="compact"
            aria-label={tree.isSearchOpen ? "关闭脚本搜索" : "搜索脚本"}
            data-hint={tree.isSearchOpen ? "关闭搜索" : "搜索脚本"}
            aria-pressed={tree.isSearchOpen}
            onClick={tree.toggleSearch}
          >
            <SearchIcon className="ui-icon-14" />
          </IconButton>
          <IconButton
            iconSize="compact"
            aria-label="添加脚本或文件夹"
            aria-haspopup="menu"
            aria-expanded={menu?.id === "create" && !menu.closing}
            data-hint="新建或导入"
            onClick={(e) =>
              open("create", "添加脚本或文件夹", createMenu(null, onAction), {
                trigger: e.currentTarget,
              })
            }
          >
            <PlusIcon className="ui-icon-16" />
          </IconButton>
        </div>
        {tree.isSearchOpen && (
          <div
            className="shrink-0"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                tree.toggleSearch();
                searchButton.current?.focus({ preventScroll: true });
              }
              if (e.key === "Enter") {
                e.preventDefault();
                listRef.current
                  ?.querySelector<HTMLButtonElement>(
                    "[data-script-file]:not([inert] *)",
                  )
                  ?.click();
              }
            }}
          >
            <PageFilterSearch
              className="w-full"
              label="搜索脚本"
              placeholder="脚本、文件名或文件夹"
              compact
              value={tree.query}
              onChange={(value) => tree.filter(value, tree.language)}
              inputProps={{ ref: searchRef }}
            />
          </div>
        )}
        {tree.language !== "all" && (
          <ActionButton
            tone="ghost"
            size="compact"
            aria-label="清除脚本类型筛选"
            trailingIcon={<XIcon className="ui-icon-12" />}
            onClick={() => tree.filter(tree.query, "all")}
          >
            仅看 {languages[tree.language].label}
          </ActionButton>
        )}
        <nav
          ref={listRef}
          aria-label="我的脚本"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          data-script-drop=""
          {...context("我的脚本操作", rootActions)}
        >
          <TreeBranch open={tree.isRootOpen} id={prefix}>
            {(!tree.isFiltered || tree.root.count > 0) && branchView(null, 0)}
            <BranchContents render={() => directoryView(tree.root, 0)} />
            {isEmpty && (
              <p className="px-2 py-3 text-ui-sm leading-relaxed text-ink-mute">
                {tree.isFiltered
                  ? "没有匹配的脚本或文件夹"
                  : "点击「＋」新建或导入脚本，右键管理文件夹。"}
              </p>
            )}
          </TreeBranch>
        </nav>
      </div>
      {drag.preview}
      {menu && (
        <ContextMenu
          key={menu.instance}
          entries={menu.entries}
          label={menu.label}
          placement={menu.placement}
          trigger={menu.trigger}
          closing={menu.closing}
          onDismiss={dismiss}
        />
      )}
    </section>
  );
}
