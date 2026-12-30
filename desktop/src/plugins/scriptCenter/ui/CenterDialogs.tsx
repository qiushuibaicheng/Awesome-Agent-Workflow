import { useState } from "react";
import {
  ActionButton,
  Listbox,
  Checkbox,
} from "../../../shared/ui/controls.tsx";
import {
  dialogInputClass,
  settingsTextareaClass,
} from "../../../shared/ui/inputStyles.ts";
import type { ScriptLanguage } from "../../host/types.ts";
import { ScriptAssistant } from "../assistant/ScriptAssistant.tsx";
import {
  addFolder,
  addScript,
  applyProposal,
  discardDraft,
  availableName,
  cleanName,
  defaultFileName,
  fileLanguage,
  folderPath,
  languageKeys,
  languages,
  moveItem,
  renameItem,
  restoreRevision,
  validateFile,
} from "../library/model.ts";
import type { CenterState, ScriptCenter } from "../library/state.ts";
import { readBrowserScript } from "../library/imports.ts";
import type { Library, LibraryScript } from "../types.ts";
import type { WorkspaceProps } from "./ScriptWorkspace.tsx";
import { Dialog, Field } from "./common.tsx";
import { InterpreterDialog, ProfileDialog } from "./Profiles.tsx";
import { RunConfirm, Receipt } from "../runs/RunDialogs.tsx";
import { RecoverDialog } from "./RecoverDialog.tsx";

type Overlay = NonNullable<CenterState["overlay"]>;
type Props = WorkspaceProps & { overlay: Overlay };

