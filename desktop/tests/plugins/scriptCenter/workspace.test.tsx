import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  addFolder,
  addScript,
} from "../../../src/plugins/scriptCenter/library/model.ts";
import {
  ScriptWorkspace,
  type WorkspaceProps,
} from "../../../src/plugins/scriptCenter/ui/ScriptWorkspace.tsx";
import { deferred, py, ready, source, success, testHost } from "./fixture.ts";

afterEach(cleanup);

async function mountWorkspace(host = testHost()) {
  const center = await ready(host);
  const props: WorkspaceProps = {
    center,
    host: host as unknown as WorkspaceProps["host"],
    project: {} as WorkspaceProps["project"],
    agents: {} as WorkspaceProps["agents"],
  };
  const mount = () => render(<ScriptWorkspace {...props} />);
  return { center, mount };
}

it("采纳的代码锁定原语言，离开并返回不重开临时表单", async () => {
  const { center, mount } = await mountWorkspace();
  const first = mount();
  act(() =>
    center.show({
      kind: "create",
      folderId: null,
      proposal: { language: "python", name: "统计", source: source.source },
    }),
  );
  expect(screen.getByRole("combobox", { name: "脚本类型" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "源代码" })).toHaveValue(
    source.source,
  );
  first.unmount();
  expect(center.state().overlay).toBeNull();
  mount();
  expect(screen.queryByRole("dialog")).toBeNull();
  act(() => center.navigate({ type: "create", folderId: null }));
  expect(screen.getByRole("combobox", { name: "脚本类型" })).toBeEnabled();
});
it("离开时移除助手的临时错误附件，保留本机草稿", async () => {
  const center = await ready();
  center.change((lib) =>
    addScript(lib, {
      ...source,
      name: "待修复",
      folderId: null,
      language: "python",
    }),
  );
  const id = center.state().library.scripts[0]!.id;
  center.changeScript(id, (s) => ({ ...s, draft: "print(123)" }));
  center.show({
    kind: "assistant",
    id,
    folderId: null,
    errorOutput: "只显示本轮错误",
  });
  center.leave();
  expect(center.state().overlay).toBeNull();
  expect(center.state().library.scripts[0]?.draft).toBe("print(123)");
});
it("离开工作区后，解释器的迟到响应不会弹出确认框或触发运行", async () => {
  const scan = deferred<(typeof py)[]>();
  const run = vi.fn(() => Promise.resolve(success));
  const { center, mount } = await mountWorkspace(
    testHost(undefined, { run, discover: () => scan.promise }),
  );
  center.importFiles([source], null);
  center.navigate({ type: "nav", page: "overview" });
  const page = mount();
  const pending = center.requestRun(
    center.state().library.scripts[0]!.id,
    "overview",
  );
  page.unmount();
  scan.resolve([py]);
  await pending;
  expect(run).not.toHaveBeenCalled();
  expect(center.state().overlay).toBeNull();
});
it("批量导入慢文件时若已经离开，放弃整批，不再读下一个文件", async () => {
  const host = testHost();
  const first = deferred<Awaited<ReturnType<typeof host.files.preview>>>();
  const preview = vi.fn(() => first.promise);
  const center = await ready({
    ...host,
    dialogs: {
      ...host.dialogs,
      pickFiles: () => Promise.resolve(["C:/a.py", "C:/b.py"]),
    },
    files: { ...host.files, preview },
  });
  center.navigate({ type: "import", folderId: null });
  await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
  center.leave();
  first.resolve(await host.files.preview("C:/a.py"));
  await first.promise;
  await center.flush();
  expect(preview).toHaveBeenCalledTimes(1);
  expect(center.state().library.scripts).toEqual([]);
});

it("同名脚本在快捷运行按钮上给出各自目录名", async () => {
  const { center, mount } = await mountWorkspace();
  const script = { ...source, language: "python", name: "构建" } as const;
  center.change((lib) => {
    let data = lib;
    for (const folder of ["本地联调", "发布检查"]) {
      data = addFolder(data, null, folder);
      data = addScript(data, { ...script, folderId: data.folders.at(-1)!.id });
    }
    return {
      ...data,
      scripts: data.scripts.map((s) => ({ ...s, pinned: true })),
    };
  });
  mount();
  for (const folder of ["本地联调", "发布检查"]) {
    const label = "运行 构建 · " + folder;
    expect(screen.getByRole("button", { name: label })).toHaveAttribute(
      "data-hint",
      label,
    );
  }
  center.dispose();
});

it.each([true, false])(
  "清空前说明包含筛选外记录，可独立保留运行统计（勾选清除 %s）",
  async (clearStats) => {
    const { center, mount } = await mountWorkspace();
    center.importFiles([source], null);
    const id = center.state().selectedId!;
    for (let round = 1; round <= 2; round++) {
      await center.requestRun(id, "detail");
      const dialog = center.state().overlay;
      if (dialog?.kind !== "run") throw Error("未要求确认");
      center.confirmRun(dialog.launch);
      await vi.waitFor(() => expect(center.state().active).toBeNull());
      expect(center.state().runs).toHaveLength(round);
    }
    center.navigate({ type: "nav", page: "history" });
    mount();
    const button = (name: string) => screen.getByRole("button", { name });
    fireEvent.change(screen.getByLabelText("搜索运行记录"), {
      target: { value: "无结果" },
    });
    fireEvent.click(button("清空全部记录"));
    const dialog = screen.getByRole("dialog", {
      name: "清空全部 2 条运行记录？",
    });
    expect(dialog).toHaveTextContent("筛选结果以外");
    const checkbox = within(dialog).getByRole("checkbox");
    expect(checkbox).not.toBeChecked();
    if (clearStats) fireEvent.click(checkbox);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "清空全部记录" }),
    );
    expect(center.state().runs).toHaveLength(0);
    expect(center.state().daily.reduce((n, d) => n + d.count, 0)).toBe(
      clearStats ? 0 : 2,
    );
    if (!clearStats) {
      fireEvent.click(button("清除统计"));
      const confirm = screen.getByRole("dialog", { name: "清除运行统计？" });
      fireEvent.click(
        within(confirm).getByRole("button", { name: "清除统计" }),
      );
    }
    expect(center.state().daily).toHaveLength(0);
    await act(() => center.flush());
    center.dispose();
  },
);
