import type { Extension, Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import hljs from "highlight.js/lib/common";

export const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--color-ink)",
    backgroundColor: "var(--color-base)",
    fontSize: "var(--text-ui-base)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily: "var(--font-mono)",
    lineHeight: "1.75",
  },
  ".cm-content": { caretColor: "var(--color-ink)", padding: "8px 0" },
  ".cm-line": { padding: "0 12px" },
  ".cm-gutters": {
    backgroundColor: "var(--color-base)",
    color: "var(--color-ink-subtlest)",
    borderRight: "none",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    minWidth: "3ch",
    padding: "0 8px 0 12px",
    fontSize: "var(--text-ui-sm)",
    lineHeight: "calc(var(--text-ui-base) * 1.75)",
    fontVariantNumeric: "tabular-nums",
  },
  ".cm-foldGutter": { width: "max(20px, calc(var(--ui-icon-unit) * 20))" },
  ".cm-foldGutter .cm-gutterElement": { textAlign: "center" },
  // Opacity keeps the fold target and its width stable while the pointer moves.
  ".cm-foldGutter span[data-hint]": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "max(16px, calc(var(--ui-icon-unit) * 16))",
    height: "max(16px, calc(var(--ui-icon-unit) * 16))",
    padding: "0",
    borderRadius: "var(--radius-control)",
    verticalAlign: "middle",
    fontSize: "0",
    color: "var(--color-ink-subtle)",
    opacity: "0",
  },
  ".cm-foldGutter span[data-hint]::before": {
    content: '""',
    width: "calc(var(--ui-icon-unit) * 4)",
    height: "calc(var(--ui-icon-unit) * 4)",
    borderRight: "1.5px solid currentColor",
    borderBottom: "1.5px solid currentColor",
    transform: "translateY(-1px) rotate(45deg)",
  },
  '.cm-gutters:hover .cm-foldGutter span[data-hint], .cm-foldGutter span[data-hint="展开此处"]':
    { opacity: "1" },
  '.cm-foldGutter span[data-hint="展开此处"]::before': {
    transform: "translateX(-1px) rotate(-45deg)",
  },
  ".cm-foldGutter span[data-hint]:hover": {
    color: "var(--color-ink)",
    backgroundColor: "var(--color-selected)",
  },
  "@media (hover: none)": {
    ".cm-foldGutter span[data-hint]": { opacity: "1" },
  },
  ".cm-cursor": { borderLeftColor: "var(--color-ink)" },
  // CodeMirror draws selection rectangles behind the text and line decorations.
  // An opaque active line masks the selection in the light theme.
  ".cm-activeLine": {
    backgroundColor: "color-mix(in srgb, var(--color-ink) 6%, transparent)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--color-ink)",
    fontWeight: "500",
  },
  ".cm-selectionBackground": {
    backgroundColor:
      "color-mix(in srgb, var(--color-accent-ink) 25%, var(--color-base))",
  },
  // Match the focused drawSelection layer, including its built-in light theme.
  "&.cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
    {
      backgroundColor:
        "color-mix(in srgb, var(--color-accent-ink) 30%, var(--color-base))",
    },
  ".cm-selectionMatch": {
    backgroundColor: "color-mix(in srgb, var(--color-ok-ink) 12%, transparent)",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "transparent",
    outline: "1px solid var(--color-accent-ink)",
    outlineOffset: "-1px",
  },
  ".cm-panels": {
    color: "var(--color-ink)",
    backgroundColor: "var(--color-surface)",
    borderColor: "var(--color-line)",
  },
  ".cm-textfield": {
    color: "var(--color-ink)",
    backgroundColor: "var(--color-base)",
    borderColor: "var(--color-line)",
  },
  ".cm-button": {
    color: "var(--color-ink)",
    backgroundImage: "none",
    backgroundColor: "var(--color-raised)",
    borderColor: "var(--color-line)",
  },
});

// 保持行内的文字归 CM 管理。高亮器只提供可见区的样式区间，绝不挂载其 HTML。
export function sourceSyntax(
  language: string,
  {
    highlighter = hljs,
    tokenClass,
  }: {
    highlighter?: typeof hljs;
    tokenClass?: (
      node: HTMLElement,
      start: number,
      marks: Range<Decoration>[],
    ) => string | undefined;
  } = {},
): Extension {
  const supported = highlighter.getLanguage(language);
  function build(view: EditorView) {
    const marks: Range<Decoration>[] = [];
    const doc = view.state.doc;
    for (const { from, to } of view.visibleRanges) {
      for (let at = from; at <= to;) {
        const line = doc.lineAt(at);
        const start = Math.max(at, line.from);
        const end = Math.min(to, line.to);
        if (end > start)
          marks.push(
            Decoration.mark({ tagName: "code", class: "pl-2" }).range(
              start,
              end,
            ),
          );
        at = line.to + 1;
      }
    }
    return Decoration.set(marks, true);
  }
  function tokens(view: EditorView) {
    const marks: Range<Decoration>[] = [];
    if (!supported) return Decoration.none;
    const template = document.createElement("template");
    const doc = view.state.doc;
    function highlight(from: number, to: number) {
      const text = doc.sliceString(from, to);
      try {
        template.innerHTML = highlighter.highlight(text, {
          language,
          ignoreIllegals: true,
        }).value;
      } catch {
        // 语法不支持或高亮失败时保留可编辑的原始文本。
        return;
      }
      if (template.content.textContent !== text) return;
      let offset = from;
      function visit(node: Node) {
        const start = offset;
        if (node.nodeType === Node.TEXT_NODE)
          offset += node.textContent?.length ?? 0;
        else for (const child of node.childNodes) visit(child);
        if (node instanceof HTMLElement && node.className && offset > start) {
          const className = tokenClass?.(node, start, marks) ?? node.className;
          marks.push(
            Decoration.mark({ class: className }).range(start, offset),
          );
        }
      }
      visit(template.content);
    }
    for (const { from, to } of view.visibleRanges) {
      // 优先沿行边界切块。单行很长时按 UTF-16 安全边界继续，不能遗漏尾部。
      for (let start = from; start < to;) {
        let end = Math.min(start + 32768, to);
        if (end < to) {
          const boundary = doc.lineAt(end).from;
          if (boundary > start) end = boundary;
          else if (/[\uD800-\uDBFF]/.test(doc.sliceString(end - 1, end))) end--;
        }
        highlight(start, end);
        start = end;
      }
    }
    return Decoration.set(marks, true);
  }
  return [
    EditorView.outerDecorations.of(build),
    ViewPlugin.fromClass(
      class {
        decorations;
        constructor(view: EditorView) {
          this.decorations = tokens(view);
        }
        update(update: ViewUpdate) {
          if (update.docChanged || update.viewportChanged)
            this.decorations = tokens(update.view);
        }
      },
      { decorations: (p) => p.decorations },
    ),
  ];
}
