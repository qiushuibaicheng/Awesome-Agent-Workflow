import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { useState } from "react";
import { useStore } from "zustand";
import {
  ActionButton,
  Listbox,
  ToggleSwitch,
  Checkbox,
} from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  FileIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
} from "../../../shared/ui/icons.tsx";
import {
  dialogInputClass,
  settingsInputClass,
  settingsTextareaClass,
} from "../../../shared/ui/inputStyles.ts";
import {
  cleanName,
  limitName,
  languages,
  newId,
  selectedProfile,
} from "../library/model.ts";
import type { ScriptCenter } from "../library/state.ts";
import type { ArgumentField, LibraryScript, RunProfile } from "../types.ts";
import { prepareProfile, localPath } from "../runs/execution.ts";
import { Dialog, Field } from "./common.tsx";

type Props = { center: ScriptCenter; script: LibraryScript };
const kinds: Record<ArgumentField["kind"], string> = {
  text: "文本",
  file: "文件",
  directory: "目录",
  flag: "开关",
};
const emptyField: ArgumentField = {
  label: "",
  option: "",
  value: "",
  kind: "text",
  enabled: true,
};
const kindOptions = Object.entries(kinds).map(([value, label]) => ({
  value,
  label,
}));

export function PathField({
  center,
  label,
  value,
  change,
  directory = false,
  placeholder = "",
  disabled = false,
}: {
  center: ScriptCenter;
  label: string;
  value: string;
  change: (v: string) => void;
  directory?: boolean;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [error, setError] = useState("");
  async function pick() {
    try {
      setError("");
      const path = directory
        ? await center.host.dialogs.pickDirectory(label)
        : (await center.host.dialogs.pickFiles(label))[0];
      if (path) change(path);
    } catch {
      setError("无法打开系统选择器，请手动填写路径");
    }
  }
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1">
        <input
          className={`${settingsInputClass} font-mono`}
          aria-label={label}
          spellCheck={false}
          disabled={disabled}
          value={value}
          placeholder={placeholder}
          onChange={(event) => change(event.target.value)}
        />
        {center.host.isNative() && (
          <IconButton
            aria-label={"选择" + label}
            data-hint={"选择" + label}
            disabled={disabled}
            onClick={() => void pick()}
          >
            <FileIcon />
          </IconButton>
        )}
      </div>
      {error && (
        <span role="alert" className="text-ui-sm text-danger-ink">
          {error}
        </span>
      )}
    </div>
  );
}

export function InterpreterDialog({ center, script }: Props) {
  const [path, setPath] = useState(script.interpreter);
  const interpreters = useStore(center.store, (s) => s.interpreters);
  const error = useStore(center.store, (s) => s.discoveryError);
  const busy = useStore(center.store, (s) => s.isDiscovering);
  const options = interpreters.filter(
    (item) => item.language === script.language,
  );
  const fallback = options[0]?.path;
  const [isCustom, setCustom] = useState(
    !!path && !options.some((item) => item.path === path),
  );
  const choose = (value: string) => {
    if (value === "manual") {
      setCustom(true);
      return;
    }
    setCustom(false);
    setPath(value);
  };
  return (
    <Dialog
      title="选择解释器"
      dirty={path !== script.interpreter}
      close={() => center.show(null)}
      submit={() => {
        const next = path.trim();
        if (isCustom && !next) throw new Error("请填写本机解释器的绝对路径");
        if (next) localPath("解释器", next);
        center.changeScript(script.id, (s) => ({ ...s, interpreter: next }));
        center.show(null);
      }}
    >
      <Field
        label={languages[script.language].label + " · " + script.name}
        hint="此选择只影响当前脚本。请确认路径指向可信的本机程序。"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Listbox
            label="本机解释器"
            fullWidth
            value={isCustom ? "manual" : path}
            options={[
              { value: "", label: "跟随本机默认" },
              ...options.map((item) => ({
                value: item.path,
                label: item.path,
              })),
              { value: "manual", label: "指定其他路径…" },
            ]}
            onChange={choose}
          />
          {center.host.scripts && (
            <IconButton
              aria-label="重新检测解释器"
              disabled={busy}
              onClick={() => void center.discover(true)}
            >
              <RefreshIcon />
            </IconButton>
          )}
        </div>
      </Field>
      {isCustom ? (
        <Field label="解释器路径">
          <PathField
            center={center}
            label="解释器路径"
            value={path}
            change={setPath}
          />
        </Field>
      ) : (
        <code className="rounded-control bg-base p-3 text-ui-sm break-all">
          {path ||
            fallback ||
            (busy ? "正在查找解释器…" : "没有发现可用解释器，请指定路径")}
        </code>
      )}
      {error && <p className="text-danger-ink">{error}</p>}
    </Dialog>
  );
}

