import { useLayoutEffect, useRef } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching, indentUnit } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import hljs from "highlight.js/lib/common";
import dos from "highlight.js/lib/languages/dos";
import powershell from "highlight.js/lib/languages/powershell";
import { editorTheme, sourceSyntax } from "../../../shared/ui/codeMirror.ts";
import type { ScriptLanguage } from "../../host/types.ts";

// 两个 Windows 语法独立注册，避免改变工作台其他代码预览的语言探测。
const windows = hljs.newInstance();
windows.registerLanguage("dos", dos);
windows.registerLanguage("powershell", powershell);

const syntax = {
  python: sourceSyntax("python"),
  node: sourceSyntax("javascript"),
  shell: sourceSyntax("bash"),
  powershell: sourceSyntax("powershell", { highlighter: windows }),
  batch: sourceSyntax("dos", { highlighter: windows }),
} satisfies Record<ScriptLanguage, Extension>;

interface Draft {
  value: string;
  language: ScriptLanguage;
}
type OnChange = (value: string, lines: number) => void;

function mount(parent: HTMLElement, initial: Draft, notify: OnChange) {
  let draft = initial;
  let pending: Draft | undefined;
  function state({ value, language }: Draft) {
    // CM 内部统一用 LF 定位光标。粘贴的混合换行由 CM 解析，写回时沿用文件原有分隔符。
    const eol =
      value.match(/\r\n?|\n/)?.[0] ?? (language === "batch" ? "\r\n" : "\n");
    return EditorState.create({
      doc: value,
      extensions: [
        editorTheme,
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        drawSelection(),
        bracketMatching(),
        EditorState.tabSize.of(4),
        indentUnit.of(language === "python" ? "    " : "  "),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.contentAttributes.of({
          "aria-label": "脚本源码",
          "aria-multiline": "true",
          spellcheck: "false",
          autocorrect: "off",
          autocapitalize: "off",
        }),
        syntax[language],
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || pending) return;
          const value = update.state.doc.sliceString(0, undefined, eol);
          if (value === draft.value) return;
          draft = { value, language };
          notify(value, update.state.doc.lines);
        }),
      ],
    });
  }

  const view = new EditorView({ parent, state: state(initial) });
  function sync(next: Draft) {
    // 本地编辑回显不重建视图，避免打断中文输入、选区和撤销栈。
    if (
      !pending &&
      next.value === draft.value &&
      next.language === draft.language
    )
      return;
    if (view.compositionStarted) {
      pending = next;
      return;
    }
    // 外部替换（如放弃草稿或恢复版本）不能通过撤销找回其他版本的输入。
    pending = undefined;
    draft = next;
    view.setState(state(next));
  }
  function compositionEnd() {
    // 让 CodeMirror 先消费组合输入的最后一次 DOM 变化。
    queueMicrotask(() => {
      if (pending) sync(pending);
    });
  }
  view.contentDOM.addEventListener("compositionend", compositionEnd);
  return {
    sync,
    destroy() {
      pending = undefined;
      view.contentDOM.removeEventListener("compositionend", compositionEnd);
      view.destroy();
    },
  };
}

export function ScriptCodeEditor({
  value,
  language,
  onChange,
}: Draft & { onChange: OnChange }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<ReturnType<typeof mount> | null>(null);
  const initial = useRef({ value, language });
  const notify = useRef(onChange);
  useLayoutEffect(() => {
    notify.current = onChange;
  }, [onChange]);
  useLayoutEffect(() => {
    if (!host.current) return;
    const instance = mount(host.current, initial.current, (next, lines) =>
      notify.current(next, lines),
    );
    editor.current = instance;
    return () => {
      editor.current = null;
      instance.destroy();
    };
  }, []);
  useLayoutEffect(() => {
    editor.current?.sync({ value, language });
  }, [value, language]);
  return (
    <div
      ref={host}
      className="min-h-0 min-w-0 flex-1 overflow-hidden rounded-control border border-line bg-base focus-within:border-accent-ink"
    />
  );
}
