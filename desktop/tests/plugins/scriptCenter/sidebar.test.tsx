import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import {
  ScriptSidebar,
  type SidebarAction,
  type ScriptSidebarProps,
} from "../../../src/plugins/scriptCenter/sidebar/ScriptSidebar.tsx";

const folders = [
  { id: "dev", parentId: null, name: "开发工具" },
  { id: "build", parentId: "dev", name: "项目构建" },
  { id: "ci", parentId: "build", name: "持续集成" },
  { id: "data", parentId: null, name: "数据处理" },
];
const scripts: ScriptSidebarProps["scripts"] = [
  {
    id: "save",
    name: "Maven 项目打包",
    fileName: "maven_build.bat",
    language: "batch",
    folderId: "ci",
    favorite: true,
    pinned: true,
  },
  {
    id: "parse",
    name: "读取数据",
    fileName: "analyze.py",
    language: "python",
    folderId: "data",
    favorite: false,
    pinned: false,
  },
  {
    id: "ping",
    name: "检查环境",
    fileName: "check.ps1",
    language: "powershell",
    folderId: null,
    favorite: false,
    pinned: false,
  },
];
function setup(override: Partial<ScriptSidebarProps> = {}) {
  const onAction = vi.fn<(action: SidebarAction) => void>();
  const onExpandedChange = vi.fn<(ids: readonly string[]) => void>();
  const props: ScriptSidebarProps = {
    folders,
    scripts,
    selectedId: null,
    page: "overview",
    runningId: null,
    onAction,
    onExpandedChange,
    ...override,
  };
  const view = render(<ScriptSidebar {...props} />);
  return {
    ...view,
    onAction,
    onExpandedChange,
    update: (next: Partial<ScriptSidebarProps>) =>
      view.rerender(<ScriptSidebar {...props} {...next} />),
  };
}
const button = (name: string) => screen.getByRole("button", { name });
const menuItem = (name: string) => screen.getByRole("menuitem", { name });

it("初次使用在我的脚本下新建或导入，入口始终只有一棵树", async () => {
  const user = userEvent.setup();
  const { onAction } = setup({ folders: [], scripts: [] });
  expect(screen.queryByText("全部脚本")).toBeNull();
  expect(screen.queryByText("运行产物")).toBeNull();
  expect(
    within(screen.getByRole("navigation", { name: "我的脚本" })).getByRole(
      "button",
      { name: "我的收藏" },
    ),
  ).toBeInTheDocument();
  expect(screen.getByText(/新建或导入脚本/)).toBeInTheDocument();
  await user.click(button("运行记录"));
  expect(onAction).toHaveBeenLastCalledWith({ type: "nav", page: "history" });
  await user.click(button("添加脚本或文件夹"));
  await user.click(menuItem("新建文件夹"));
  expect(onAction).toHaveBeenLastCalledWith({
    type: "addFolder",
    folderId: null,
  });
});

it("打开外部脚本时逐级定位，原位置和收藏共享脚本，改名不改变路径展开", async () => {
  const user = userEvent.setup();
  const { onAction, update, onExpandedChange } = setup();
  expect(screen.queryByText("项目构建")).toBeNull();
  update({ page: "script", selectedId: "save", runningId: "save" });
  const file = button("Maven 项目打包");
  expect(file).toHaveAttribute("aria-current", "page");
  expect(file).toHaveAccessibleDescription("运行中");
  expect(
    file.querySelector("[data-hint]")?.getAttribute("data-hint"),
  ).toContain("开发工具 / 项目构建 / 持续集成 / maven_build.bat");
  expect(onExpandedChange).toHaveBeenCalledWith(["dev", "build", "ci"]);
  await user.click(button("我的收藏"));
  const link = within(
    screen.getByRole("group", { name: "我的收藏" }),
  ).getByRole("button", { name: "Maven 项目打包" });
  await user.click(link);
  expect(onAction).toHaveBeenCalledWith({ type: "open", id: "save" });
  expect(link).toHaveAttribute("aria-current", "page");
  expect(file).not.toHaveAttribute("aria-current");
  fireEvent.contextMenu(link);
  expect(screen.queryByRole("menuitem", { name: "删除脚本" })).toBeNull();
  await user.click(menuItem("取消收藏"));
  expect(onAction).toHaveBeenLastCalledWith({
    type: "favorite",
    id: "save",
    value: false,
  });
  update({
    page: "script",
    selectedId: "save",
    scripts: scripts.map((s) => ({ ...s, favorite: false })),
    folders: folders.map((f) =>
      f.id === "dev" ? { ...f, name: "日常开发" } : f,
    ),
  });
  expect(button("Maven 项目打包")).toHaveAttribute("aria-current", "page");
  expect(button("日常开发")).toHaveAttribute("aria-expanded", "true");
});

