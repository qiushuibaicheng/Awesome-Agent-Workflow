import { expect, it } from "vitest";
import {
  addScript,
  moveItem,
  updateScript,
} from "../../../src/plugins/scriptCenter/library/model.ts";
import {
  favoritesKey,
  filterTree,
  indexLibrary,
  planDrop,
  type Source,
} from "../../../src/plugins/scriptCenter/sidebar/tree.ts";
import type { Library } from "../../../src/plugins/scriptCenter/types.ts";

function sample() {
  const folders = Array.from({ length: 12 }, (_, i) => ({
    id: `f${i}`,
    name: `分类 ${i % 2}`,
    parentId: i < 2 ? null : `f${Math.floor(i / 2) - 1}`,
  }));
  let library: Library = { schema: 1, folders, scripts: [] };
  for (let i = 0; i < 16; i++) {
    library = addScript(library, {
      folderId: `f${i % 12}`,
      language: "python",
      name: i < 12 ? `日报 ${i % 4}` : `月报 ${i}`,
      fileName: `metrics_${i}.py`,
      source: `print(${i})`,
    });
  }
  return {
    ...library,
    scripts: library.scripts.map((s, i) => ({ ...s, id: `s${i}` })),
  };
}

it("移动前识别规范化后同名的脚本、已移除的目录以及非法收藏", () => {
  const initial = sample();
  const scripts = initial.scripts.map((s) =>
    s.id === "s0"
      ? { ...s, name: "Résumé" }
      : s.id === "s1"
        ? { ...s, name: "RE\u0301SUME\u0301 " }
        : s,
  );
  const tree = indexLibrary(initial.folders, scripts);
  expect(planDrop(tree, { kind: "script", id: "s0" }, "f1")).toEqual({
    reason: "此处已有同名脚本",
  });
  expect(planDrop(tree, { kind: "script", id: "s0" }, "missing")).toEqual({
    reason: "目标文件夹已移除",
  });
  expect(planDrop(tree, { kind: "folder", id: "f0" }, favoritesKey)).toEqual({
    reason: "只能收藏脚本",
  });
  expect(planDrop(tree, { kind: "folder", id: "f0" }, "f8")).toEqual({
    reason: "不能移到自身或下级文件夹",
  });
});

it("固定随机种子模拟 96 个用户各 128 次移动和收藏，投放预判始终与脚本库一致", () => {
  const original = sample();
  const runs = 96,
    steps = 128;
  let accepted = 0,
    blocked = 0,
    linked = 0;
  for (let user = 0; user < runs; user++) {
    // 每个用户从同一份只读样本出发，首次报错的位置即本轮的最短失败前缀。
    const seed = 0x51de0000 + user;
    let word = seed;
    const random = (size: number) => {
      word = (Math.imul(word, 1664525) + 1013904223) >>> 0;
      return Math.floor((word / 0x100000000) * size);
    };
    let lib: Library = original;
    for (let step = 1; step <= steps; step++) {
      const src: Source =
        random(3) === 0
          ? { kind: "folder", id: `f${random(lib.folders.length)}` }
          : { kind: "script", id: `s${random(lib.scripts.length)}` };
      const destination = random(14);
      const target =
        destination === 12
          ? null
          : destination === 13
            ? favoritesKey
            : `f${destination}`;
      const index = indexLibrary(lib.folders, lib.scripts);
      const planned = planDrop(index, src, target);
      const fail = (message: string): never => {
        throw new Error(
          `${message}，种子 ${seed}，第 ${step} 步，${src.id} → ${target}，预判 ${JSON.stringify(planned)}`,
        );
      };
      let next: Library = lib;
      if (target === favoritesKey) {
        if (src.kind === "script" && !index.byScript.get(src.id)?.favorite) {
          next = updateScript(lib, src.id, (item) => ({
            ...item,
            favorite: true,
          }));
          linked++;
        }
      } else {
        try {
          next = moveItem(lib, src.kind, src.id, target);
        } catch (error) {
          if (!(error instanceof Error) || !/同名|自身/.test(error.message))
            throw error;
        }
      }
      if ("action" in planned) {
        const a = planned.action;
        if (next === lib) fail("错误接受了无效拖动");
        if (target === favoritesKey) {
          if (a.type !== "favorite" || a.id !== src.id || !a.value)
            fail("收藏操作不一致");
        } else if (
          a.type !== "move" ||
          a.id !== src.id ||
          a.kind !== src.kind ||
          a.folderId !== target
        )
          fail("移动操作不一致");
        lib = next;
        accepted++;
      } else {
        if (next !== lib) fail("错误阻止了合法拖动");
        blocked++;
      }
      const projection = filterTree(
        indexLibrary(lib.folders, lib.scripts),
        "",
        "all",
      );
      if (projection.root.count !== original.scripts.length)
        fail("目录遗漏或重复脚本");
      if (
        projection.favorites.length !==
        lib.scripts.filter((item) => item.favorite).length
      )
        fail("收藏与原件关系不一致");
    }
    expect(lib.scripts.map((s) => [s.id, s.revision])).toEqual(
      original.scripts.map((s) => [s.id, s.revision]),
    );
  }
  expect(accepted + blocked).toBe(runs * steps);
  expect(accepted).toBeGreaterThan(3000);
  expect(blocked).toBeGreaterThan(2000);
  expect(linked).toBeGreaterThan(300);
});
