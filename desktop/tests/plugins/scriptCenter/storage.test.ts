import { describe, expect, it, vi } from "vitest";
import { createCenter } from "../../../src/plugins/scriptCenter/library/state.ts";
import {
  previewStorage,
  readCenter,
  createWriter,
  diffRecords,
} from "../../../src/plugins/scriptCenter/library/persistence.ts";
import {
  addFolder,
  addScript,
  moveItem,
  saveRevision,
  emptyLibrary,
} from "../../../src/plugins/scriptCenter/library/model.ts";
import {
  parseRuns,
  parseView,
  validateLibrary,
} from "../../../src/plugins/scriptCenter/library/storage.ts";
import {
  storeLayout,
  baseTiles,
  scriptKey,
} from "../../../src/plugins/scriptCenter/overview/layout.ts";
import { ready, source, testHost, deferred, memory, user } from "./fixture.ts";

const script = {
  ...source,
  name: "测试",
  folderId: null,
  language: "python",
} as const;
describe("打开、写入与切换身份", () => {
  it("15 个大版本只在保存版本时写入，连续改草稿和参数不会重复发送历史正文", async () => {
    const storage = previewStorage(memory());
    const center = await ready(testHost(storage));
    center.importFiles([source], null);
    const id = center.state().selectedId!;
    center.changeScript(id, (s) => {
      let head = s;
      for (let i = 0; i < 16; i++)
        head = saveRevision(
          head,
          "print(" + i + ")\n#" + "x".repeat(i < 15 ? 8192 : 1),
          "编辑",
        );
      return head;
    });
    await center.flush();
    const first = (await storage.load(user)).entries;
    const key = "versions/" + id;
    expect(first[key]!.length).toBeGreaterThan(15 * 8192);
    const save = vi.spyOn(storage, "save");
    for (const draft of ["甲", "甲乙"]) {
      center.changeScript(
        id,
        (s) => ({ ...s, draft, description: draft }),
        true,
      );
      await center.flush();
      const changes = save.mock.calls.at(-1)![2];
      expect(Object.keys(changes)).toEqual(["script/" + id]);
      expect(JSON.stringify(changes).length).toBeLessThan(2048);
    }
    const reopened = await readCenter(storage, user);
    expect(reopened.data.library).toEqual(center.state().library);
    expect(reopened.data.library.scripts[0]?.previous).toHaveLength(15);
    center.changeScript(id, (s) => saveRevision(s, "print(18)", "提交"));
    await center.flush();
    expect(save.mock.calls.at(-1)![2][key]).toBeTypeOf("string");
    expect((await readCenter(storage, user)).data.library).toEqual(
      center.state().library,
    );
    center.remove("script", id);
    await center.flush();
    expect((await storage.load(user)).entries[key]).toBeUndefined();
    center.dispose();
  });

  it("旧库按需拆分，失败重试仍写入完整历史，拒绝缺失、孤立或错配的版本", async () => {
    const storage = previewStorage(memory());
    const head = saveRevision(
      addScript(emptyLibrary(), script).scripts[0]!,
      "print(2)",
      "编辑",
    );
    const id = head.id;
    const key = "versions/" + id;
    await storage.save(user, 0, {
      index: JSON.stringify({ schema: 1, folders: [], ids: [id] }),
      ["script/" + id]: JSON.stringify(head),
    });
    const loaded = await readCenter(storage, user);
    expect(loaded.data.library.scripts[0]).toEqual(head);
    expect((await storage.load(user)).revision).toBe(1);
    const save = vi
      .spyOn(storage, "save")
      .mockRejectedValueOnce(new Error("磁盘忙"));
    const writer = createWriter(storage, user, loaded, () => {});
    const next = {
      ...loaded.data,
      library: {
        ...loaded.data.library,
        scripts: [{ ...loaded.data.library.scripts[0]!, favorite: true }],
      },
    };
    writer.queue(next);
    await expect(writer.flush()).rejects.toThrow("磁盘忙");
    writer.queue(next);
    await writer.flush();
    expect(save.mock.calls[1]![2][key]).toBeTypeOf("string");
    expect((await readCenter(storage, user)).data.library).toEqual(
      next.library,
    );
    const { entries } = await storage.load(user);
    const archive = entries[key]!;
    for (const changes of [
      { [key]: null },
      { "versions/orphan": archive },
      { [key]: JSON.stringify({ id, previous: head.previous, head: 9 }) },
      { [key]: JSON.stringify({ id, previous: [], head: 2 }) },
      {
        [key]: JSON.stringify({
          id: "other",
          previous: head.previous,
          head: 2,
        }),
      },
      { ["script/" + id]: JSON.stringify(head) },
    ]) {
      const broken = previewStorage(memory());
      await broken.save(user, 0, { ...entries, ...changes });
      await expect(readCenter(broken, user)).rejects.toThrow(/历史版本/);
    }
  });

  it("首次打开才读取，多处同时挂载共用同一快照，写草稿只更新自身", async () => {
    const storage = previewStorage(memory());
    const load = vi.spyOn(storage, "load"),
      save = vi.spyOn(storage, "save");
    const center = createCenter(testHost(storage));
    center.setOwner(user);
    expect(load).not.toHaveBeenCalled();
    await Promise.all([center.load(), center.load()]);
    expect(load).toHaveBeenCalledTimes(1);
    center.importFiles([source, { ...source, fileName: "second.py" }], null);
    await center.flush();
    const prior = center.state();
    const id = prior.library.scripts[1]!.id;
    center.changeScript(id, (s) => ({ ...s, draft: "未保存" }), true);
    const diff = diffRecords(prior, center.state());
    expect(Object.keys(diff)).toEqual(["script/" + id]);
    await center.flush();
    expect(save).toHaveBeenLastCalledWith(user, 1, diff);
    const opened = await ready(testHost(storage));
    expect(opened.state().library.scripts[1]?.draft).toBe("未保存");
    expect(opened.state().library.scripts[1]?.revision.source).toBe(
      source.source,
    );
    opened.dispose();
    center.dispose();
  });

  it("页面销毁前可以冲刷最后一次输入，不必等防抖到期", async () => {
    const storage = previewStorage(memory());
    const center = await ready(testHost(storage));
    center.importFiles([source], null);
    const id = center.state().selectedId!;
    center.changeScript(id, (s) => ({ ...s, draft: "print(42)" }), true);
    await center.shutdown();
    center.dispose();
    expect(
      (await readCenter(storage, user)).data.library.scripts[0]?.draft,
    ).toBe("print(42)");
  });

  it("模拟数据库阻塞，写入按顺序完成，合并中间草稿且不吞最新值", async () => {
    const store = previewStorage(memory()),
      initial = await readCenter(store, user);
    const wait = deferred<void>(),
      started = deferred<void>();
    let depth = 0,
      peak = 0;
    const save = vi.fn<typeof store.save>(async (...args) => {
      peak = Math.max(peak, ++depth);
      started.resolve();
      await wait.promise;
      const value = await store.save(...args);
      depth--;
      return value;
    });
    const writer = createWriter({ ...store, save }, user, initial, () => {});
    let library = addScript(emptyLibrary(), script);
    writer.queue({ ...initial.data, library });
    await started.promise;
    for (let i = 1; i <= 36; i++) {
      library = {
        ...library,
        scripts: [{ ...library.scripts[0]!, draft: String(i) }],
      };
      writer.queue({ ...initial.data, library });
    }
    wait.resolve();
    await writer.flush();
    expect(peak).toBe(1);
    expect(save).toHaveBeenCalledTimes(2);
    expect((await readCenter(store, user)).data.library).toEqual(library);
  });

  it("第二个窗口不会把第一个窗口保存的目录擦掉，重载前保留本地内容", async () => {
    const storage = previewStorage(memory()),
      host = testHost(storage);
    const a = await ready(host),
      b = await ready(host);
    a.change((lib) => addFolder(lib, null, "A"));
    await a.flush();
    b.change((lib) => addFolder(lib, null, "B"));
    await expect(b.flush()).rejects.toThrow(/另一窗口/);
    expect(b.state().conflict).toBe(true);
    expect(b.state().library.folders[0]?.name).toBe("B");
    expect(
      (await readCenter(storage, user)).data.library.folders[0]?.name,
    ).toBe("A");
    await b.reload();
    expect(b.state().conflict).toBe(false);
    expect(b.state().library).toEqual(a.state().library);
    b.change((lib) => addFolder(lib, null, "C"));
    await b.flush();
    expect(
      (await readCenter(storage, user)).data.library.folders.map((f) => f.name),
    ).toEqual(["A", "C"]);
    a.dispose();
    b.dispose();
  });

  it("失败的保存阻止自动更新，恢复后仅重试自己的数据", async () => {
    const storage = previewStorage(memory()),
      save = vi
        .spyOn(storage, "save")
        .mockRejectedValueOnce(new Error("磁盘不足"));
    const center = await ready(testHost(storage));
    center.importFiles([source], null);
    await expect(center.flush()).rejects.toThrow(/磁盘不足/);
    expect(center.state().saveError).toContain("磁盘不足");
    expect((await readCenter(storage, user)).data.library).toEqual(
      emptyLibrary(),
    );
    await center.retry();
    expect(save).toHaveBeenCalledTimes(2);
    expect(center.state().saveError).toBeNull();
    expect((await readCenter(storage, user)).data.library).toEqual(
      center.state().library,
    );
    center.dispose();
  });

  it("切换身份即时关闭预览，不共享草稿、目录、布局或出错时保留的临时数据", async () => {
    const storage = previewStorage(memory());
    const center = await ready(testHost(storage));
    center.importFiles([source], null);
    center.changeView((v) => storeLayout(v, baseTiles(), "开发"));
    await center.flush();
    vi.spyOn(storage, "save").mockRejectedValueOnce(new Error("无法保存"));
    center.changeScript(
      center.state().selectedId!,
      (s) => ({ ...s, draft: "账号甲" }),
      true,
    );
    center.show({ kind: "profile", id: center.state().selectedId! });
    center.setOwner(null);
    expect(center.state()).toMatchObject({
      ready: false,
      selectedId: null,
      overlay: null,
      library: emptyLibrary(),
    });
    center.setOwner("sso:测试员");
    await center.load();
    expect(center.state().view.layouts).toHaveLength(0);
    expect(center.state().library.scripts).toHaveLength(0);
    expect(center.state().saveError).toBeNull();
    center.change((lib) => addFolder(lib, null, "账号乙"));
    await center.flush();
    center.setOwner(user);
    await center.load();
    expect(center.state().library.scripts[0]?.draft).toBe("账号甲");
    expect(center.state().saveError).toContain("无法保存");
    await center.retry();
    expect(center.state().saveError).toBeNull();
    expect(
      (await readCenter(storage, user)).data.library.scripts[0]?.draft,
    ).toBe("账号甲");
    expect(
      (await readCenter(storage, "sso:测试员")).data.library.folders[0]?.name,
    ).toBe("账号乙");
    center.dispose();
  });

  it("正在读取旧账户时换号，迟到响应不能覆盖当前账户", async () => {
    const storage = previewStorage(memory()),
      first = deferred<Awaited<ReturnType<typeof storage.load>>>(),
      started = deferred<void>();
    const c = createCenter(
      testHost({
        ...storage,
        load: async (id) => {
          if (id !== user) return storage.load(id);
          started.resolve();
          return first.promise;
        },
      }),
    );
    c.setOwner(user);
    const opening = c.load();
    await started.promise;
    c.setOwner("dev:另一个人");
    await c.load();
    c.change((lib) => addFolder(lib, null, "切换成功"));
    first.resolve({ revision: 1, entries: { index: "损坏" } });
    await opening;
    expect(c.state().loadError).toBeNull();
    expect(c.state().library.folders[0]?.name).toBe("切换成功");
    c.dispose();
  });
});

