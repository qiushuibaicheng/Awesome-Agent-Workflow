import { act, fireEvent, render, screen } from "@testing-library/react";
import { Context } from "cordis";
import { expect, it, vi } from "vitest";
import type { ScriptStorageHost } from "../../../src/plugins/host/types.ts";
import * as plugin from "../../../src/plugins/scriptCenter/index.ts";
import type {
  ExitParticipant,
  WorkbenchContributions,
} from "../../../src/plugins/workbench/types.ts";

it("首次打开才读取脚本库，两个视图共享实例，退出保存后释放订阅", async () => {
  const ctx = new Context();
  const unsubscribe = vi.fn();
  const account = {
    getState: vi.fn(() => ({ currentUser: { source: "dev", id: "甲" } })),
    subscribe: vi.fn(() => unsubscribe),
  };
  const load = vi.fn<ScriptStorageHost["load"]>(() =>
    Promise.resolve({ revision: 0, entries: {} }),
  );
  let finish!: () => void;
  const writing = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const save = vi.fn<ScriptStorageHost["save"]>(async () => {
    await writing;
    return { revision: 1, conflict: false };
  });
  const releaseView = vi.fn();
  const releaseExit = vi.fn();
  let sidebar!: WorkbenchContributions["sidebar"];
  let exit!: ExitParticipant;
  ctx.provide("project", {} as Context["project"]);
  ctx.provide("agents", {} as Context["agents"]);
  ctx.provide("account", { state: account } as unknown as Context["account"]);
  ctx.provide("host", {
    isNative: () => true,
    scripts: { storage: { load, save } },
  } as unknown as Context["host"]);
  ctx.provide("workbench", {
    register(_: string, view: typeof sidebar) {
      sidebar = view;
      return releaseView;
    },
    registerExit(participant: ExitParticipant) {
      exit = participant;
      return releaseExit;
    },
  } as unknown as Context["workbench"]);
  const fiber = ctx.plugin(plugin);
  await fiber;
  const { status } = ctx.scriptCenter;
  const changed = vi.fn();
  status.subscribe(changed);
  expect(status.getState()).toEqual({
    page: "overview",
    count: 0,
    running: false,
  });
  expect(await exit.check!()).toBe(true);
  expect(account.getState).not.toHaveBeenCalled();
  expect(account.subscribe).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();

  const { View, WorkArea } = sidebar;
  if (!WorkArea) throw new Error("未注册脚本工作区");
  const page = render(
    <>
      <View project={null} />
      <WorkArea project={null} />
    </>,
  );
  await screen.findByRole(
    "button",
    { name: "添加脚本或文件夹" },
    { timeout: 5000 },
  );
  await screen.findByRole("region", { name: "脚本中心" }, { timeout: 5000 });
  expect(account.getState).toHaveBeenCalledOnce();
  expect(account.subscribe).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledExactlyOnceWith("dev:甲");
  // 从侧栏切页，工作区和插件对外的只读状态应看到同一变化。
  changed.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "运行记录" }));
  expect(screen.getByLabelText("搜索运行记录")).toBeVisible();
  expect(status.getState().page).toBe("history");
  expect(changed).toHaveBeenCalled();

  const workChanged = vi.fn();
  const stop = exit.subscribeWork!(workChanged);
  fireEvent.click(screen.getByRole("button", { name: "我的收藏" }));
  expect(exit.describeWork!("window")).toBe("脚本库尚未保存");
  const done = vi.fn();
  const prepared = Promise.resolve(exit.prepare!("window", false)).then(done);
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(done).not.toHaveBeenCalled();
  await act(async () => {
    finish();
    await prepared;
  });
  expect(done).toHaveBeenCalledOnce();
  expect(exit.describeWork!("window")).toBeNull();
  expect(workChanged).toHaveBeenCalledTimes(2);
  stop();
  page.unmount();
  await fiber.dispose();
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(releaseView).toHaveBeenCalledOnce();
  expect(releaseExit).toHaveBeenCalledOnce();
});