it("按文件名称检索时暂时展开匹配项，清空后恢复原来选择的目录", async () => {
  const user = userEvent.setup();
  const { onAction, onExpandedChange } = setup({ initialExpanded: ["data"] });
  await user.click(button("搜索脚本"));
  const field = screen.getByRole("searchbox", { name: "搜索脚本" });
  expect(field).toHaveFocus();
  await user.type(field, "MAVEN_");
  expect(button("Maven 项目打包")).toBeInTheDocument();
  expect(button("我的收藏")).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText("读取数据")).toBeNull();
  await user.clear(field);
  await user.type(field, "analyze.py");
  await user.keyboard("{Enter}");
  expect(onAction).toHaveBeenLastCalledWith({ type: "open", id: "parse" });
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(button("搜索脚本")).toHaveFocus();
  expect(button("数据处理")).toHaveAttribute("aria-expanded", "true");
  expect(button("开发工具")).toHaveAttribute("aria-expanded", "false");
  expect(onExpandedChange).not.toHaveBeenCalled();
});

it("右键和键盘菜单仅对目标操作，折叠和浏览目录不会误打开详情", async () => {
  const user = userEvent.setup();
  const { onAction } = setup();
  button("开发工具").focus();
  await user.keyboard("{ArrowRight}{ArrowRight}");
  expect(button("项目构建")).toHaveFocus();
  await user.keyboard("{Shift>}{F10}{/Shift}");
  await user.click(menuItem("新建子文件夹"));
  expect(onAction).toHaveBeenCalledTimes(1);
  expect(onAction).toHaveBeenLastCalledWith({
    type: "addFolder",
    folderId: "build",
  });
  fireEvent.contextMenu(button("检查环境"), { clientX: 20, clientY: 140 });
  await user.click(menuItem("移动到…"));
  expect(onAction).toHaveBeenLastCalledWith({
    type: "move",
    kind: "script",
    id: "ping",
  });
  fireEvent.contextMenu(button("我的脚本"));
  await user.click(menuItem("展开所有文件夹"));
  expect(button("持续集成")).toHaveAttribute("aria-expanded", "true");
  fireEvent.contextMenu(button("持续集成"));
  await user.click(menuItem("重命名"));
  expect(onAction).toHaveBeenLastCalledWith({
    type: "rename",
    kind: "folder",
    id: "ci",
  });
});

const originalHitTest = Object.getOwnPropertyDescriptor(
  document,
  "elementFromPoint",
);
afterEach(() => {
  if (originalHitTest)
    Object.defineProperty(document, "elementFromPoint", originalHitTest);
  else Reflect.deleteProperty(document, "elementFromPoint");
  vi.useRealTimers();
});

function pointerDrag(source: HTMLElement, target: HTMLElement) {
  let current = target;
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => current,
  });
  const pointer = {
    button: 0,
    pointerId: 7,
    isPrimary: true,
    pointerType: "mouse",
    clientX: 22,
    clientY: 56,
  };
  fireEvent.pointerDown(source, pointer);
  const move = { ...pointer, clientX: 32, clientY: 94 };
  fireEvent.pointerMove(window, move);
  return {
    over(next: HTMLElement) {
      current = next;
      fireEvent.pointerMove(window, { ...move, clientY: 114 });
    },
    release() {
      fireEvent.pointerUp(window, move);
      fireEvent.click(source, { detail: 1 });
    },
    cancel() {
      fireEvent.pointerCancel(window, move);
    },
  };
}
it("悬停自动展开并跨层移动，拒绝祖先拖入后代，不冒泡成单击", async () => {
  vi.useFakeTimers();
  const { onAction } = setup();
  const drag = pointerDrag(button("检查环境"), button("开发工具"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(550);
  });
  expect(button("开发工具")).toHaveAttribute("aria-expanded", "true");
  drag.over(button("项目构建"));
  drag.release();
  expect(onAction).toHaveBeenCalledTimes(1);
  expect(onAction).toHaveBeenCalledWith({
    type: "move",
    kind: "script",
    id: "ping",
    folderId: "build",
  });
  const cycle = pointerDrag(button("开发工具"), button("项目构建"));
  expect(screen.getByRole("status")).toHaveTextContent(
    "不能移到自身或下级文件夹",
  );
  cycle.release();
  expect(onAction).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("status")).toBeNull();
});