describe("数据不一致时不给旧资料写入空库", () => {
  it("未完成读取时禁止写入，重试成功后建立正确的初始版本", async () => {
    const storage = previewStorage(memory());
    await storage.save(user, 0, {
      index: JSON.stringify({ schema: 1, folders: [], ids: [] }),
    });
    const save = vi.spyOn(storage, "save");
    vi.spyOn(storage, "load").mockRejectedValueOnce(
      new Error("配置目录不可用"),
    );
    const c = await ready(testHost(storage));
    expect(c.state().loadError).toContain("不可用");
    expect(() => c.change((lib) => addFolder(lib, null, "无效"))).toThrow(
      /读取/,
    );
    await c.flush();
    expect(save).not.toHaveBeenCalled();
    await c.retry();
    c.change((lib) => addFolder(lib, null, "新目录"));
    await c.flush();
    expect(save.mock.calls.at(-1)?.slice(0, 2)).toEqual([user, 1]);
    expect(save.mock.calls.at(-1)?.[2].index).toBeTypeOf("string");
    c.dispose();
  });
  it.each<Record<string, string>>([
    { index: "not json" },
    { index: JSON.stringify({ schema: 2, ids: [], folders: [] }) },
    { index: JSON.stringify({ schema: 1, ids: ["id"], folders: [] }) },
    { "script/abc": JSON.stringify(script) },
    { history: JSON.stringify({ schema: 1, runs: [{}] }) },
    {
      view: JSON.stringify({
        schema: 1,
        expanded: [],
        layoutId: "ghost",
        layouts: [],
      }),
    },
  ])("损坏的分片保留原样 %#", async (entries) => {
    const storage = previewStorage(memory());
    await storage.save(user, 0, entries);
    const snapshot = await storage.load(user);
    const center = await ready(testHost(storage));
    expect(center.state().ready).toBe(false);
    expect(center.state().loadError).toBeTruthy();
    await center.flush();
    center.dispose();
    expect(await storage.load(user)).toEqual(snapshot);
  });
  it("目录回环、版本内容越界、缺少解释器对应的语言和越界布局均被拦截", () => {
    const library = addScript(emptyLibrary(), script);
    const bad = [
      { id: "a", name: "A", parentId: "b" },
      { id: "b", name: "B", parentId: "a" },
    ];
    expect(() => validateLibrary({ ...library, folders: bad })).toThrow(
      /子目录/,
    );
    expect(() =>
      validateLibrary({
        ...library,
        scripts: [{ ...library.scripts[0], language: "unknown" }],
      }),
    ).toThrow();
    const saved = saveRevision(library.scripts[0]!, "x", "改动");
    expect(() =>
      validateLibrary({
        ...library,
        scripts: [
          {
            ...saved,
            previous: [{ ...saved.previous[0], source: "a".repeat(262145) }],
          },
        ],
      }),
    ).toThrow();
    const t = { ...baseTiles()[0]!, x: 46 };
    expect(() =>
      parseView(
        JSON.stringify({
          schema: 1,
          expanded: [],
          layoutId: "a",
          layouts: [{ id: "a", name: "开发", tiles: [t] }],
        }),
      ),
    ).toThrow();
    expect(() =>
      parseRuns(
        JSON.stringify({ schema: 1, runs: [], daily: [{ count: -1 }] }),
      ),
    ).toThrow();
  });
  it("移动与改名后仍使用同一脚本，删除独立卡片上唯一的脚本后恢复默认内容", async () => {
    const storage = previewStorage(memory());
    const c = await ready(testHost(storage));
    c.importFiles([source], null);
    const id = c.state().selectedId!;
    c.change((lib) => addFolder(lib, null, "新家"));
    const folder = c.state().library.folders[0]!;
    c.changeView((v) =>
      storeLayout(v, [{ ...baseTiles()[0]!, key: scriptKey(id) }], "工作"),
    );
    c.change((lib) => moveItem(lib, "script", id, folder.id));
    c.changeScript(id, (s) => ({ ...s, name: "改名" }));
    await c.flush();
    expect(
      (await readCenter(storage, user)).data.view.layouts[0]?.tiles[0]?.key,
    ).toBe(scriptKey(id));
    c.remove("script", id);
    await c.flush();
    expect(c.state().view.layouts[0]?.tiles).toEqual(baseTiles());
    expect((await storage.load(user)).entries["script/" + id]).toBeUndefined();
    c.dispose();
  });
});