function folderOptions(library: Library, exclude?: string) {
  const available = library.folders.filter((folder) => {
    let id: string | null = folder.id;
    if (exclude)
      while (id !== null) {
        if (id === exclude) return false;
        id = library.folders.find((item) => item.id === id)?.parentId ?? null;
      }
    return true;
  });
  return [
    { value: "", label: "我的脚本" },
    ...available
      .map((f) => ({
        value: f.id,
        label: folderPath(library.folders, f.id).join(" / "),
      }))
      .sort((a, b) => a.label.localeCompare(b.label, "zh-CN")),
  ];
}
function validProposalName(raw: string) {
  try {
    return cleanName(raw);
  } catch {
    // 本地名称可在创建时改正，不应因此丢弃已经生成的源码。
    return undefined;
  }
}
function ScriptForm({
  center,
  original,
  folder,
  proposal,
}: {
  center: ScriptCenter;
  original?: LibraryScript;
  folder: string | null;
  proposal?: { name: string; language: ScriptLanguage; source: string };
}) {
  const initial = original?.language ?? proposal?.language ?? "python";
  const [language, setLanguage] = useState<ScriptLanguage>(initial);
  const [name, setName] = useState(original?.name ?? proposal?.name ?? "");
  const [folderId, setFolder] = useState(folder);
  const [file, setFile] = useState(original?.fileName ?? "");
  const [description, setDescription] = useState(original?.description ?? "");
  const [source, setSource] = useState(
    proposal?.source ?? languages[initial].starter,
  );
  const [isTouched, setTouched] = useState(!!proposal);
  const invalidName = !!proposal && !validProposalName(name);
  const library = center.state().library;
  const computed = defaultFileName(name, language);
  function apply() {
    const fileName = validateFile(file.trim() || computed, language);
    if (original) {
      center.changeScript(original.id, (s) => ({
        ...s,
        name: cleanName(name),
        folderId,
        fileName,
        description: description.trim(),
      }));
      center.show(null);
    } else {
      center.change((lib) =>
        addScript(lib, {
          name,
          folderId,
          language,
          fileName,
          description,
          source,
          note: proposal ? "采纳 AI 草稿" : "创建脚本",
        }),
      );
      const added = center.state().library.scripts.at(-1);
      if (added) center.open(added.id, "source");
    }
  }
  return (
    <Dialog
      title={
        original ? "编辑脚本信息" : proposal ? "检查生成的脚本" : "新建脚本"
      }
      wide
      close={() => center.show(null)}
      dirty={
        !!proposal ||
        name !== (original?.name ?? "") ||
        folderId !== folder ||
        file !== (original?.fileName ?? "") ||
        description !== (original?.description ?? "") ||
        (!original && source !== languages[language].starter)
      }
      confirm={original ? "保存" : "创建脚本"}
      submit={apply}
    >
      <div className="sc-field-grid">
        <Field
          label="脚本名称"
          hint={
            invalidName
              ? "生成的源码已保留。请填写有效名称，不能是 . 或 ..，不能含斜杠或控制字符。"
              : undefined
          }
        >
          <input
            aria-label="脚本名称"
            aria-invalid={invalidName}
            className={dialogInputClass}
            value={name}
            placeholder="例如 Maven 项目打包"
            maxLength={96}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="所在文件夹">
          <Listbox
            fullWidth
            label="所在文件夹"
            value={folderId ?? ""}
            options={folderOptions(library)}
            onChange={(value) => setFolder(value || null)}
          />
        </Field>
        <Field label="脚本类型">
          <Listbox
            fullWidth
            label="脚本类型"
            disabled={!!original || !!proposal}
            value={language}
            options={languageKeys.map((value) => ({
              value,
              label: languages[value].label,
            }))}
            onChange={(key) => {
              const next = languageKeys.find((k) => k === key);
              if (!next) return;
              if (!isTouched) setSource(languages[next].starter);
              setLanguage(next);
              if (fileLanguage(file))
                setFile(
                  file.replace(/\.[^.]+$/, "." + languages[next].extensions[0]),
                );
            }}
          />
        </Field>
        <Field label="文件名">
          <input
            className={dialogInputClass}
            aria-label="文件名"
            value={file}
            placeholder={computed}
            onChange={(event) => setFile(event.target.value)}
          />
        </Field>
      </div>
      <Field label="用途">
        <input
          aria-label="用途"
          value={description}
          className={dialogInputClass}
          maxLength={512}
          placeholder="选填，说明脚本能做什么"
          onChange={(event) => setDescription(event.target.value)}
        />
      </Field>
      {!original && (
        <Field label="源代码" hint="保存在本机脚本库，创建后不会自动执行。">
          <textarea
            rows={9}
            aria-label="源代码"
            spellCheck={false}
            value={source}
            className={`${settingsTextareaClass} font-mono`}
            onChange={(event) => {
              setTouched(true);
              setSource(event.target.value);
            }}
          />
        </Field>
      )}
    </Dialog>
  );
}
function TreeDialog({
  center,
  overlay,
}: {
  center: ScriptCenter;
  overlay: Extract<
    Overlay,
    { kind: "addFolder" | "rename" | "move" | "delete" }
  >;
}) {
  const library = center.state().library;
  const create = overlay.kind === "addFolder";
  const kind = create ? "folder" : overlay.itemKind;
  const id = create ? "" : overlay.id;
  const item =
    kind === "folder"
      ? library.folders.find((f) => f.id === id)
      : library.scripts.find((s) => s.id === id);
  const [name, setName] = useState(item?.name ?? "");
  const current = create
    ? overlay.folderId
    : item && "folderId" in item
      ? item.folderId
      : (item?.parentId ?? null);
  const [folderId, setFolder] = useState(current);
  const close = () => center.show(null);
  const label = kind === "folder" ? "文件夹" : "脚本";
  if (overlay.kind === "delete") {
    const blocked =
      kind === "folder" &&
      (library.folders.some((f) => f.parentId === id) ||
        library.scripts.some((s) => s.folderId === id));
    return (
      <Dialog
        title={"删除" + label}
        danger
        close={close}
        confirm="删除"
        submit={blocked ? undefined : () => center.remove(kind, id)}
      >
        <p className="break-words">
          {blocked
            ? `「${name}」还有内容。请先移出脚本和子文件夹。`
            : `确定删除「${name}」？${kind === "script" ? "脚本库中的副本、版本、参数和运行记录将一并移除。原始文件不受影响。" : ""}`}
        </p>
      </Dialog>
    );
  }
  if (overlay.kind === "move")
    return (
      <Dialog
        title={"移动" + label}
        close={close}
        confirm="移动"
        submit={() => {
          center.change((lib) => moveItem(lib, kind, id, folderId));
          close();
        }}
      >
        <Field label={"将「" + name + "」移到"}>
          <Listbox
            fullWidth
            label="移动到"
            options={folderOptions(library, kind === "folder" ? id : undefined)}
            value={folderId ?? ""}
            onChange={(value) => setFolder(value || null)}
          />
        </Field>
      </Dialog>
    );
  return (
    <Dialog
      title={create ? "新建文件夹" : "重命名" + label}
      close={close}
      confirm={create ? "新建" : "保存"}
      submit={() => {
        center.change((lib) =>
          create
            ? addFolder(lib, folderId, name)
            : renameItem(lib, kind, id, name),
        );
        close();
      }}
    >
      <Field
        label={label + "名称"}
        hint={
          "位置 · " +
          (folderPath(library.folders, current).join(" / ") || "我的脚本")
        }
      >
        <input
          className={dialogInputClass}
          aria-label={label + "名称"}
          value={name}
          maxLength={96}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
    </Dialog>
  );
}
function ImportDialog({
  center,
  folderId,
}: {
  center: ScriptCenter;
  folderId: string | null;
}) {
  const [files, setFiles] = useState<File[]>([]);
  return (
    <Dialog
      title="导入脚本"
      close={() => center.show(null)}
      confirm="导入副本"
      submit={async () => {
        const request = center.state().overlay;
        if (!files.length || files.length > 50)
          throw new Error("请选择 1 至 50 个文件");
        const items = [];
        for (const file of files) {
          items.push(await readBrowserScript(file));
          if (center.state().overlay !== request) return;
        }
        if (center.state().overlay === request)
          center.importFiles(items, folderId);
      }}
    >
      <Field
        label="选择本地文本脚本"
        hint="只在本机保存副本。支持 UTF-8、带字节顺序标记的 UTF-16 和常见中文编码。"
      >
        <input
          type="file"
          multiple
          accept=".py,.js,.mjs,.cjs,.ps1,.bat,.cmd,.sh,.bash"
          aria-label="选择脚本文件"
          className={dialogInputClass}
          onChange={(event) => setFiles(Array.from(event.target.files ?? []))}
        />
      </Field>
    </Dialog>
  );
}
function ExportDialog({
  center,
  script,
  close,
}: {
  center: ScriptCenter;
  script: LibraryScript;
  close: () => void;
}) {
  const [selected, setSelected] = useState("draft");
  const draft = selected === "draft";
  return (
    <Dialog
      title="导出脚本"
      close={close}
      confirm={draft ? "导出草稿" : "导出已保存版本"}
      submit={async () => {
        if (await center.exportScript(script, draft)) close();
      }}
    >
      <Field
        label={script.fileName}
        hint="导出不会保存新版本，也不会放弃当前草稿。"
      >
        <Listbox
          label="导出内容"
          value={selected}
          fullWidth
          options={[
            { value: "draft", label: "本机草稿" },
            { value: "saved", label: "已保存 v" + script.revision.number },
          ]}
          onChange={setSelected}
        />
      </Field>
      <pre className="max-h-60 overflow-auto rounded-control bg-surface-subtle p-3 font-mono text-ui-sm">
        {draft ? script.draft || "（空草稿）" : script.revision.source}
      </pre>
    </Dialog>
  );
}
function ClearHistoryDialog({ center }: { center: ScriptCenter }) {
  const { daily, runs, active } = center.state();
  const [includeTotals, setIncludeTotals] = useState(false);
  const onlyTotals = runs.length === 0;
  return (
    <Dialog
      title={
        onlyTotals
          ? "清除运行统计？"
          : "清空全部 " + runs.length + " 条运行记录？"
      }
      danger
      close={() => center.show(null)}
      confirm={onlyTotals ? "清除统计" : "清空全部记录"}
      canSubmit={!active}
      submit={() => center.clearHistory(onlyTotals || includeTotals)}
    >
      {onlyTotals ? (
        <p>概览中的每日运行次数、成功率与耗时将全部清除。此操作无法撤销。</p>
      ) : (
        <>
          <p>
            包括筛选结果以外的记录、运行输出和产物清单。脚本和磁盘上的文件会保留。此操作无法撤销。
          </p>
          {daily.length > 0 && (
            <Checkbox
              label="同时清除概览中的运行统计"
              checked={includeTotals}
              onChange={setIncludeTotals}
            />
          )}
        </>
      )}
    </Dialog>
  );
}

