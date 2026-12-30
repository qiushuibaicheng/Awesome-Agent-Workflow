import { expect, it, vi } from "vitest";
import {
  addFolder,
  addScript,
  applyProposal,
  availableName,
  checkSource,
  cleanName,
  defaultFileName,
  discardDraft,
  duplicateScript,
  emptyLibrary,
  fileLanguage,
  folderPath,
  limitName,
  maxSourceBytes,
  moveItem,
  removeItem,
  renameItem,
  requireScript,
  saveRevision,
  updateScript,
  validateFile,
} from "../../../src/plugins/scriptCenter/library/model.ts";
import {
  addImport,
  readScriptFile,
} from "../../../src/plugins/scriptCenter/library/imports.ts";
import { validateLibrary } from "../../../src/plugins/scriptCenter/library/storage.ts";
import { source, testHost } from "./fixture.ts";
import { scriptTitles } from "../../../src/plugins/scriptCenter/overview/titles.ts";

const example = {
  ...source,
  name: "构建",
  language: "python",
  folderId: null,
} as const;

it("拖动和重命名不会改变标识；禁止循环、孤儿及非空文件夹删除", () => {
  let lib = addFolder(emptyLibrary(), null, "常用");
  const parent = lib.folders[0]!.id;
  lib = addFolder(lib, parent, "编译");
  const child = lib.folders[1]!.id;
  lib = addScript(lib, example);
  const id = lib.scripts[0]!.id;
  lib = moveItem(lib, "script", id, child);
  lib = renameItem(lib, "folder", child, "构建与测试");
  expect(folderPath(lib.folders, requireScript(lib, id).folderId)).toEqual([
    "常用",
    "构建与测试",
  ]);
  expect(moveItem(lib, "script", id, child)).toBe(lib);
  expect(() => moveItem(lib, "folder", parent, child)).toThrow(/自身或子目录/);
  expect(() => moveItem(lib, "script", id, "missing")).toThrow(/不存在/);
  for (const folder of [parent, child])
    expect(() => removeItem(lib, "folder", folder)).toThrow(/移出/);
  expect(requireScript(validateLibrary(lib), id).revision.number).toBe(1);
});

it("在同一目录按大小写和 NFC 判断重名；不同目录独立", () => {
  let lib = addFolder(emptyLibrary(), null, "资料");
  const folderId = lib.folders[0]!.id;
  lib = addScript(lib, { ...example, name: "CAFÉ" });
  lib = addScript(lib, { ...example, folderId, name: "  cafe\u0301  " });
  const id = lib.scripts[1]!.id;
  expect(requireScript(lib, id).name).toBe("café");
  expect(() => moveItem(lib, "script", id, null)).toThrow(/同名/);
  expect(availableName(lib, "script", null, "café")).toBe("café (2)");
  lib = updateScript(lib, id, (s) => ({ ...s, name: " e\u0301 " }));
  expect(requireScript(validateLibrary(lib), id).name).toBe("é");
  expect(() => updateScript(lib, id, (s) => ({ ...s, id: "other" }))).toThrow(
    /标识/,
  );
});

it.each([
  "",
  "  ",
  ".",
  "..",
  "x/1",
  "x\\1",
  "\nA\0B",
  "a".repeat(97),
  "x\ud800",
])("拒绝无效名称 %j", (name) => {
  expect(() => cleanName(name)).toThrow();
});

it("接近名称长度上限时扩展名、序号与副本后缀不切断 Unicode 字符", () => {
  const full = "测".repeat(92) + "📐📏";
  const file = defaultFileName(full, "python");
  expect(file).toBe("测".repeat(92) + ".py");
  expect(defaultFileName("  数据 * 测试  ", "shell")).toBe("数据_测试.sh");
  expect(limitName(full, " 副本")).toBe("测".repeat(92) + " 副本");
  const lib = addScript(emptyLibrary(), {
    ...example,
    name: full,
    fileName: file,
  });
  const copy = duplicateScript(lib, lib.scripts[0]!.id);
  expect(validateLibrary(copy).scripts[1]!.name).toContain(" 副本");
  expect(cleanName(availableName(lib, "script", null, full))).toContain(" (2)");
});

