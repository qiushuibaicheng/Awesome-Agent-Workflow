import { StrictMode, useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { redo, undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { expect, it, vi } from "vitest";
import { useStore } from "zustand";
import { Detail } from "../../../src/plugins/scriptCenter/ui/Detail.tsx";
import { ScriptCodeEditor } from "../../../src/plugins/scriptCenter/ui/ScriptCodeEditor.tsx";
import type { ScriptLanguage } from "../../../src/plugins/host/types.ts";
import { ready, source } from "./fixture.ts";

function editor() {
  const input = screen.getByRole("textbox", { name: "脚本源码" });
  const view = EditorView.findFromDOM(input);
  if (!view) throw new Error("未找到脚本编辑器");
  return view;
}

it.each<[ScriptLanguage, string, string]>([
  ["python", 'print("中文")', "print"],
  ["node", "const n = 1;", "const"],
  ["shell", 'echo "$HOME"', "echo"],
  ["powershell", "Write-Output '好'", "Write-Output"],
  ["batch", "@echo off", "echo"],
])("%s 有独立的语法高亮和行号，不改动源码", (language, value, token) => {
  const changed = vi.fn();
  render(
    <ScriptCodeEditor language={language} value={value} onChange={changed} />,
  );
  const view = editor();
  expect(view.contentDOM).toHaveAttribute("aria-multiline", "true");
  expect(view.dom.querySelector(".cm-lineNumbers")).toBeInTheDocument();
  expect(view.contentDOM.querySelector('[class^="hljs-"]')).toHaveTextContent(
    token,
  );
  expect(view.state.doc.toString()).toBe(value);
  expect(changed).not.toHaveBeenCalled();
});

it("粘贴按原文件 CRLF 还原换行，输入回显不重置光标或撤销历史", () => {
  const changed = vi.fn();
  function Controlled() {
    const [value, setValue] = useState("\uFEFF# 文件\r\n");
    return (
      <ScriptCodeEditor
        language="python"
        value={value}
        onChange={(text, lines) => {
          changed(text, lines);
          setValue(text);
        }}
      />
    );
  }
  render(
    <StrictMode>
      <Controlled />
    </StrictMode>,
  );
  const view = editor();
  act(() => view.dispatch({ selection: { anchor: view.state.doc.length } }));
  fireEvent.paste(view.contentDOM, {
    clipboardData: { getData: () => 'print("中文🌱")\n# 二\r\n# 三' },
  });
  const after = '\uFEFF# 文件\r\nprint("中文🌱")\r\n# 二\r\n# 三';
  expect(changed).toHaveBeenCalledExactlyOnceWith(after, 4);
  expect(editor()).toBe(view);
  expect(view.state.doc.lines).toBe(4);
  expect(view.state.selection.main.head).toBe(view.state.doc.length);
  act(() => {
    expect(undo(view)).toBe(true);
  });
  expect(changed).toHaveBeenLastCalledWith("\uFEFF# 文件\r\n", 2);
  act(() => {
    expect(redo(view)).toBe(true);
  });
  expect(changed).toHaveBeenLastCalledWith(after, 4);
});

it("详情行数与编辑器一致，覆盖混合换行、空草稿和外部替换", async () => {
  const center = await ready();
  center.importFiles([{ ...source, source: "# 甲\r# 乙\r\n# 丙\n" }], null);
  await center.flush();
  const id = center.state().selectedId!;
  function Current() {
    const script = useStore(center.store, (s) => s.library.scripts[0]!);
    return <Detail center={center} script={script} />;
  }
  const page = render(<Current />);
  await screen.findByRole("textbox", { name: "脚本源码" });
  const view = editor();
  expect(view.state.doc.lines).toBe(4);
  expect(screen.getByText(/· 4 行$/)).toBeVisible();
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length } }));
  expect(screen.getByText(/· 1 行$/)).toBeVisible();
  act(() => view.dispatch({ changes: { from: 0, insert: "# 好\n\n" } }));
  expect(screen.getByText(/· 3 行$/)).toBeVisible();
  act(() => center.changeScript(id, (s) => ({ ...s, draft: "# 新版\r\n" })));
  expect(view.state.doc.lines).toBe(2);
  expect(screen.getByText(/· 2 行$/)).toBeVisible();
  page.unmount();
  center.dispose();
});

it("外部版本替换不触发 onChange，更新语言和回调后旧版本不可撤销", () => {
  const first = vi.fn();
  const next = vi.fn();
  const ui = render(
    <ScriptCodeEditor language="node" value="let n" onChange={first} />,
  );
  const view = editor();
  act(() => view.dispatch({ changes: { from: 5, insert: " = 1;" } }));
  expect(first).toHaveBeenLastCalledWith("let n = 1;", 1);
  ui.rerender(
    <ScriptCodeEditor language="batch" value="@echo 新版" onChange={next} />,
  );
  expect(editor()).toBe(view);
  expect(view.contentDOM.querySelector(".hljs-built_in")).toHaveTextContent(
    "echo",
  );
  expect(undo(view)).toBe(false);
  expect(next).not.toHaveBeenCalled();
  act(() =>
    view.dispatch({
      changes: { from: view.state.doc.length, insert: "\nexit" },
    }),
  );
  expect(next).toHaveBeenCalledExactlyOnceWith("@echo 新版\r\nexit", 2);
  expect(first).toHaveBeenCalledTimes(1);
});

it("合成中文时不中断输入，切换草稿后旧输入不能覆盖新版本", async () => {
  const changed = vi.fn();
  const ui = render(
    <ScriptCodeEditor language="node" value="// " onChange={changed} />,
  );
  const view = editor();
  fireEvent.compositionStart(view.contentDOM);
  expect(view.compositionStarted).toBe(true);
  act(() =>
    view.dispatch({
      changes: { from: 3, insert: "测试" },
      userEvent: "input.type.compose",
    }),
  );
  expect(changed).toHaveBeenCalledExactlyOnceWith("// 测试", 1);
  ui.rerender(
    <ScriptCodeEditor language="node" value="// 测试" onChange={changed} />,
  );
  expect(view.compositionStarted).toBe(true);
  ui.rerender(
    <ScriptCodeEditor language="node" value="// 新版本" onChange={changed} />,
  );
  expect(view.state.doc.toString()).toBe("// 测试");
  act(() =>
    view.dispatch({
      changes: { from: 5, insert: "中" },
      userEvent: "input.type.compose",
    }),
  );
  await act(async () => {
    fireEvent.compositionEnd(view.contentDOM);
    await Promise.resolve();
  });
  expect(view.state.doc.toString()).toBe("// 新版本");
  expect(changed).toHaveBeenCalledTimes(1);
});

it("长行、跨分片的代理对及看似 HTML 的文本保持可编辑，不注入页面", () => {
  const changed = vi.fn();
  const source =
    "// " +
    "x".repeat(32764) +
    "🌱" +
    "y".repeat(35000) +
    '\nconst s = "<img src=x>";';
  const { unmount } = render(
    <ScriptCodeEditor language="node" value={source} onChange={changed} />,
  );
  const view = editor();
  // CodeMirror 会给超长行加无 src 的 cm-widgetBuffer 占位。
  expect(view.contentDOM.querySelector("img[src]")).toBeNull();
  act(() =>
    view.dispatch({ changes: { from: source.length, insert: "\n// 结束" } }),
  );
  expect(changed).toHaveBeenCalledExactlyOnceWith(source + "\n// 结束", 3);
  unmount();
  expect(view.dom.isConnected).toBe(false);
});