export function CenterDialogs({
  overlay,
  center,
  agents,
  host,
  project,
}: Props) {
  const { library } = center.state();
  const close = () => {
    if (center.state().overlay === overlay) center.show(null);
  };
  const script =
    "id" in overlay
      ? library.scripts.find((s) => s.id === overlay.id)
      : undefined;
  switch (overlay.kind) {
    case "create":
      return (
        <ScriptForm
          center={center}
          folder={overlay.folderId}
          proposal={overlay.proposal}
        />
      );
    case "edit":
      return script ? (
        <ScriptForm
          center={center}
          original={script}
          folder={script.folderId}
        />
      ) : null;
    case "addFolder":
    case "rename":
    case "move":
    case "delete":
      return <TreeDialog center={center} overlay={overlay} />;
    case "convert": {
      const changed = overlay.files.filter((file) => file.conversion);
      return (
        <Dialog
          title="确认脚本编码"
          close={close}
          wide
          confirm={"导入 " + overlay.files.length + " 个副本"}
          submit={() =>
            center.importFiles(overlay.files, overlay.folderId, true)
          }
        >
          <p>
            本批共 {overlay.files.length} 个文件，其中 {changed.length} 个需转为
            UTF-8。请核对中文及编码声明。若有乱码，请取消并将原文件另存为 UTF-8
            后重试。
          </p>
          {changed.map((file, i) => (
            <div key={i} className="min-w-0">
              <p className="font-medium break-all text-ink">{file.fileName}</p>
              <p className="mt-1 text-ui-sm text-ink-mute">{file.conversion}</p>
              <pre className="mt-2 max-h-44 overflow-auto rounded-control bg-surface-subtle px-3 py-2 font-mono text-ui-sm">
                {file.source}
              </pre>
            </div>
          ))}
          <p className="text-ui-sm text-ink-mute">
            只转换库内副本，原文件保持不变。导出时会使用 UTF-8
            编码并默认在文件名后加「-副本」。导入后不会自动运行。
          </p>
        </Dialog>
      );
    }
    case "import":
      return <ImportDialog center={center} folderId={overlay.folderId} />;
    case "run":
      return <RunConfirm center={center} launch={overlay.launch} />;
    case "receipt":
      return <Receipt center={center} run={overlay.run} />;
    case "profile":
      return script ? <ProfileDialog center={center} script={script} /> : null;
    case "interpreter":
      return script ? (
        <InterpreterDialog center={center} script={script} />
      ) : null;
    case "discard":
      return (
        <Dialog
          title="离开画布编辑？"
          close={close}
          cancel="继续编辑"
          confirm="放弃并离开"
          submit={() => {
            center.setEditing(null);
            close();
            center.navigate(overlay.next);
          }}
        >
          尚未保存的排版会丢失。已保存的方案不受影响。
        </Dialog>
      );
    case "reload":
      return (
        <Dialog
          close={close}
          danger
          title="重新加载脚本库？"
          confirm="放弃本地修改并重载"
          submit={center.reload}
        >
          将读取本机最后成功保存的内容。本窗口尚未写入的脚本、草稿、布局与运行记录会丢失。需要保留时请先导出本地副本。
        </Dialog>
      );
    case "recover":
      return <RecoverDialog center={center} close={close} />;
    case "export":
      return script ? (
        <ExportDialog center={center} script={script} close={close} />
      ) : null;
    case "backup":
      return (
        <Dialog
          close={close}
          title="导出本地副本"
          confirm="选择保存位置"
          submit={async () => {
            if (await center.backup()) close();
          }}
        >
          导出的 JSON
          包含本窗口的脚本源码、草稿、历史版本、参数、标准输入、布局和运行记录。文件不会加密，请保存在可信位置。
          可从「我的脚本」右键菜单中找回脚本及参数。布局和运行记录仅供查阅。
        </Dialog>
      );
    case "clearHistory":
      return <ClearHistoryDialog center={center} />;
    case "discardDraft": {
      const recover = script?.draftBeforeAssistant !== undefined;
      return (
        <Dialog
          close={close}
          danger
          title={recover ? "恢复采纳前的草稿？" : "放弃当前草稿？"}
          confirm={recover ? "恢复草稿" : "放弃草稿"}
          submit={() => {
            center.changeScript(overlay.id, discardDraft);
            close();
          }}
        >
          {recover
            ? "将恢复保留的原草稿，之后采纳的 AI 建议和手动修改都会撤回。"
            : "未保存为版本的修改将丢失，已保存的版本和运行配置会保留。"}
        </Dialog>
      );
    }
    case "restore": {
      const draft = script?.draft !== undefined;
      const backup = script?.draftBeforeAssistant !== undefined;
      return (
        <Dialog
          title={"恢复版本 v" + overlay.version}
          close={close}
          danger={draft || backup}
          confirm="恢复为新版本"
          submit={() => {
            center.changeScript(overlay.id, (s) =>
              restoreRevision(s, overlay.version),
            );
            center.setTab("source");
            close();
          }}
        >
          <p>
            将 v{overlay.version}{" "}
            的源码保存为新版本，保留当前版本、参数和解释器。
          </p>
          {(draft || backup) && (
            <p className="text-danger-ink">
              {draft && backup
                ? "当前草稿和采纳 AI 建议前的草稿都会被清除。"
                : draft
                  ? "当前草稿将被清除。"
                  : "采纳 AI 建议前的草稿将被清除。"}
            </p>
          )}
        </Dialog>
      );
    }
    case "assistant":
      return (
        <ScriptAssistant
          host={host}
          project={project}
          agents={agents}
          script={
            script
              ? {
                  id: script.id,
                  name: script.name,
                  language: script.language,
                  source: script.draft ?? script.revision.source,
                }
              : null
          }
          errorOutput={overlay.errorOutput}
          onClose={close}
          onApply={(source, language, rawName) => {
            if (center.state().overlay !== overlay) return;
            if (script) {
              center.changeScript(script.id, (prior) =>
                applyProposal(prior, source),
              );
              center.open(script.id, "source");
              center.notify("已采纳为草稿，检查后请保存版本");
            } else {
              const base = validProposalName(rawName);
              const name = base
                ? availableName(library, "script", overlay.folderId, base)
                : rawName;
              center.show({
                kind: "create",
                folderId: overlay.folderId,
                proposal: { name, language, source },
              });
            }
          }}
        />
      );
    default:
      return (
        <ActionButton tone="ghost" onClick={close}>
          返回
        </ActionButton>
      );
  }
}