it.each(["success", "failure", "switch"] as const)(
  "导入提示等待落盘且只送达原账号 (%s)",
  async (result) => {
    const hold = deferred<void>();
    const storage = previewStorage(memory());
    const started = deferred<void>();
    const center = await ready(
      testHost({
        load: (owner) => storage.load(owner),
        async save(...args) {
          started.resolve();
          await hold.promise;
          if (result === "failure") throw new Error("磁盘已满");
          return storage.save(...args);
        },
      }),
    );
    const notify = vi.fn();
    center.observeNotice(notify);
    center.importFiles([source], null);
    await started.promise;
    expect(notify).not.toHaveBeenCalled();
    if (result === "switch") center.setOwner("dev:切换");
    hold.resolve();
    if (result === "failure") {
      await expect(center.flush()).rejects.toThrow("磁盘已满");
      expect(center.state().saveError).toContain("磁盘已满");
      expect(center.state().library.scripts[0]?.revision.source).toBe(
        source.source,
      );
    } else await center.flush();
    if (result === "success")
      expect(notify).toHaveBeenCalledWith(
        "已导入 1 个脚本副本，原文件保持不变",
      );
    else
      expect(notify.mock.calls.filter(([message]) => !!message)).toHaveLength(
        0,
      );
    center.dispose();
  },
);
