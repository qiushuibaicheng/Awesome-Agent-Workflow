import { expect, it, vi } from "vitest";
import type { ScriptRunResult } from "../../../src/plugins/host/types.ts";
import { addFolder } from "../../../src/plugins/scriptCenter/library/model.ts";
import {
  previewStorage,
  readCenter,
} from "../../../src/plugins/scriptCenter/library/persistence.ts";
import type { ScriptCenter } from "../../../src/plugins/scriptCenter/library/state.ts";
import {
  deferred,
  memory,
  ready,
  source,
  success,
  testHost,
  user,
} from "./fixture.ts";

const other = "dev:另一位";
function confirmation(center: ScriptCenter) {
  const dialog = center.state().overlay;
  if (dialog?.kind !== "run") throw Error("应要求确认");
  return dialog.launch;
}
it("切换账号后仍可编辑，但上一进程退出前不能开始新任务", async () => {
  const gate = deferred<ScriptRunResult>();
  const run = vi
    .fn()
    .mockImplementationOnce(() => gate.promise)
    .mockResolvedValue(success);
  const center = await ready(testHost(undefined, { run }));
  center.importFiles([source], null);
  await center.requestRun(center.state().selectedId!, "detail");
  const launched = confirmation(center);
  center.confirmRun(launched);
  center.setOwner(other);
  await center.load();
  center.importFiles([source], null);
  const id = center.state().selectedId!;
  await center.requestRun(id, "detail");
  expect(center.state().overlay).toBeNull();
  expect(center.state().error).toMatch(/上一次运行/);
  expect(run).toHaveBeenCalledOnce();
  expect(center.state().active).toBeNull();
  expect(center.state().stoppingPrevious).toBe(true);
  gate.resolve(success);
  await vi.waitFor(() => expect(center.state().stoppingPrevious).toBe(false));
  expect(center.state().runs).toEqual([]);
  await center.requestRun(id, "detail");
  center.confirmRun(confirmation(center));
  await center.shutdown();
  expect(run).toHaveBeenCalledTimes(2);
  expect(center.state().runs.map((r) => r.scriptId)).toEqual([id]);
  center.dispose();
});
it("退出时等候切换账号前已请求取消的脚本，不接收旧输出", async () => {
  const gate = deferred<ScriptRunResult>();
  const center = await ready(testHost(undefined, { run: () => gate.promise }));
  center.importFiles([source], null);
  await center.requestRun(center.state().selectedId!, "detail");
  center.confirmRun(confirmation(center));
  center.setOwner(null);
  center.setOwner(other);
  await center.load();
  const finished = vi.fn();
  const done = center.shutdown().then(finished);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(finished).not.toHaveBeenCalled();
  gate.resolve(success);
  await done;
  expect(finished).toHaveBeenCalledOnce();
  expect(center.state().runs).toEqual([]);
  center.dispose();
});
it("旧账号保存失败不会阻塞新账号日常保存。退出时重试，失败不跨账号透露详情", async () => {
  const storage = previewStorage(memory());
  const real = storage.save.bind(storage);
  let failed = true;
  storage.save = async (id, revision, changes) => {
    if (failed && id === user) throw new Error("磁盘不可写 C:/私人目录");
    return real(id, revision, changes);
  };
  const center = await ready(testHost(storage));
  center.importFiles([source], null);
  center.setOwner(other);
  await center.load();
  expect(center.state().pendingOther).toBe(true);
  center.change((lib) => addFolder(lib, null, "乙"));
  await center.flush();
  await expect(center.shutdown()).rejects.toThrow(/切回原账号/);
  expect(JSON.stringify(center.state())).not.toMatch(/私人目录|demo.py|测试员/);
  failed = false;
  await center.flushForExit();
  expect(center.state().pendingOther).toBe(false);
  expect(
    (await readCenter(storage, user)).data.library.scripts[0]?.fileName,
  ).toBe("demo.py");
  expect((await readCenter(storage, other)).data.library.folders[0]?.name).toBe(
    "乙",
  );
  center.dispose();
});
it("旧账号遇到并发冲突时退出不会重试覆盖原库，切回来仍能看到自己的一份", async () => {
  const storage = previewStorage(memory()),
    host = testHost(storage);
  const remote = await ready(host),
    local = await ready(host);
  remote.change((l) => addFolder(l, null, "先保存的改动"));
  await remote.flush();
  local.importFiles([source], null);
  local.setOwner(other);
  await local.load();
  await expect(local.flushForExit()).rejects.toThrow(/切回原账号/);
  expect((await readCenter(storage, user)).data.library.folders[0]?.name).toBe(
    "先保存的改动",
  );
  local.setOwner(user);
  await local.load();
  expect(local.state().pendingOther).toBe(false);
  expect(local.state().conflict).toBe(true);
  expect(local.state().library.scripts).toHaveLength(1);
  await local.reload();
  await local.shutdown();
  local.dispose();
  remote.dispose();
});
it("取消重载后，迟到响应和失败都不影响当前的草稿及新弹窗", async () => {
  const storage = previewStorage(memory());
  const center = await ready(testHost(storage));
  center.importFiles([source], null);
  const id = center.state().selectedId!;
  await center.flush();
  for (const fail of [false, true]) {
    const started = deferred<void>(),
      gate = deferred<void>();
    const real = storage.load.bind(storage);
    storage.load = async (owner) => {
      started.resolve();
      await gate.promise;
      return real(owner);
    };
    center.show({ kind: "reload" });
    const reload = center.reload();
    await started.promise;
    center.show(null);
    center.changeScript(id, (s) => ({ ...s, draft: "新草稿 " + fail }), true);
    center.show({ kind: "profile", id });
    if (fail) gate.reject(Error("旧错误"));
    else gate.resolve();
    await reload;
    expect(center.state().overlay).toEqual({ kind: "profile", id });
    expect(center.state().error).toBeNull();
    expect(center.state().library.scripts[0]?.draft).toBe("新草稿 " + fail);
    storage.load = real;
  }
  await center.shutdown();
  center.dispose();
});
it("重载被取消后可以立即重试，先发后到的读取不能盖掉新选择", async () => {
  const storage = previewStorage(memory());
  const center = await ready(testHost(storage));
  const started = deferred<void>(),
    gate = deferred<void>();
  const load = storage.load.bind(storage);
  let calls = 0;
  storage.load = async (owner) => {
    calls++;
    const snapshot = await load(owner);
    if (calls === 1) {
      started.resolve();
      await gate.promise;
    }
    return snapshot;
  };
  center.show({ kind: "reload" });
  const first = center.reload();
  await started.promise;
  center.show(null);
  center.show({ kind: "reload" });
  const next = center.reload();
  await Promise.resolve();
  await Promise.resolve();
  gate.resolve();
  await Promise.all([first, next]);
  expect(calls).toBe(2);
  expect(center.state().overlay).toBeNull();
  center.dispose();
});
it("版本没有落盘时，不可绕过保存错误在本机启动", async () => {
  const storage = previewStorage(memory());
  storage.save = () => Promise.reject(new Error("空间不足"));
  const run = vi.fn().mockResolvedValue(success);
  const center = await ready(testHost(storage, { run }));
  center.importFiles([source], null);
  await expect(center.flush()).rejects.toThrow("空间不足");
  await center.requestRun(center.state().selectedId!, "detail");
  expect(center.state().overlay).toBeNull();
  expect(center.state().error).toMatch(/保存/);
  expect(run).not.toHaveBeenCalled();
  center.dispose();
});