it.each(["py", ".py", "bad.py.exe", "no_extension", "abc."])(
  "仅按有效扩展名接受导入 %s",
  (file) => {
    expect(fileLanguage(file)).toBeUndefined();
    expect(() => validateFile(file, "python")).toThrow();
  },
);
it("导入本地文件时保留工作目录、去掉 BOM，名称冲突时新增副本", async () => {
  const input = await readScriptFile(
    testHost().files,
    "C:\\中文 目录\\demo.PY",
  );
  const lib = addImport(
    addScript(emptyLibrary(), { ...example, name: "demo" }),
    { ...input, source: "\uFEFF" + input.source },
    null,
  );
  const imported = lib.scripts[1]!;
  expect(imported.name).toBe("demo (2)");
  expect(imported.profiles[0]?.cwd).toBe("C:/中文 目录");
  expect(imported.revision.source).toBe(source.source);
  expect(imported.previous).toEqual([]);
});
it("按编码后的字节数限制源码，过滤二进制内容及空白", () => {
  for (const code of ["\t\n", "hello\0"])
    expect(() => checkSource(code)).toThrow("脚本内容为空或包含二进制数据");
  for (const exact of [
    "a".repeat(maxSourceBytes),
    "汉".repeat(Math.floor(maxSourceBytes / 3)) + "a",
    "🌱".repeat(maxSourceBytes / 4),
    "a".repeat(maxSourceBytes - 3) + "\ud800",
  ]) {
    expect(() => checkSource(exact)).not.toThrow();
    expect(() => checkSource(exact + "a")).toThrow("256 KiB");
  }
});
it("长度足以判断时不为每个脚本版本分配编码结果", () => {
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  try {
    checkSource("汉".repeat(Math.floor(maxSourceBytes / 3)));
    expect(() => checkSource("a".repeat(maxSourceBytes + 1))).toThrow(
      "256 KiB",
    );
    expect(encode).not.toHaveBeenCalled();
  } finally {
    encode.mockRestore();
  }
});
it("连续采纳后仍可还原手写草稿，副本不带原稿备份，保存版本后清理", () => {
  const lib = addScript(emptyLibrary(), example);
  const id = lib.scripts[0]!.id;
  const manual = { ...requireScript(lib, id), draft: "print('手写')" };
  const first = applyProposal(manual, "print('回复一')");
  const second = applyProposal(first, "print('回复二')");
  expect(applyProposal(second, second.draft!)).toBe(second);
  const saved = validateLibrary(
    JSON.parse(JSON.stringify(updateScript(lib, id, () => second))),
  );
  const loaded = requireScript(saved, id);
  expect(discardDraft(loaded).draft).toBe(manual.draft);
  expect(loaded.revision).toEqual(manual.revision);
  expect(
    duplicateScript(saved, id).scripts[1]!.draftBeforeAssistant,
  ).toBeUndefined();
  const committed = saveRevision(loaded, loaded.draft!, "根据建议修改");
  expect(committed.draftBeforeAssistant).toBeUndefined();
  expect(committed.draft).toBeUndefined();
  expect(committed.previous).toEqual([manual.revision]);
  expect(committed.revision.number).toBe(2);
});
it("即使采纳内容与已保存版本相同，仍能找回空的手写草稿", () => {
  const script = addScript(emptyLibrary(), example).scripts[0]!;
  const updated = applyProposal(
    { ...script, draft: "" },
    script.revision.source,
  );
  expect(updated.draft).toBeUndefined();
  expect(discardDraft(updated).draft).toBe("");
});
it("最近十五份历史在多次修改和恢复后按编号倒序，恢复也作为新版本", () => {
  let script = addScript(emptyLibrary(), example).scripts[0]!;
  for (let i = 2; i <= 35; i++)
    script = saveRevision(script, "print(" + i + ")", "更新");
  expect(script.previous.map((v) => v.number)).toEqual(
    Array.from({ length: 15 }, (_, i) => 34 - i),
  );
  script = saveRevision(script, script.previous.at(-1)!.source, "恢复");
  expect(script.revision.source).toBe("print(20)");
  expect(script.revision.number).toBe(36);
  expect(script.previous[0]?.number).toBe(35);
  expect(
    saveRevision(script, script.revision.source, "无需创建").revision,
  ).toEqual(script.revision);
});
it("首五个自动进入常用，复制不会擅自增加收藏和常用", () => {
  let lib = emptyLibrary();
  for (let i = 0; i < 8; i++)
    lib = addScript(lib, { ...example, name: "测试" + i });
  const id = lib.scripts[0]!.id;
  lib = duplicateScript(
    updateScript(lib, id, (s) => ({ ...s, favorite: true })),
    id,
  );
  expect(lib.scripts.filter((s) => s.pinned)).toHaveLength(5);
  expect(lib.scripts.filter((s) => s.favorite)).toHaveLength(1);
  expect(lib.scripts.at(-1)?.id).not.toBe(id);
});

it("只有跨目录重名时才显示全路径，移走或改名后立即变化", () => {
  let lib = addFolder(emptyLibrary(), null, "线上");
  lib = addFolder(lib, lib.folders[0]!.id, "日志");
  lib = addScript(lib, example);
  lib = addScript(lib, { ...example, folderId: lib.folders[1]!.id });
  lib = addScript(lib, { ...example, name: "校验" });
  const [root, other, unique] = lib.scripts;
  const titles = scriptTitles(lib);
  expect(titles.get(root!.id)).toBe("构建 · 我的脚本");
  expect(titles.get(other!.id)).toBe("构建 · 线上 / 日志");
  expect(titles.get(unique!.id)).toBe("校验");
  const updated = renameItem(lib, "script", other!.id, "发布");
  expect(scriptTitles(updated).get(root!.id)).toBe("构建");
});