function argumentName(field: ArgumentField, index: number) {
  return field.label.trim() || field.option.trim() || "参数 " + (index + 1);
}
export function ParameterValues({ center, script }: Props) {
  const profile = selectedProfile(script);
  function change(index: number, updates: Partial<ArgumentField>) {
    center.changeScript(
      script.id,
      (s) => ({
        ...s,
        profiles: s.profiles.map((p) =>
          p.id !== profile.id
            ? p
            : {
                ...p,
                fields: p.fields.map((f, i) =>
                  i === index ? { ...f, ...updates } : f,
                ),
              },
        ),
      }),
      true,
    );
  }
  return (
    <div className="sc-field-grid">
      {profile.fields.map((field, index) => {
        const label = argumentName(field, index);
        return (
          <Field key={index} label={label}>
            {field.kind === "flag" ? (
              <ToggleSwitch
                label={label}
                checked={field.enabled}
                onChange={(enabled) => change(index, { enabled })}
              />
            ) : field.kind === "text" ? (
              <input
                aria-label={label}
                className={settingsInputClass}
                value={field.value}
                disabled={!field.enabled}
                onChange={(event) =>
                  change(index, { value: event.target.value })
                }
              />
            ) : (
              <PathField
                center={center}
                label={label}
                value={field.value}
                change={(value) => change(index, { value })}
                directory={field.kind === "directory"}
                disabled={!field.enabled}
              />
            )}
          </Field>
        );
      })}
    </div>
  );
}

