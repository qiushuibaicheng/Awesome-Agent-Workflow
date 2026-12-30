import { expect, it, vi } from "vitest";
import {
  addScript,
  emptyLibrary,
  saveRevision,
  updateScript,
} from "../../../src/plugins/scriptCenter/library/model.ts";
import { createTreeSelector } from "../../../src/plugins/scriptCenter/sidebar/metadata.ts";
import { source } from "./fixture.ts";

const initial = addScript(emptyLibrary(), {
  ...source,
  name: "文档统计",
  folderId: null,
  language: "python",
});
const script = initial.scripts[0]!;

it("输入时跳过引用未变的脚本，换序后元数据仍与对应脚本一致", () => {
  const select = createTreeSelector();
  const readName = vi.fn(() => "保持原样");
  const unchanged = {
    ...script,
    id: "unchanged",
    get name() {
      return readName();
    },
  };
  const library = { ...initial, scripts: [unchanged, script] };
  const rows = select({ library });
  readName.mockClear();
  const next = { ...script, draft: "print(2)" };
  expect(select({ library: { ...library, scripts: [unchanged, next] } })).toBe(
    rows,
  );
  expect(readName).not.toHaveBeenCalled();
  const moved = select({ library: { ...library, scripts: [next, unchanged] } });
  expect(moved[0]).toBe(rows[1]);
  expect(moved[1]).toBe(rows[0]);
});

it("源码输入、版本保存和解释器调整不改变树的快照，也不把源码暴露给侧栏", () => {
  const select = createTreeSelector();
  const rows = select({ library: initial });
  expect(rows).toHaveLength(1);
  expect(rows[0]).not.toHaveProperty("revision");
  expect(rows[0]).not.toHaveProperty("profiles");
  let library = initial;
  for (let i = 0; i < 50; i++) {
    library = updateScript(library, script.id, (s) => ({
      ...s,
      draft: "print(" + i + ")",
    }));
    expect(select({ library })).toBe(rows);
  }
  library = updateScript(library, script.id, (s) =>
    saveRevision({ ...s, interpreter: "/bin/python3" }, s.draft!, "修改"),
  );
  expect(select({ library })).toBe(rows);
  expect(select({ library: initial })).toBe(rows);
});
it("改名、修改文件名和切换常用或收藏更新树，读取旧快照不污染当前值", () => {
  const select = createTreeSelector();
  const original = select({ library: initial });
  for (const change of [
    { name: "统计" },
    { fileName: "a.py" },
    { favorite: true },
    { pinned: false },
  ]) {
    const library = updateScript(initial, script.id, (s) => ({
      ...s,
      ...change,
    }));
    const next = select({ library });
    expect(next).not.toBe(original);
    expect(next[0]).toMatchObject(change);
    expect(select({ library: initial })).toBe(original);
    expect(select({ library })).toBe(next);
  }
  expect(select({ library: emptyLibrary() })).toHaveLength(0);
});
