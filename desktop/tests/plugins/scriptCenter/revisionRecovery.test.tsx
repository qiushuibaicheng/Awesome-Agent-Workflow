import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  applyProposal,
  restoreRevision,
  saveRevision,
} from "../../../src/plugins/scriptCenter/library/model.ts";
import {
  previewStorage,
  readCenter,
} from "../../../src/plugins/scriptCenter/library/persistence.ts";
import {
  ScriptWorkspace,
  type WorkspaceProps,
} from "../../../src/plugins/scriptCenter/ui/ScriptWorkspace.tsx";
import { deferred, memory, ready, source, testHost, user } from "./fixture.ts";

vi.mock("../../../src/plugins/scriptCenter/ui/ScriptCodeEditor.tsx", () => ({
  ScriptCodeEditor: ({ value }: { value: string }) => <pre>{value}</pre>,
}));
vi.mock(
  "../../../src/plugins/scriptCenter/assistant/ScriptAssistant.tsx",
  () => ({
    ScriptAssistant: ({
      onApply,
      onClose,
    }: {
      onApply: (source: string, language: "python", name: string) => void;
      onClose: () => void;
    }) => (
      <button
        type="button"
        onClick={() => {
          onApply("print(123)", "python", "..");
          onClose();
        }}
      >
        采纳为草稿
      </button>
    ),
  }),
);
afterEach(cleanup);
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));

async function setup() {
  const storage = previewStorage(memory());
  const host = testHost(storage);
  const center = await ready(host);
  center.importFiles([source], null);
  const id = center.state().selectedId!;
  center.changeScript(id, (s) => ({ ...s, draft: "print(2)" }));
  await center.flush();
  const notify = vi.spyOn(center, "notify");
  const script = () => center.state().library.scripts[0]!;
  const mount = () =>
    render(
      <ScriptWorkspace
        center={center}
        host={host as unknown as WorkspaceProps["host"]}
        project={{} as WorkspaceProps["project"]}
        agents={{} as WorkspaceProps["agents"]}
      />,
    );
  return { storage, host, center, id, notify, script, mount };
}

it("重复恢复相同源码不丢失任何草稿，界面和提交端分别拦截", async () => {
  const { center, id, script, mount } = await setup();
  center.changeScript(id, (s) => {
    const third = restoreRevision(saveRevision(s, s.draft!, "修改"), 1);
    return applyProposal({ ...third, draft: "" }, third.revision.source);
  });
  center.setTab("versions");
  const before = script();
  expect(before.draftBeforeAssistant).toBe("");
  expect(saveRevision(before, before.revision.source, "无需修改")).toBe(before);
  mount();
  expect(button("与当前版本相同")).toBeDisabled();
  act(() => center.show({ kind: "restore", id, version: 1 }));
  click("恢复为新版本");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "源码与当前版本相同",
  );
  expect(script()).toBe(before);
  expect(script().revision.number).toBe(3);
});

it.each([
  ["手工草稿", "当前草稿将被清除"],
  ["采纳前的草稿", "采纳 AI 建议前的草稿将被清除"],
  ["两份草稿", "当前草稿和采纳 AI 建议前的草稿都会被清除"],
])(
  "恢复不同源码时提示%s，确认后保存历史并保留运行配置",
  async (kind, warning) => {
    const { center, id, script, mount } = await setup();
    center.changeScript(id, (s) => {
      const saved = { ...saveRevision(s, s.draft!, "修改"), draft: "print(3)" };
      if (kind === "手工草稿") return saved;
      return applyProposal(
        saved,
        kind === "两份草稿" ? "print(4)" : saved.revision.source,
      );
    });
    center.setTab("versions");
    const before = script();
    mount();
    click("恢复");
    expect(screen.getByRole("dialog")).toHaveTextContent(warning);
    click("取消");
    expect(script()).toBe(before);
    click("恢复");
    click("恢复为新版本");
    await screen.findByText(/已保存 v3/);
    expect(script().revision).toMatchObject({
      number: 3,
      source: source.source,
      note: "恢复自 v1",
    });
    expect(script().previous[0]).toBe(before.revision);
    expect(script().draft).toBeUndefined();
    expect(script().draftBeforeAssistant).toBeUndefined();
    expect(script().profiles).toBe(before.profiles);
  },
);