export function ProfileDialog({ center, script }: Props) {
  const initial = selectedProfile(script);
  const [profile, setProfile] = useState<RunProfile>(initial);
  const [copy, setCopy] = useState(false);
  const [remove, setRemove] = useState(false);
  const [outputs, setOutputs] = useState(initial.outputs.join("\n"));
  const close = () => center.show(null);
  const patch = (data: Partial<RunProfile>) =>
    setProfile((prev) => ({ ...prev, ...data }));
  const field = (index: number, data: Partial<ArgumentField>) =>
    patch({
      fields: profile.fields.map((item, i) =>
        index === i ? { ...item, ...data } : item,
      ),
    });
  function swap(i: number, j: number) {
    const fields = profile.fields.slice();
    const a = fields[i],
      b = fields[j];
    if (!a || !b) return;
    fields[i] = b;
    fields[j] = a;
    patch({ fields });
  }
  function save() {
    const name = cleanName(profile.name),
      cwd = profile.cwd.trim();
    if (
      script.profiles.some(
        (p) =>
          (copy || p.id !== profile.id) &&
          p.name.toLowerCase() === name.toLowerCase(),
      )
    )
      throw new Error("该方案名称已使用");
    const next = {
      ...profile,
      name,
      cwd,
      id: copy ? newId() : profile.id,
      outputs: outputs
        .split(/\r?\n/)
        .map((path) => path.trim())
        .filter(Boolean),
    };
    prepareProfile(next, script.language);
    center.changeScript(script.id, (s) => ({
      ...s,
      profileId: next.id,
      profiles: copy
        ? [...s.profiles, next]
        : s.profiles.map((p) => (p.id === next.id ? next : p)),
    }));
    close();
  }
  if (remove)
    return (
      <Dialog
        title="删除参数方案"
        danger
        close={() => setRemove(false)}
        confirm="删除"
        submit={() => {
          center.changeScript(script.id, (s) => {
            const profiles = s.profiles.filter((p) => p.id !== initial.id);
            if (!profiles[0]) throw new Error("至少保留一个参数方案");
            return { ...s, profiles, profileId: profiles[0].id };
          });
          close();
        }}
      >
        确定删除「{initial.name}」？运行记录不会被移除。
      </Dialog>
    );
  return (
    <Dialog
      title={copy ? "另存为参数方案" : "配置运行参数"}
      dirty={
        outputs !== initial.outputs.join("\n") ||
        (profile !== initial &&
          JSON.stringify(profile) !== JSON.stringify(initial))
      }
      close={close}
      submit={save}
      wide
    >
      <div className="sc-field-grid">
        <Field label="方案名称">
          <input
            className={dialogInputClass}
            aria-label="方案名称"
            value={profile.name}
            onChange={(event) => patch({ name: event.target.value })}
          />
        </Field>
        <Field label="超时时间（秒）">
          <input
            className={dialogInputClass}
            aria-label="超时时间（秒）"
            type="number"
            min={1}
            max={1800}
            step={1}
            value={profile.timeoutSeconds || ""}
            onChange={(event) =>
              patch({ timeoutSeconds: Number(event.target.value) })
            }
          />
        </Field>
      </div>
      <Field
        label="工作目录"
        hint="留空时使用临时目录，退出后清理。要保留写出的文件，请指定工作目录。源码以独立快照运行，从脚本自身路径导入的相邻文件不会一同复制。"
      >
        <PathField
          center={center}
          label="工作目录"
          directory
          value={profile.cwd}
          change={(cwd) => patch({ cwd })}
        />
      </Field>
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">命令行参数</span>
        <ActionButton
          tone="secondary"
          size="compact"
          leadingIcon={<PlusIcon />}
          onClick={() => patch({ fields: [...profile.fields, emptyField] })}
        >
          添加参数
        </ActionButton>
      </div>
      <p className="text-ui-sm text-ink-mute">
        按从上到下的顺序传入。选项名留空时只传值，无需加引号。参数会保存在本机，请勿填入密码或令牌。
      </p>
      {profile.fields.map((f, i) => (
        <div
          key={i}
          className="grid min-w-0 gap-2 rounded-control border border-line p-3"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ui-sm tabular-nums text-ink-mute">
              参数 {i + 1}
            </span>
            <Listbox
              label={`参数 ${i + 1} 类型`}
              options={kindOptions}
              value={f.kind}
              onChange={(value) =>
                field(i, { kind: value as ArgumentField["kind"] })
              }
            />
            <Checkbox
              label={`启用参数 ${i + 1}`}
              checked={f.enabled}
              onChange={(enabled) => field(i, { enabled })}
            />
            <div className="ml-auto flex gap-1">
              <IconButton
                aria-label={`上移参数 ${i + 1}`}
                disabled={!i}
                onClick={() => swap(i, i - 1)}
              >
                <ArrowUpIcon />
              </IconButton>
              <IconButton
                aria-label={`下移参数 ${i + 1}`}
                disabled={i === profile.fields.length - 1}
                onClick={() => swap(i, i + 1)}
              >
                <ArrowDownIcon />
              </IconButton>
              <IconButton
                aria-label={`删除参数 ${i + 1}`}
                onClick={() =>
                  patch({ fields: profile.fields.filter((_, j) => j !== i) })
                }
              >
                <TrashIcon />
              </IconButton>
            </div>
          </div>
          <div className="sc-field-grid">
            <input
              aria-label={`参数 ${i + 1} 显示名称`}
              placeholder="显示名称"
              value={f.label}
              className={dialogInputClass}
              onChange={(event) => field(i, { label: event.target.value })}
            />
            <input
              aria-label={`参数 ${i + 1} 选项名`}
              placeholder="选项名，例如 --input"
              className={dialogInputClass}
              value={f.option}
              onChange={(event) => field(i, { option: event.target.value })}
            />
          </div>
          {f.kind === "flag" ? null : f.kind === "text" ? (
            <input
              aria-label={`参数 ${i + 1} 值`}
              placeholder="参数值"
              className={dialogInputClass}
              value={f.value}
              onChange={(event) => field(i, { value: event.target.value })}
            />
          ) : (
            <PathField
              center={center}
              label={`参数 ${i + 1} 值`}
              directory={f.kind === "directory"}
              value={f.value}
              placeholder="选择或填写路径"
              change={(value) => field(i, { value })}
            />
          )}
        </div>
      ))}
      <Disclosure className="min-w-0" layout="row" summary="标准输入和运行产物">
        <div className="mt-3 grid gap-3">
          <Field
            label="标准输入"
            hint={
              script.language === "powershell"
                ? "按 UTF-8 写入后关闭。Windows PowerShell 5.1 读取中文前，可在脚本中设置 [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)。"
                : "按 UTF-8 原样提供给脚本，随后关闭输入流。"
            }
          >
            <textarea
              className={settingsTextareaClass}
              aria-label="标准输入"
              value={profile.stdin}
              onChange={(event) => patch({ stdin: event.target.value })}
            />
          </Field>
          <Field
            label="产物路径"
            hint="每行一个完整文件路径或相对于工作目录的路径。成功后登记已存在的文件。"
          >
            <textarea
              className={settingsTextareaClass}
              aria-label="产物路径"
              value={outputs}
              onChange={(event) => setOutputs(event.target.value)}
            />
          </Field>
        </div>
      </Disclosure>
      <div className="flex flex-wrap items-center gap-3">
        <Checkbox
          label="另存为新方案"
          checked={copy}
          onChange={(value) => {
            setCopy(value);
            if (value && profile.name === initial.name)
              patch({ name: limitName(initial.name, " 副本") });
            if (!value && profile.name === limitName(initial.name, " 副本"))
              patch({ name: initial.name });
          }}
        />

        {!copy && script.profiles.length > 1 && (
          <ActionButton
            className="ml-auto"
            size="compact"
            tone="danger"
            onClick={() => setRemove(true)}
          >
            删除方案
          </ActionButton>
        )}
      </div>
    </Dialog>
  );
}
