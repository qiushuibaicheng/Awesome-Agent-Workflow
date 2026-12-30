import { useState, useMemo, useRef } from "react";
import { ActionButton, Checkbox } from "../../../shared/ui/controls.tsx";
import { dialogInputClass } from "../../../shared/ui/inputStyles.ts";
import { folderPath } from "../library/model.ts";
import {
  maxRecoveryMiB,
  parseBackup,
  recoveryName,
  restoreCopies,
} from "../library/recovery.ts";
import type { ScriptCenter } from "../library/state.ts";
import type { Library } from "../types.ts";
import { Dialog, Field } from "./common.tsx";

export function RecoverDialog({
  center,
  close,
}: {
  center: ScriptCenter;
  close: () => void;
}) {
  const [file, setFile] = useState<File>();
  const latestFile = useRef<File | undefined>(undefined);
  const [source, setSource] = useState<Library>();
  const [folder, setFolder] = useState(() =>
    recoveryName(center.state().library),
  );
  const [selection, setSelection] = useState(new Set<string>());
  const [query, setQuery] = useState("");
  async function preview() {
    if (!file) throw new Error("请选择脚本中心导出的 JSON 文件");
    if (file.size > maxRecoveryMiB * 1024 * 1024)
      throw new Error("请使用不超过 " + maxRecoveryMiB + " MiB 的本地副本");
    const overlay = center.state().overlay;
    const current = () =>
      center.state().overlay === overlay && file === latestFile.current;
    let raw: ArrayBuffer;
    try {
      raw = await file.arrayBuffer();
    } catch {
      if (!current()) return;
      throw new Error("无法读取这份文件，请检查文件位置和访问权限");
    }
    if (!current()) return;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch {
      throw new Error("无法读取脚本库副本，请选择 UTF-8 编码的 JSON 文件");
    }
    const data = parseBackup(text);
    if (!data.scripts.length) throw new Error("这份副本中没有可找回的脚本");
    setSource(data);
    setSelection(
      new Set(data.scripts.length === 1 ? [data.scripts[0]!.id] : []),
    );
    setQuery("");
  }
  const entries = useMemo(
    () =>
      source?.scripts.map((s) => ({
        script: s,
        path: [...folderPath(source.folders, s.folderId), s.fileName].join(
          " / ",
        ),
      })) ?? [],
    [source],
  );
  if (!source)
    return (
      <Dialog
        title="从本地副本找回脚本"
        close={close}
        confirm="查看脚本"
        canSubmit={!!file}
        submit={preview}
      >
        <Field
          label="选择备份文件"
          hint="只在本机读取脚本中心导出的 JSON 文件。下一步可以挑选要找回的脚本。"
        >
          <input
            type="file"
            aria-label="选择备份文件"
            accept=".json"
            className={dialogInputClass}
            onChange={(e) => {
              latestFile.current = e.currentTarget.files?.[0];
              setFile(latestFile.current);
            }}
          />
        </Field>
      </Dialog>
    );
  const needle = query.trim().toLowerCase();
  const visible = entries.filter(
    ({ script, path }) =>
      !needle || (script.name + " " + path).toLowerCase().includes(needle),
  );
  const selectedCount = visible.filter(({ script }) =>
    selection.has(script.id),
  ).length;
  const choose = (ids: string[], checked: boolean) => {
    const next = new Set(selection);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    setSelection(next);
  };
  return (
    <Dialog
      key="choose"
      wide
      title="选择要找回的脚本"
      close={close}
      confirm={"找回 " + selection.size + " 个脚本"}
      canSubmit={
        selection.size > 0 && !!folder.trim() && !center.state().saveError
      }
      submit={async () => {
        const overlay = center.state().overlay;
        if (!overlay || overlay.kind !== "recover") return;
        center.change((lib) => restoreCopies(lib, source, selection, folder));
        close();
        try {
          const required = center.state().library.scripts.at(-1);
          await center.flush();
          if (required && center.state().library.scripts.includes(required))
            center.notify(
              "已找回 " +
                selection.size +
                " 个脚本，保存在「" +
                folder.trim() +
                "」",
            );
        } catch {
          // 工作区会显示未落盘的错误。再次提交会产生重复副本。
        }
      }}
    >
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-ui-sm text-ink-mute">
          {file?.name} · {source.scripts.length} 个脚本
        </p>
        <ActionButton
          tone="ghost"
          size="compact"
          onClick={() => {
            latestFile.current = undefined;
            setFile(undefined);
            setSource(undefined);
          }}
        >
          重新选择
        </ActionButton>
      </div>
      {source.scripts.length > 6 && (
        <input
          aria-label="筛选要找回的脚本"
          placeholder="搜索脚本名称或路径"
          className={dialogInputClass}
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
      )}
      <div className="rounded-control border border-line">
        <div className="flex items-center justify-between border-b border-line bg-surface-subtle px-3 py-2 text-ui-sm">
          <Checkbox
            label={needle ? "全选搜索结果" : "全选"}
            checked={!!visible.length && selectedCount === visible.length}
            disabled={!visible.length}
            mixed={selectedCount > 0 && selectedCount < visible.length}
            onChange={(checked) =>
              choose(
                visible.map(({ script }) => script.id),
                checked,
              )
            }
          />
          <span>已选 {selection.size} 个</span>
        </div>
        <div className="max-h-56 overflow-y-auto divide-y divide-line">
          {visible.map(({ script: s, path }) => (
            <Checkbox
              key={s.id}
              checked={selection.has(s.id)}
              className="flex min-w-0 gap-3 items-center px-3 py-2 hover:bg-hover"
              accessibleName={s.name + " · " + path}
              onChange={(checked) => choose([s.id], checked)}
              label={
                <span className="block min-w-0 break-all">
                  <span className="font-medium text-ink">{s.name}</span>{" "}
                  <span className="text-ui-sm text-ink-mute">
                    v{s.revision.number}
                    {s.draft !== undefined ? " · 含草稿" : ""}
                  </span>
                  <span className="block text-ui-sm text-ink-mute">{path}</span>
                </span>
              }
            />
          ))}
          {!visible.length && (
            <p className="p-4 text-ui-sm text-ink-mute">没有匹配的脚本</p>
          )}
        </div>
      </div>
      <Field label="放到新文件夹">
        <input
          aria-label="放到新文件夹"
          value={folder}
          onChange={(e) => setFolder(e.currentTarget.value)}
          maxLength={96}
          className={dialogInputClass}
        />
      </Field>
      <p className="text-ui-sm leading-relaxed text-ink-mute">
        保留原目录结构、版本、草稿和参数方案。现有脚本、收藏、概览和运行记录保持不变。副本使用本机默认解释器，运行前请核对参数和路径。
      </p>
      {center.state().saveError && (
        <p className="text-ui-sm text-warn-ink">
          请先解决脚本库保存问题，再找回副本。
        </p>
      )}
    </Dialog>
  );
}