it("磁盘写入失败后区分内存版本和本机版本，重试后才显示已保存", async () => {
  const { storage, center, notify, mount } = await setup();
  vi.spyOn(storage, "save").mockRejectedValueOnce(new Error("磁盘不足"));
  mount();
  click("保存版本");
  await screen.findByText(/v2 · 修改尚未写入本机/);
  expect(screen.queryByText(/已保存 v2/)).toBeNull();
  expect(notify).not.toHaveBeenCalled();
  expect(
    (await readCenter(storage, user)).data.library.scripts[0]?.revision.number,
  ).toBe(1);
  click("重试");
  await screen.findByText(/已保存 v2/);
  expect(center.state().saveError).toBeNull();
  expect(
    (await readCenter(storage, user)).data.library.scripts[0]?.revision.source,
  ).toBe("print(2)");
});

it.each(["停留原页", "切换账号", "离开工作区", "继续编辑"])(
  "延迟写入期间%s，成功提示只属于仍可见的原稿",
  async (operation) => {
    const { storage, center, id, notify, mount } = await setup();
    const gate = deferred<void>();
    const save = storage.save.bind(storage);
    const writer = vi
      .spyOn(storage, "save")
      .mockImplementationOnce(async (...args) => {
        await gate.promise;
        return save(...args);
      });
    const page = mount();
    click("保存版本");
    await waitFor(() => expect(writer).toHaveBeenCalledOnce());
    expect(screen.getByText(/v2 · 正在保存/)).toBeVisible();
    expect(notify).not.toHaveBeenCalled();
    await act(async () => {
      if (operation === "切换账号") center.setOwner("another");
      if (operation === "离开工作区") page.unmount();
      if (operation === "继续编辑")
        center.changeScript(id, (s) => ({ ...s, draft: "print(3)" }));
      gate.resolve();
      await center.flush();
      await center.load();
    });
    if (operation === "停留原页")
      expect(notify).toHaveBeenCalledExactlyOnceWith("已保存新版本 v2");
    else expect(notify).not.toHaveBeenCalled();
  },
);

it("备份写入迟到不会关掉之后打开的表单", async () => {
  const { center, host, mount } = await setup();
  const gate = deferred<void>();
  vi.spyOn(host.dialogs, "saveFile").mockResolvedValue("backup.json");
  const write = vi
    .spyOn(host.skills, "writeTextFile")
    .mockReturnValue(gate.promise);
  center.show({ kind: "backup" });
  mount();
  click("选择保存位置");
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  act(() => center.show({ kind: "create", folderId: null }));
  await act(async () => {
    gate.resolve();
    await gate.promise;
  });
  expect(center.state().overlay?.kind).toBe("create");
  expect(screen.getByLabelText("脚本名称")).toBeVisible();
});

it("AI 采纳时遇到无效名称，保留完整源码并允许就地修正", async () => {
  const { center, mount } = await setup();
  center.show({ kind: "assistant", folderId: null, id: null });
  mount();
  click("采纳为草稿");
  expect(screen.getByText(/生成的源码已保留/)).toBeVisible();
  const name = screen.getByLabelText("脚本名称");
  expect(name).toBeInvalid();
  expect(screen.getByLabelText("源代码")).toHaveValue("print(123)");
  fireEvent.change(name, { target: { value: "新脚本" } });
  expect(name).toBeValid();
  click("创建脚本");
  await screen.findByText(/已保存 v1/);
  expect(center.state().library.scripts.at(-1)).toMatchObject({
    name: "新脚本",
    revision: { source: "print(123)" },
  });
});
