import { runLabels } from "../runs/format.ts";
import { useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { describeUnknownError } from "../../../shared/errors.ts";
import { ConfirmationDialog } from "../../../shared/ui/ConfirmationDialog.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { PlayIcon, SquareIcon, XIcon } from "../../../shared/ui/icons.tsx";
import type { ScriptCenter } from "../library/state.ts";
import type { LibraryScript, ScriptRun } from "../types.ts";

export function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-ui-base text-ink">
      <span className="font-medium">{label}</span>
      {children}
      {hint && (
        <span className="text-ui-sm leading-relaxed text-ink-mute">{hint}</span>
      )}
    </div>
  );
}
export function Dialog({
  title,
  close,
  submit,
  confirm = "保存",
  danger = false,
  canSubmit = true,
  cancel = "取消",
  dirty = false,
  children,
  wide = false,
}: {
  title: string;
  close: () => void;
  submit?: () => void | Promise<void>;
  confirm?: string;
  cancel?: string;
  dirty?: boolean;
  danger?: boolean;
  canSubmit?: boolean;
  wide?: boolean;
  children: ReactNode;
}) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [discard, setDiscard] = useState(false);
  const dismiss = () => (dirty ? setDiscard(true) : close());
  async function apply() {
    if (!submit || pending || !canSubmit) return;
    setPending(true);
    setError("");
    try {
      await submit();
    } catch (cause) {
      setError(describeUnknownError(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <ModalShell
      label={title}
      size={wide ? "form" : "dialog"}
      onDismiss={dismiss}
    >
      <PageHeader
        title={title}
        size="section"
        bordered
        actions={
          <IconButton aria-label="关闭" iconSize="dialog" onClick={dismiss}>
            <XIcon />
          </IconButton>
        }
      />
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-6 py-5 text-ui-base text-ink-soft">
        {children}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line px-6 py-3">
        {error && (
          <span
            role="alert"
            className="mr-auto min-w-0 text-ui-sm break-words text-danger-ink"
          >
            {error}
          </span>
        )}
        <ActionButton tone="ghost" size="dialog" onClick={dismiss}>
          {submit ? cancel : "关闭"}
        </ActionButton>
        {submit && (
          <ActionButton
            tone={danger ? "danger-solid" : "primary"}
            size="dialog"
            disabled={pending || !canSubmit}
            onClick={() => void apply()}
          >
            {confirm}
          </ActionButton>
        )}
      </footer>
      {discard && (
        <ConfirmationDialog
          role="alertdialog"
          label="放弃未保存的修改"
          title="放弃未保存的修改？"
          cancelLabel="继续编辑"
          confirmLabel="放弃修改"
          onCancel={() => setDiscard(false)}
          onConfirm={close}
        >
          关闭后，本次在「{title}」里填写的内容将丢失。
        </ConfirmationDialog>
      )}
    </ModalShell>
  );
}
export function RunButton({
  center,
  script,
  compact = false,
  displayName,
  origin = "overview",
}: {
  center: ScriptCenter;
  script: LibraryScript;
  compact?: boolean;
  displayName?: string;
  origin?: ScriptRun["origin"];
}) {
  const active = useStore(center.store, (s) => s.active);
  const running = active?.scriptId === script.id;
  const disabled = !!active && (!running || active.isStopping);
  const label = running ? (active.isStopping ? "正在停止" : "停止") : "运行";
  const title =
    active && !running
      ? "请先等当前脚本结束"
      : label + " " + (displayName ?? script.name);
  const icon = running ? <SquareIcon /> : <PlayIcon />;
  const execute = () =>
    running ? center.stop() : void center.requestRun(script.id, origin);
  return compact ? (
    <IconButton
      aria-label={title}
      data-hint={title}
      disabled={disabled}
      onClick={execute}
    >
      {icon}
    </IconButton>
  ) : (
    <ActionButton
      size="regular"
      tone={running ? "danger" : "primary"}
      leadingIcon={icon}
      aria-label={
        displayName && displayName !== script.name ? title : undefined
      }
      disabled={disabled}
      onClick={execute}
      data-hint={title}
    >
      {label}
    </ActionButton>
  );
}
export function RunStatus({ status }: { status: ScriptRun["status"] }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-ui-sm whitespace-nowrap ${status === "success" ? "text-ok-ink" : status === "stopped" ? "text-ink-mute" : "text-danger-ink"}`}
    >
      <span
        aria-hidden="true"
        className="h-1.5 w-1.5 rounded-pill bg-current"
      />
      {runLabels[status]}
    </span>
  );
}
