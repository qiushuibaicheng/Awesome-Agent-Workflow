import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { TileDialog } from "./TileDialog.tsx";
import { scriptTitles } from "./titles.ts";
import { useCardLight } from "./useCardLight.ts";
import { useCanvasGesture, type Placement } from "./useCanvasGesture.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import { dialogInputClass } from "../../../shared/ui/inputStyles.ts";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  GripVerticalIcon,
  MinusIcon,
  PencilIcon,
  PlusIcon,
  ReplyIcon,
  TrashIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import type { ScriptCenter } from "../library/state.ts";
import { cleanName, folderPath, limitName } from "../library/model.ts";
import { Dialog, Field, RunButton } from "../ui/common.tsx";
import type { Layout, LibraryScript, Tile, TileKey } from "../types.ts";
import {
  arrange,
  addTile,
  sameLayout,
  baseTiles,
  cardGap,
  columns,
  tileBounds,
  currentTiles,
  endOf,
  place,
  removeBlankRows,
  scriptKey,
  split,
  storeLayout,
  visibleHeight,
} from "./layout.ts";

const standard = [
  ["trend", "运行趋势"],
  ["quick", "常用脚本"],
  ["recent", "最近运行"],
  ["failures", "失败记录"],
] as const;
const separator = { type: "separator" } as const;
type EditDialog =
  | { kind: "new" | "manage" }
  | { kind: "rename" | "remove" | "copy"; layout: Layout };
type EditStep = { tiles: readonly Tile[]; placement?: Placement };
type CanvasProps = {
  center: ScriptCenter;
  content: (
    key: TileKey,
    titles: ReadonlyMap<string, string>,
    quick: readonly LibraryScript[],
    script?: LibraryScript,
  ) => ReactNode;
};

