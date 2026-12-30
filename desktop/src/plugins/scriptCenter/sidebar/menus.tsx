import type { ReactNode } from "react";
import type {
  ContextMenuEntry,
  ContextMenuItemSpec,
} from "../../../shared/ui/ContextMenu.tsx";
import {
  ArrowDownToLineIcon,
  ArrowRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownIcon,
  CircleInfoIcon,
  CodeSlashIcon,
  CopyIcon,
  FolderGlyph,
  FunnelIcon,
  ImportIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SparklesIcon,
  StarFilledIcon,
  StarOutlineIcon,
  TrashIcon,
} from "../../../shared/ui/icons.tsx";
import { languageKeys, languages } from "../library/model.ts";
import type {
  LanguageFilter,
  SidebarAction,
  SidebarFolder,
  SidebarScript,
} from "./tree.ts";

const separator = { type: "separator" } as const;
const iconSize = "ui-icon-16";
type Submit = (action: SidebarAction) => void;

export function createMenu(
  folderId: string | null,
  submit: Submit,
): ContextMenuEntry[] {
  const create = (
    type: "create" | "import" | "addFolder" | "generate",
    label: string,
    icon: ReactNode,
  ) => ({
    id: type,
    label,
    icon,
    onSelect: () => submit({ type, folderId }),
  });
  return [
    create("create", "新建脚本", <PlusIcon className={iconSize} />),
    create(
      "addFolder",
      folderId ? "新建子文件夹" : "新建文件夹",
      <FolderGlyph className={iconSize} isExpanded={false} />,
    ),
    create("import", "导入脚本", <ImportIcon className={iconSize} />),
    create("generate", "AI 生成脚本", <SparklesIcon className={iconSize} />),
  ];
}

export function rootMenu(
  submit: Submit,
  language: LanguageFilter,
  filter: (language: LanguageFilter) => void,
  expand: (isOpen: boolean) => void,
  favorites?: { isOpen: boolean; toggle: () => void },
): ContextMenuEntry[] {
  const choice = (id: LanguageFilter, label: string): ContextMenuItemSpec => ({
    id,
    label,
    radio: true,
    selected: language === id,
    onSelect: () => filter(id),
  });
  const filterEntry: ContextMenuEntry = {
    id: "filter",
    label: "按类型筛选",
    icon: <FunnelIcon className={iconSize} />,
    children: [
      choice("all", "全部类型"),
      ...languageKeys.map((key) => choice(key, languages[key].label)),
    ],
  };
  if (favorites)
    return [
      {
        id: "toggle",
        label: favorites.isOpen ? "收起收藏" : "展开收藏",
        icon: favorites.isOpen ? (
          <ChevronDownIcon className={iconSize} />
        ) : (
          <ChevronRightIcon className={iconSize} />
        ),
        onSelect: favorites.toggle,
      },
      filterEntry,
    ];
  return [
    ...createMenu(null, submit),
    separator,
    filterEntry,
    {
      id: "expand",
      label: "展开所有文件夹",
      icon: <ChevronsDownIcon className={iconSize} />,
      onSelect: () => expand(true),
    },
    {
      id: "collapse",
      label: "收起所有文件夹",
      icon: <ChevronsDownIcon className={iconSize + " rotate-180"} />,
      onSelect: () => expand(false),
    },
    separator,
    {
      id: "backup",
      label: "备份与恢复",
      icon: <ArrowDownToLineIcon className={iconSize} />,
      children: [
        {
          id: "exportLibrary",
          label: "导出本地副本",
          onSelect: () => submit({ type: "backup" }),
        },
        {
          id: "recover",
          label: "从副本找回脚本",
          onSelect: () => submit({ type: "recover" }),
        },
      ],
    },
  ];
}

export function folderMenu(
  folder: SidebarFolder,
  submit: Submit,
): ContextMenuEntry[] {
  const { id } = folder;
  return [
    ...createMenu(id, submit),
    separator,
    {
      id: "rename",
      label: "重命名",
      icon: <PencilIcon className={iconSize} />,
      onSelect: () => submit({ type: "rename", kind: "folder", id }),
    },
    {
      id: "move",
      label: "移动到…",
      icon: <ArrowRightIcon className={iconSize} />,
      onSelect: () => submit({ type: "move", kind: "folder", id }),
    },
    separator,
    {
      id: "delete",
      label: "删除文件夹",
      icon: <TrashIcon className={iconSize} />,
      danger: true,
      onSelect: () => submit({ type: "delete", kind: "folder", id }),
    },
  ];
}

export function scriptMenu(
  script: SidebarScript,
  submit: Submit,
  reveal?: () => void,
): ContextMenuEntry[] {
  const { id, favorite, pinned } = script;
  const Star = favorite ? StarFilledIcon : StarOutlineIcon;
  const Pin = pinned ? PinOffIcon : PinIcon;
  const items: ContextMenuEntry[] = [
    {
      id: "open",
      label: "打开脚本",
      icon: <CodeSlashIcon className={iconSize} />,
      onSelect: () => submit({ type: "open", id }),
    },
    {
      id: "favorite",
      label: favorite ? "取消收藏" : "添加到我的收藏",
      icon: <Star className={iconSize} />,
      onSelect: () => submit({ type: "favorite", id, value: !favorite }),
    },
    {
      id: "pin",
      label: pinned ? "从常用移除" : "设为常用",
      icon: <Pin className={iconSize} />,
      onSelect: () => submit({ type: "pin", id, value: !pinned }),
    },
    separator,
    {
      id: "rename",
      label: "重命名",
      icon: <PencilIcon className={iconSize} />,
      onSelect: () => submit({ type: "rename", kind: "script", id }),
    },
    {
      id: "edit",
      label: "编辑脚本信息",
      icon: <CircleInfoIcon className={iconSize} />,
      onSelect: () => submit({ type: "edit", id }),
    },
    {
      id: "duplicate",
      label: "创建副本",
      icon: <CopyIcon className={iconSize} />,
      onSelect: () => submit({ type: "duplicate", id }),
    },
    {
      id: "move",
      label: "移动到…",
      icon: <ArrowRightIcon className={iconSize} />,
      onSelect: () => submit({ type: "move", kind: "script", id }),
    },
    {
      id: "export",
      label: "导出脚本",
      icon: <ArrowDownToLineIcon className={iconSize} />,
      onSelect: () => submit({ type: "export", id }),
    },
  ];
  // 在收藏视图里只移除收藏，防止把删除快捷入口误当成删除原件。
  if (reveal)
    items.push({
      id: "reveal",
      label: "在文件夹中显示",
      icon: <FolderGlyph className={iconSize} />,
      onSelect: reveal,
    });
  else
    items.push(separator, {
      id: "delete",
      label: "删除脚本",
      icon: <TrashIcon className={iconSize} />,
      danger: true,
      onSelect: () => submit({ type: "delete", kind: "script", id }),
    });
  return items;
}
