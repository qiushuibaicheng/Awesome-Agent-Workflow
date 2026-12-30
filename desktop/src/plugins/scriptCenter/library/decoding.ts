import { checkSource, fileLanguage, maxSourceBytes } from "./model.ts";

type Encoding = "utf-8" | "utf-16le" | "utf-16be" | "gb18030";
export interface ScriptText {
  readonly source: string;
  /** 只在非 UTF-8 导入确认中展示。 */
  readonly conversion?: string;
}

export function checkScriptSize(bytes: number) {
  if (bytes > maxSourceBytes) throw new Error("单个脚本不能超过 256 KiB");
}

function decode(bytes: Uint8Array, encoding: Encoding) {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new Error("无法完整解码，请另存为 UTF-8 后再导入");
  }
}

// Python 只从前两行的注释读取编码。除该声明以外，不重写源码。
function declaration(text: string) {
  const header = /^[ \t\f]*#[^\r\n]*?coding[:=][ \t]*([-\w.]+)/;
  const [first = "", second = ""] = text.split(/\r\n|\n|\r/, 2);
  const match = first.match(header);
  if (match) return { name: match[1]!, at: match[0].length - match[1]!.length };
  if (!/^[ \t\f]*(?:#|$)/.test(first)) return;
  const next = second.match(header);
  if (!next) return;
  const start =
    first.length +
    (text[first.length] === "\r" && text[first.length + 1] === "\n" ? 2 : 1);
  return { name: next[1]!, at: start + next[0].length - next[1]!.length };
}

function label(value: string) {
  return value.toLowerCase().replace(/[-_.]/g, "");
}
function chinese(value: string) {
  return /^(?:gbk|gb2312|gb18030|cp936|ms936)$/.test(label(value));
}
function detect(bytes: Uint8Array, python: boolean): Encoding {
  if (bytes[0] === 255 && bytes[1] === 254) return "utf-16le";
  if (bytes[0] === 254 && bytes[1] === 255) return "utf-16be";
  if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) return "utf-8";
  if (python) {
    const coding = declaration(new TextDecoder().decode(bytes))?.name;
    if (coding && chinese(coding)) return "gb18030";
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "utf-8";
  } catch {
    return "gb18030";
  }
}

/** 两种宿主都先完整、严格解码，再校验转换后快照的上限。非 UTF-8 需用户预览确认。 */
export function scriptText(fileName: string, bytes: Uint8Array): ScriptText {
  checkScriptSize(bytes.length);
  const lang = fileLanguage(fileName);
  if (!lang)
    throw new Error("仅支持 Python、Node.js、PowerShell、批处理及 Shell 脚本");
  const encoding = detect(bytes, lang === "python");
  let source = decode(bytes, encoding);
  if (/(?![\t\r\n\f])\p{Cc}/u.test(source))
    throw new Error("文件包含二进制数据或不可见控制字符");
  let conversion =
    encoding === "utf-8"
      ? undefined
      : encoding === "gb18030"
        ? "GB18030 / GBK"
        : encoding === "utf-16le"
          ? "UTF-16 LE"
          : "UTF-16 BE";
  const coding = lang === "python" ? declaration(source) : undefined;
  if (coding && !/^(?:utf8|utf8sig)$/.test(label(coding.name))) {
    if (chinese(coding.name) && encoding === "gb18030") {
      source =
        source.slice(0, coding.at) +
        "utf-8" +
        source.slice(coding.at + coding.name.length);
      conversion += " · Python 编码声明已改为 utf-8";
    } else if (!(
      label(coding.name) === "ascii" && /^\p{ASCII}*$/u.test(source)
    )) {
      throw new Error(
        "Python 文件声明为 " + coding.name + "，请将文件和编码声明统一为 UTF-8",
      );
    }
  }
  checkSource(source);
  return conversion ? { source, conversion } : { source };
}