function Thumbnail({ items }: { items: readonly Tile[] }) {
  const height = Math.max(1, ...items.map(endOf));
  return (
    <span className="sc-thumb" aria-hidden="true">
      {items.map((item) => (
        <i
          key={item.key}
          style={{
            top: (item.y / height) * 100 + "%",
            height: (visibleHeight(item) / height) * 100 + "%",
            left: (item.x / columns) * 100 + "%",
            width: (item.width / columns) * 100 + "%",
          }}
        />
      ))}
    </span>
  );
}
function PlanDialog({
  center,
  dialog,
  show,
  tiles,
  finish,
}: {
  center: ScriptCenter;
  dialog: EditDialog;
  show: (modal: EditDialog | null) => void;
  tiles: readonly Tile[];
  finish: () => void;
}) {
  const [value, setValue] = useState(
    dialog.kind === "rename"
      ? dialog.layout.name
      : dialog.kind === "copy"
        ? limitName(dialog.layout.name, " 副本")
        : "",
  );
  const close = () => show(null);
  const manage = () => show({ kind: "manage" });
  const view = center.state().view;
  if (dialog.kind === "manage")
    return (
      <Dialog title="画布方案" close={close}>
        {view.layouts.map((plan) => (
          <div key={plan.id} className="flex flex-wrap items-center gap-2">
            <Thumbnail items={plan.tiles} />
            <span className="min-w-0 flex-1 truncate" data-hint={plan.name}>
              {plan.name}
            </span>
            {plan.id === view.layoutId && (
              <CheckIcon className="ui-icon-16 text-ok-ink" />
            )}
            <IconButton
              aria-label={"重命名 " + plan.name}
              onClick={() => show({ kind: "rename", layout: plan })}
            >
              <PencilIcon />
            </IconButton>
            <IconButton
              aria-label={"复制 " + plan.name}
              onClick={() => show({ kind: "copy", layout: plan })}
            >
              <CopyIcon />
            </IconButton>
            <IconButton
              aria-label={"删除 " + plan.name}
              onClick={() => show({ kind: "remove", layout: plan })}
            >
              <TrashIcon />
            </IconButton>
          </div>
        ))}
      </Dialog>
    );
  if (dialog.kind === "remove")
    return (
      <Dialog
        title="删除画布方案"
        danger
        close={manage}
        confirm="删除方案"
        submit={() => {
          center.changeView((v) => ({
            ...v,
            layoutId: v.layoutId === dialog.layout.id ? null : v.layoutId,
            layouts: v.layouts.filter((l) => l.id !== dialog.layout.id),
          }));
          close();
        }}
      >
        确定删除「{dialog.layout.name}」？
        {dialog.layout.id === view.layoutId ? "概览会恢复默认布局。" : ""}
        脚本和运行记录会保留。
      </Dialog>
    );
  const rename = dialog.kind === "rename",
    copy = dialog.kind === "copy";
  const preview = "layout" in dialog ? dialog.layout.tiles : tiles;
  function save() {
    const name = cleanName(value);
    if (
      name === "默认布局" ||
      view.layouts.some(
        (l) =>
          l.name.toLowerCase() === name.toLowerCase() &&
          !(dialog.kind === "rename" && l.id === dialog.layout.id),
      )
    )
      throw new Error("这个方案名称已使用");
    if (dialog.kind === "rename") {
      center.changeView((v) => ({
        ...v,
        layouts: v.layouts.map((l) =>
          l.id === dialog.layout.id ? { ...l, name } : l,
        ),
      }));
      manage();
      return;
    }
    if (dialog.kind === "copy") {
      center.changeView((v) => ({
        ...storeLayout(v, dialog.layout.tiles, name),
        layoutId: v.layoutId,
      }));
      manage();
      return;
    }
    center.changeView((v) => storeLayout(v, tiles, name));
    close();
    finish();
  }
  return (
    <Dialog
      title={rename ? "重命名方案" : copy ? "复制方案" : "另存为方案"}
      close={rename || copy ? manage : close}
      confirm={rename ? "保存" : copy ? "创建副本" : "保存并应用"}
      submit={save}
    >
      <div className="flex items-center gap-3">
        <Thumbnail items={preview} />
        <span className="text-ui-sm text-ink-mute">
          {preview.length} 张卡片 · 脚本和运行参数在各方案间共用
        </span>
      </div>
      <Field label="方案名称">
        <input
          aria-label="方案名称"
          className={dialogInputClass}
          maxLength={64}
          placeholder="例如 日常开发"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </Field>
    </Dialog>
  );
}
export function Canvas({ center, content }: CanvasProps) {
  const view = useStore(center.store, (s) => s.view);
  const library = useStore(center.store, (s) => s.library);
  const editing = useStore(center.store, (s) => s.editing);
  const [dialog, setDialog] = useState<EditDialog | null>(null);
  const [adjust, setAdjust] = useState<{ tile: Tile; name: string } | null>(
    null,
  );
  const [expanded, setExpanded] = useState<TileKey | null>(null);
  const [undo, setUndo] = useState<EditStep[]>([]),
    [redo, setRedo] = useState<EditStep[]>([]);
  const [lastStep, remember] = useState<EditStep>();
  const placement =
    lastStep?.tiles === editing ? lastStep.placement : undefined;
  const update = useCallback(
    (next: readonly Tile[], key?: TileKey) => {
      if (!editing || sameLayout(next, editing)) return;
      setUndo((before) => [
        ...before.slice(-39),
        { tiles: editing, placement },
      ]);
      setRedo([]);
      remember({
        tiles: next,
        placement: key
          ? { key, basis: placement?.key === key ? placement.basis : editing }
          : undefined,
      });
      center.setEditing(next);
    },
    [center, editing, placement],
  );
  const {
    board,
    viewport,
    temporary,
    cancelGesture,
    beginGesture,
    moveGesture,
    endGesture,
  } = useCanvasGesture(editing, update, placement);
  useCardLight(viewport, !!editing);
  const { menu, open, dismiss } = useMenuController();
  const active = view.layouts.find((p) => p.id === view.layoutId);
  const saved = useMemo(() => currentTiles(view), [view]),
    draft = editing ?? saved;
  const isDefault = active === undefined && !editing;
  const exposure =
    expanded && saved.find((t) => t.key === expanded && t.folded);
  const tiles = useMemo(
    () =>
      !editing && exposure
        ? place(saved, { ...exposure, folded: false })
        : draft,
    [draft, editing, exposure, saved],
  );
  const scripts = library.scripts;
  const titles = useMemo(() => scriptTitles(library), [library]);
  const byCard = useMemo(
    () => new Map(scripts.map((s) => [scriptKey(s.id), s])),
    [scripts],
  );
  const { available, quick } = useMemo(() => {
    const included = new Set(draft.map((t) => t.key));
    const available = scripts.filter((s) => !included.has(scriptKey(s.id)));
    return { available, quick: available.filter((s) => s.pinned) };
  }, [scripts, draft]);
  function finish() {
    cancelGesture();
    setUndo([]);
    setRedo([]);
    setAdjust(null);
    setExpanded(null);
    center.setEditing(null);
    viewport.current?.scrollTo(0, 0);
  }
  function begin() {
    setExpanded(null);
    setUndo([]);
    setRedo([]);
    center.setEditing(saved);
  }
  function rewind(backward: boolean) {
    const next = (backward ? undo : redo).at(-1);
    if (!next) return;
    const current = { tiles: draft, placement };
    setUndo(backward ? undo.slice(0, -1) : [...undo, current]);
    setRedo(backward ? [...redo, current] : redo.slice(0, -1));
    remember(next);
    center.setEditing(next.tiles);
  }
  function apply() {
    if (!draft.length) return;
    if (!sameLayout(saved, draft))
      center.changeView((v) => storeLayout(v, draft));
    finish();
  }
  function select(id: string | null) {
    center.changeView((v) => ({ ...v, layoutId: id }));
    finish();
  }
  function add(key: TileKey) {
    update(addTile(draft, key));
    reveal(key);
  }
  function reveal(key: TileKey) {
    requestAnimationFrame(() =>
      Array.from(board.current?.children ?? [])
        .find((el) => el.getAttribute("data-script-tile") === key)
        ?.scrollIntoView({ block: "nearest" }),
    );
  }
  function planMenu(trigger: HTMLElement) {
    const entries: ContextMenuEntry[] = [
      {
        id: "default",
        label: active ? "恢复默认布局" : "默认布局",
        icon: <Thumbnail items={baseTiles()} />,
        selected: !active,
        radio: true,
        onSelect: () => select(null),
      },
      ...view.layouts.map((l) => ({
        id: l.id,
        label: l.name,
        icon: <Thumbnail items={l.tiles} />,
        radio: true,
        selected: l.id === view.layoutId,
        onSelect: () => select(l.id),
      })),
      separator,
      {
        id: "save",
        label: "将当前布局另存为方案",
        icon: <PlusIcon />,
        onSelect: () => setDialog({ kind: "new" }),
      },
    ];
    if (view.layouts.length)
      entries.push({
        id: "manage",
        label: "管理方案",
        onSelect: () => setDialog({ kind: "manage" }),
      });
    open("plans", "画布方案", entries, { trigger });
  }
  function addMenu(trigger: HTMLElement) {
    const entries: ContextMenuEntry[] = standard.map(([key, label]) => ({
      id: key,
      label,
      disabled: draft.some((t) => t.key === key),
      onSelect: () => add(key),
    }));
    if (available.length)
      entries.push(
        separator,
        ...available.map((s) => ({
          id: s.id,
          label: titles.get(s.id) ?? s.name,
          searchText: [
            s.fileName,
            ...folderPath(library.folders, s.folderId),
          ].join(" "),
          onSelect: () => add(scriptKey(s.id)),
        })),
      );
    open("cards", "添加卡片", entries, { trigger });
  }
  function toolsMenu(trigger: HTMLElement) {
    const compact = removeBlankRows(draft);
    open(
      "layout",
      "画布布局",
      [
        {
          id: "arrange",
          label: "自动排列",
          onSelect: () => update(arrange(draft)),
        },
        {
          id: "compact",
          label: "消除空行",
          disabled: compact === draft,
          onSelect: () => {
            update(compact);
            viewport.current?.scrollTo(0, 0);
          },
        },
        {
          id: "split",
          label: "拆分常用脚本",
          disabled: !quick.length,
          onSelect: () =>
            update(
              split(
                draft,
                quick.map((s) => s.id),
              ),
            ),
        },
        separator,
        {
          id: "default",
          label: "载入默认布局",
          onSelect: () => update(baseTiles()),
        },
      ],
      { trigger },
    );
  }
  // 拖动期间只更新外框几何位置。卡片内容和事件仍对应这次手势开始时的布局。
  const bodies = useMemo(() => {
    const result = new Map<TileKey, ReactNode>();
    if (isDefault) return result;
    for (const tile of tiles) {
      const card = tile.key,
        script = byCard.get(card),
        name = script
          ? (titles.get(script.id) ?? script.name)
          : (standard.find(([k]) => k === card)?.[1] ?? "卡片");
      const peek = !!exposure && card === expanded;

      result.set(
        card,
        <>
          {editing ? (
            <div className="sc-editor-head">
              <div
                className="sc-grip"
                data-drag-card={card}
                onPointerDown={(ev) =>
                  beginGesture(ev, tile, "move", () =>
                    setAdjust({ tile, name }),
                  )
                }
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  setAdjust({ tile, name });
                }}
              >
                <ActionButton
                  tone="ghost"
                  align="start"
                  className="h-full w-full min-w-0 cursor-grab active:cursor-grabbing"
                  labelOverflow="truncate"
                  aria-label={"调整卡片 " + name}
                  data-hint={"拖动「" + name + "」或点击调整位置和大小"}
                  leadingIcon={
                    <GripVerticalIcon className="sc-hide-grip ui-icon-16 shrink-0" />
                  }
                  onClick={() => setAdjust({ tile, name })}
                >
                  {name}
                </ActionButton>
              </div>
              {card === "quick" && !!quick.length && (
                <span className="sc-split">
                  <ActionButton
                    tone="ghost"
                    size="compact"
                    onClick={() =>
                      update(
                        split(
                          draft,
                          quick.map((s) => s.id),
                        ),
                      )
                    }
                  >
                    拆分
                  </ActionButton>
                </span>
              )}
              <IconButton
                aria-label={(tile.folded ? "展开" : "收起") + name}
                onClick={() =>
                  update(place(draft, { ...tile, folded: !tile.folded }))
                }
              >
                {tile.folded ? <ChevronRightIcon /> : <MinusIcon />}
              </IconButton>
              <IconButton
                aria-label={"移除" + name}
                onClick={() => update(draft.filter((t) => t.key !== card))}
              >
                <XIcon />
              </IconButton>
            </div>
          ) : tile.folded ? (
            <div className="sc-card-head">
              <ActionButton
                tone="ghost"
                className="min-w-0"
                labelOverflow="truncate"
                data-hint={name}
                align="start"
                trailingIcon={!script ? <ChevronRightIcon /> : undefined}
                onClick={() =>
                  script ? center.open(script.id) : setExpanded(card)
                }
              >
                {name}
              </ActionButton>
              {script && (
                <RunButton
                  compact
                  center={center}
                  script={script}
                  displayName={name}
                />
              )}
            </div>
          ) : null}
          {!tile.folded && (
            <div className="sc-tile-content" inert={!!editing}>
              {content(card, titles, quick, script)}
            </div>
          )}
          {peek && !editing && (
            <IconButton
              aria-label={"收起" + name}
              className="absolute right-2 bottom-1"
              onClick={() => setExpanded(null)}
            >
              <ChevronDownIcon />
            </IconButton>
          )}
          {editing && !tile.folded && tile.x > 0 && (
            <span
              aria-label={"从左侧调整" + name + "大小"}
              data-resize-left={card}
              className="sc-resize sc-resize-left"
              onPointerDown={(ev) => beginGesture(ev, tile, "left")}
            />
          )}
          {editing && !tile.folded && (
            <span
              aria-label={"调整" + name + "大小"}
              data-resize-card={card}
              className="sc-resize"
              onPointerDown={(ev) => beginGesture(ev, tile, "size")}
            />
          )}
        </>,
      );
    }
    return result;
  }, [
    isDefault,
    tiles,
    byCard,
    titles,
    exposure,
    expanded,
    editing,
    beginGesture,
    quick,
    update,
    draft,
    center,
    content,
  ]);
  // 预览期间保持原来的 DOM 顺序，位移只动合成层。松手后才写入实际的排版位置。
  const preview = temporary && new Map(temporary.tiles.map((t) => [t.key, t]));
  const guides = temporary?.guides;
  const boardHeight = useMemo(
    () => Math.max(100, ...tiles.map(endOf)),
    [tiles],
  );
  function bounds(tile: Tile) {
    const target = preview?.get(tile.key);
    if (!target || !temporary || target === tile) return tileBounds(tile);
    const dx = ((target.x - tile.x) * (temporary.width + cardGap)) / columns;
    const dy = target.y - tile.y;
    return {
      ...tileBounds({ ...target, x: tile.x, y: tile.y }),
      transform: `translate3d(${dx}px,${dy}px,0)`,
    };
  }
  return (
    <div
      className={`sc-work sc-overview ${editing ? "sc-editing" : ""}`}
      ref={viewport}
    >
      {editing ? (
        <div className="sc-tools">
          <span className="mr-1 text-ui-lg font-semibold">编辑画布</span>
          <ActionButton
            tone="ghost"
            size="compact"
            trailingIcon={<ChevronDownIcon />}
            onClick={(ev) => toolsMenu(ev.currentTarget)}
          >
            布局
          </ActionButton>
          <ActionButton
            tone="secondary"
            size="compact"
            leadingIcon={<PlusIcon />}
            onClick={(ev) => addMenu(ev.currentTarget)}
          >
            添加卡片
          </ActionButton>
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            <IconButton
              aria-label="撤销布局调整"
              disabled={!undo.length}
              onClick={() => rewind(true)}
            >
              <ReplyIcon />
            </IconButton>
            <IconButton
              aria-label="重做布局调整"
              disabled={!redo.length}
              onClick={() => rewind(false)}
            >
              <ReplyIcon className="-scale-x-100" />
            </IconButton>
            <ActionButton tone="ghost" onClick={finish}>
              取消
            </ActionButton>
            <ActionButton
              size="regular"
              tone="secondary"
              disabled={!draft.length}
              onClick={() => setDialog({ kind: "new" })}
            >
              另存为方案
            </ActionButton>
            <ActionButton
              size="regular"
              tone="primary"
              disabled={!draft.length}
              leadingIcon={<CheckIcon />}
              onClick={apply}
            >
              保存并应用
            </ActionButton>
          </div>
        </div>
      ) : (
        <PageHeader
          title={
            <span className="inline-flex min-w-0 max-w-full items-center gap-2">
              概览{" "}
              <ActionButton
                tone="ghost"
                size="compact"
                className="max-w-52"
                aria-label="画布方案"
                labelOverflow="truncate"
                data-hint={active?.name}
                trailingIcon={<ChevronDownIcon />}
                onClick={(ev) => planMenu(ev.currentTarget)}
              >
                {active?.name ?? "默认布局"}
              </ActionButton>
            </span>
          }
          actions={
            <ActionButton
              size="regular"
              tone="secondary"
              leadingIcon={<PencilIcon />}
              onClick={begin}
            >
              编辑画布
            </ActionButton>
          }
        />
      )}
      {isDefault ? (
        <div className="sc-default">
          {baseTiles().map((t) => (
            <section key={t.key} className="sc-card">
              <i className="sc-light" aria-hidden="true" />
              {content(t.key, titles, quick)}
            </section>
          ))}
        </div>
      ) : (
        <div
          ref={board}
          className="sc-canvas"
          data-script-canvas=""
          data-previewing={temporary ? "" : undefined}
          style={{
            height: temporary
              ? Math.max(boardHeight, ...temporary.tiles.map(endOf))
              : boardHeight,
          }}
          onPointerMove={moveGesture}
          onPointerUp={(ev) => endGesture(ev, true)}
          onPointerCancel={(ev) => endGesture(ev, false)}
          onLostPointerCapture={(ev) => endGesture(ev, false)}
        >
          {!tiles.length && (
            <p className="p-5 text-center text-ink-mute">
              通过「添加卡片」选择要显示的内容。
            </p>
          )}
          {tiles.map((tile) => (
            <section
              data-script-tile={tile.key}
              key={tile.key}
              className={`sc-card sc-tile ${temporary?.moving === tile.key ? "sc-moving" : ""}`}
              style={bounds(tile)}
            >
              {!editing && <i className="sc-light" aria-hidden="true" />}
              {bodies.get(tile.key)}
            </section>
          ))}
          {temporary && (
            <div className="sc-guides" aria-hidden="true">
              <span
                className="sc-origin"
                style={tileBounds(temporary.source)}
              />
              {guides?.vertical !== undefined && (
                <i
                  data-guide-axis="vertical"
                  style={{
                    left: Math.min(guides.vertical, temporary.width - 1),
                  }}
                />
              )}
              {guides?.horizontal !== undefined && (
                <i
                  data-guide-axis="horizontal"
                  style={{ top: guides.horizontal }}
                />
              )}
            </div>
          )}
        </div>
      )}
      {menu && (
        <ContextMenu
          key={menu.instance}
          entries={menu.entries}
          label={menu.label}
          search={
            menu.id === "cards" && available.length > 7
              ? {
                  label: "搜索卡片、脚本或文件夹",
                  emptyLabel: "没有可以添加的卡片",
                  noMatchesLabel: "没有匹配的卡片或脚本",
                  preview: { limit: 18, moreLabel: "显示其余脚本" },
                }
              : undefined
          }
          placement={menu.placement}
          trigger={menu.trigger}
          closing={menu.closing}
          onDismiss={dismiss}
        />
      )}
      {editing && adjust && (
        <TileDialog
          tile={adjust.tile}
          tiles={draft}
          basis={
            placement?.key === adjust.tile.key ? placement.basis : undefined
          }
          name={adjust.name}
          close={() => setAdjust(null)}
          apply={(next) => {
            update(next, adjust.tile.key);
            setAdjust(null);
            reveal(adjust.tile.key);
          }}
        />
      )}
      {dialog && (
        <PlanDialog
          center={center}
          key={dialog.kind}
          dialog={dialog}
          show={setDialog}
          tiles={draft}
          finish={finish}
        />
      )}
    </div>
  );
}
