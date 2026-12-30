import { expect, it } from "vitest";
import {
  addFolder,
  addScript,
  emptyLibrary,
  saveRevision,
  updateScript,
} from "../../../src/plugins/scriptCenter/library/model.ts";
import {
  parseBackup,
  recoveryName,
  restoreCopies,
} from "../../../src/plugins/scriptCenter/library/recovery.ts";
import { validateLibrary } from "../../../src/plugins/scriptCenter/library/storage.ts";
import { ready, source, testHost } from "./fixture.ts";

function setup() {
  const first = addFolder(emptyLibrary(), null, "研发");
  const second = addFolder(first, first.folders[0]!.id, "服务");
  const library = addScript(second, {
    ...source,
    language: "python",
    name: "打包",
    folderId: second.folders[1]!.id,
  });
  const more = addScript(library, {
    ...source,
    name: "无关",
    folderId: null,
    language: "python",
  });
  const id = more.scripts[0]!.id;
  const data = updateScript(more, id, (s) => ({
    ...saveRevision(s, "print(2)", "版本 2"),
    draft: "print(3)",
    draftBeforeAssistant: "print(4)",
    interpreter: "C:/旧环境/python.exe",
    favorite: true,
    pinned: true,
    profiles: s.profiles.map((p) => ({
      ...p,
      cwd: "C:/库",
      stdin: "示例文本",
    })),
  }));
  return { data, id };
}

it("从导出副本找回单份脚本时，保留目录、历史和草稿，使用全新身份，不恢复解释器或信任", async () => {
  const { data, id } = setup();
  const host = testHost();
  let json = "";
  const center = await ready({
    ...host,
    dialogs: {
      ...host.dialogs,
      saveFile: () => Promise.resolve("C:/模拟备份.json"),
    },
    skills: {
      writeTextFile: (_, text) => {
        json = text;
        return Promise.resolve();
      },
    },
  });
  center.change(() => data);
  await center.flush();
  await center.backup();
  const library = parseBackup(json);
  const previous = center.state().library;
  const pick = new Set([id]);
  const got = restoreCopies(previous, library, pick, recoveryName(previous));
  expect(got.scripts).toHaveLength(3);
  expect(got.folders.map((f) => f.name)).toEqual([
    "研发",
    "服务",
    "找回的脚本",
    "研发",
    "服务",
  ]);
  expect(got.folders[3]?.parentId).toBe(got.folders[2]?.id);
  expect(got.folders[4]?.parentId).toBe(got.folders[3]?.id);
  const item = got.scripts[2]!;
  expect(item.id).not.toBe(id);
  expect(item).toMatchObject({
    name: "打包",
    folderId: got.folders[4]!.id,
    pinned: false,
    favorite: false,
    interpreter: "",
    draft: "print(3)",
    draftBeforeAssistant: "print(4)",
    revision: { number: 2, source: "print(2)" },
    previous: [{ number: 1 }],
    profiles: [{ cwd: "C:/库", stdin: "示例文本" }],
  });
  expect(got.scripts[0]).toBe(previous.scripts[0]);
  expect(recoveryName(got)).toBe("找回的脚本 (2)");
  expect(validateLibrary(got)).toEqual(got);
  center.change(() => got);
  await center.flush();
  await center.reload();
  expect(center.state().library).toEqual(got);
  expect(center.state().runs).toEqual([]);
  expect(center.state().view.layouts).toHaveLength(0);
  center.dispose();
});
it("非法副本不能覆盖已有脚本，也不能在错误里泄漏脚本内容", () => {
  const { data, id } = setup();
  const script = data.scripts[0]!;
  const invalid = [
    { schema: 2, library: data },
    {
      schema: 1,
      library: { ...data, scripts: [script, { ...script, id: "repeated" }] },
    },
    {
      schema: 1,
      library: {
        ...data,
        scripts: [{ ...script, previous: [script.revision] }],
      },
    },
    { schema: 1, library: { ...data, folders: [] } },
    {
      schema: 1,
      library: {
        ...data,
        folders: data.folders.map((f) => ({ ...f, parentId: f.id })),
      },
    },
    { schema: 1, library: { ...data, scripts: [{ ...script, profiles: [] }] } },
    null,
  ];
  for (const value of invalid)
    expect(() => parseBackup(JSON.stringify(value))).toThrow(/完整 JSON/);
  expect(() => parseBackup('{"private script"')).toThrow(/^((?!private).)*$/);
  expect(() => restoreCopies(data, data, new Set(), "旧")).toThrow(/选择/);
  expect(() => restoreCopies(data, data, new Set([id]), "研发")).toThrow(
    /同名/,
  );
  expect(data.folders).toHaveLength(2);
  expect(data.scripts).toHaveLength(2);
});

it("脚本伪装成文件夹仍会查重，找回时只写入已知字段", () => {
  const { data, id } = setup();
  const script = data.scripts[0]!;
  const json = (scripts: unknown[]) =>
    JSON.stringify({ schema: 1, library: { ...data, scripts } });
  expect(() =>
    parseBackup(json([script, { ...script, id: "copy", parentId: null }])),
  ).toThrow(/完整 JSON/);
  const field = {
    kind: "text",
    label: "文本",
    value: "正文",
    option: "--message",
    enabled: true,
    extra: "drop-me",
  };
  const modified = {
    ...script,
    revision: { ...script.revision, extra: "drop-me" },
    previous: script.previous.map((r) => ({ ...r, extra: "drop-me" })),
    profiles: script.profiles.map((p) => ({
      ...p,
      extra: "drop-me",
      fields: [field],
    })),
  };
  const result = restoreCopies(
    emptyLibrary(),
    parseBackup(json([modified])),
    new Set([id]),
    "拷贝",
  );
  expect(JSON.stringify(result)).not.toContain("drop-me");
  expect(result.scripts[0]?.profiles[0]?.fields[0]?.value).toBe("正文");
  expect(() =>
    parseBackup(
      json([
        {
          ...script,
          revision: { ...script.revision, savedAt: Number.MAX_SAFE_INTEGER },
        },
      ]),
    ),
  ).toThrow(/完整 JSON/);
});

it("深目录按父链核对，含共享祖先的后置回环和找不到的父级都不能进入脚本库", () => {
  const depth = 3000;
  const folders = Array.from({ length: depth }, (_, i) => ({
    id: String(i),
    name: "本地" + i,
    parentId: i === depth - 1 ? null : String(i + 1),
  }));
  const nested = { ...emptyLibrary(), folders };
  expect(validateLibrary(nested).folders).toHaveLength(depth);
  expect(() =>
    parseBackup(JSON.stringify({ schema: 1, library: nested })),
  ).toThrow(/完整 JSON/);
  for (const link of ["1", "missing"]) {
    const invalid = {
      ...nested,
      folders: folders.map((f, i) =>
        i === depth - 1 ? { ...f, parentId: link } : f,
      ),
    };
    expect(() => validateLibrary(invalid)).toThrow();
  }
});