it("拖入收藏只添加引用，拖到根移回顶层，取消、丢失捕获与失焦均不提交", () => {
  const { onAction } = setup({ initialExpanded: ["data"] });
  const source = button("读取数据");
  pointerDrag(source, button("我的收藏")).release();
  expect(onAction).toHaveBeenLastCalledWith({
    type: "favorite",
    id: "parse",
    value: true,
  });
  pointerDrag(source, button("我的脚本")).release();
  expect(onAction).toHaveBeenLastCalledWith({
    type: "move",
    kind: "script",
    id: "parse",
    folderId: null,
  });
  pointerDrag(source, button("开发工具")).cancel();
  pointerDrag(source, button("开发工具"));
  fireEvent.keyDown(window, { key: "Escape" });
  pointerDrag(source, button("开发工具"));
  fireEvent.blur(window);
  pointerDrag(source, button("开发工具"));
  fireEvent.lostPointerCapture(source, { pointerId: 7 });
  expect(screen.queryByRole("status")).toBeNull();
  expect(onAction).toHaveBeenCalledTimes(2);
});

it("收藏组右键只整理视图，不把新建文件夹误放到根目录", async () => {
  const user = userEvent.setup();
  const { onAction } = setup();
  fireEvent.contextMenu(button("我的收藏"));
  expect(screen.queryByRole("menuitem", { name: "新建文件夹" })).toBeNull();
  await user.click(menuItem("展开收藏"));
  expect(button("Maven 项目打包")).toHaveAccessibleDescription(
    "开发工具 / 项目构建 / 持续集成",
  );
  expect(onAction).not.toHaveBeenCalled();
});

it("从概览进入搜索结果以外的脚本，清除遮挡当前位置的筛选", async () => {
  const user = userEvent.setup();
  const { update } = setup();
  await user.click(button("搜索脚本"));
  const field = screen.getByRole("searchbox", { name: "搜索脚本" });
  await user.type(field, "analyze");
  expect(screen.queryByText("Maven 项目打包")).toBeNull();
  update({ selectedId: "save", page: "script" });
  expect(field).toHaveValue("");
  expect(button("Maven 项目打包")).toHaveAttribute("aria-current", "page");
});

it("松开鼠标时复核目标，不将树的缩进误判为根，拒绝拖动期间新增的重名项", () => {
  const { onAction, update } = setup({ initialExpanded: ["data"] });
  const source = button("读取数据");
  const folder = button("开发工具");
  const group = screen.getByRole("group", { name: "数据处理" });
  pointerDrag(source, group).release();
  expect(onAction).not.toHaveBeenCalled();
  const drag = pointerDrag(source, folder);
  expect(screen.getByRole("status")).toHaveTextContent("移到 开发工具");
  update({
    scripts: scripts.map((s) =>
      s.id === "ping" ? { ...s, name: "读取数据", folderId: "dev" } : s,
    ),
  });
  drag.release();
  expect(onAction).not.toHaveBeenCalled();
  expect(screen.queryByRole("status")).toBeNull();
});

it("搜索结果可直接拖入收藏，右键定位原件时不会打开脚本", async () => {
  const user = userEvent.setup();
  const { onAction, update } = setup();
  await user.click(button("搜索脚本"));
  await user.type(screen.getByRole("searchbox"), "analyze");
  pointerDrag(button("读取数据"), button("我的收藏")).release();
  expect(onAction).toHaveBeenCalledWith({
    type: "favorite",
    id: "parse",
    value: true,
  });
  update({
    scripts: scripts.map((s) =>
      s.id === "parse" ? { ...s, favorite: true } : s,
    ),
  });
  const link = within(
    screen.getByRole("group", { name: "我的收藏" }),
  ).getByRole("button", { name: "读取数据" });
  fireEvent.contextMenu(link);
  await user.click(menuItem("在文件夹中显示"));
  const original = within(
    screen.getByRole("group", { name: "数据处理" }),
  ).getByRole("button", { name: "读取数据" });
  expect(original).toHaveFocus();
  expect(onAction).toHaveBeenCalledTimes(1);
});
