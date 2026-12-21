import { expect, it } from "vitest";
import { reviewFileTree } from "../../../src/plugins/git/review/fileTree.ts";

const files = [
  "README.md",
  "src/a/index.ts",
  "src/b/index.ts",
  "src/main.ts",
  "docs/usage.md",
].map((filename) => ({ filename, additions: 1, deletions: 0 }));

it("目录层级和同名文件独立，按树顺序逐个切换文件", () => {
  const { root, ordered } = reviewFileTree(files, "");
  expect([...root.folders.keys()]).toEqual(["src", "docs"]);
  expect([...root.folders.get("src")!.folders.keys()]).toEqual(["a", "b"]);
  expect(root.folders.get("src")?.folders.get("b")?.files[0]?.filename).toBe(
    "src/b/index.ts",
  );
  expect(ordered.map((f) => f.filename)).toEqual([
    "src/a/index.ts",
    "src/b/index.ts",
    "src/main.ts",
    "docs/usage.md",
    "README.md",
  ]);
});
it("筛选只保留匹配路径及祖先，按旧名检索也定位到新文件", () => {
  const { root, ordered } = reviewFileTree(
    [
      ...files,
      {
        filename: "lib/tools/new.ts",
        previous_filename: "old/LEGACY.ts",
        additions: 0,
        deletions: 0,
      },
    ],
    "legacy",
  );
  expect([...root.folders.keys()]).toEqual(["lib"]);
  expect(ordered.map((f) => f.filename)).toEqual(["lib/tools/new.ts"]);
  expect(reviewFileTree(files, "missing").ordered).toEqual([]);
});
