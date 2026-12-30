import { Buffer } from "node:buffer";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { enterScriptCenter, startScriptBrowser } from "./scriptBrowser.ts";

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const menu = (page: Page, name: string) =>
  page.getByRole(name === "管理方案" ? "menuitem" : "menuitemradio", {
    name,
    exact: true,
  });
const tile = (page: Page, key: string) =>
  page.locator(`[data-script-tile="${key}"]`);

async function box(target: Locator) {
  const bounds = await target.boundingBox();
  if (!bounds) throw Error("找不到目标位置 " + target.toString());
  return bounds;
}
async function grab(page: Page, target: Locator) {
  const { x, y, width, height } = await box(target);
  const left = x + width / 2,
    top = y + height / 2;
  await page.mouse.move(left, top);
  await page.mouse.down();
  return { left, top };
}
async function drag(page: Page, handle: Locator, dx: number, dy: number) {
  const { left, top } = await grab(page, handle);
  await page.mouse.move(left + dx, top + dy, { steps: 12 });
  await page.mouse.up();
}
async function shape(page: Page) {
  return page.locator("[data-script-tile]").evaluateAll((nodes) =>
    nodes.map((n) => {
      const el = n as HTMLElement;
      return [
        el.dataset.scriptTile,
        el.style.left,
        el.style.top,
        el.style.width,
        el.style.height,
      ];
    }),
  );
}
async function addScripts(page: Page, side: Locator, more: string[] = []) {
  await button(page, "导入脚本").click();
  const form = page.getByRole("dialog", { name: "导入脚本" });
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    form.getByLabel("选择脚本文件").click(),
  ]);
  await chooser.setFiles(
    ["统计", "打包", "检查", "日志", "导出", ...more].map((name, index) => ({
      name: name + ".py",
      mimeType: "text/plain",
      buffer: Buffer.from(`print(${index})\n`, "utf8"),
    })),
  );
  await button(form, "导入副本").click();
  await expect(form).toBeHidden();
  await button(side, "概览").click();
}
async function choosePlan(page: Page, label: string) {
  await button(page, "画布方案").click();
  await menu(page, label).click();
}

test("个人概览从默认布局拆分，收起的单脚本仍可运行，方案重载、恢复默认与切换互不覆盖", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1460, height: 900 });
  const { sidebar, errors } = await startScriptBrowser(page, baseURL);
  await addScripts(page, sidebar);
  const original = page.locator(".sc-default > section");
  await expect(original).toHaveCount(3);
  const a = await box(original.nth(0)),
    b = await box(original.nth(1)),
    c = await box(original.nth(2));
  expect(a.y).toBeCloseTo(b.y, 0);
  expect(a.x + a.width).toBeLessThan(b.x);
  expect(c.width).toBeGreaterThan(a.width + b.width);
  await expect(page.locator("[data-drag-card]")).toHaveCount(0);
  await button(page, "编辑画布").click();
  await button(page, "拆分").click();
  const scripts = page.locator('[data-script-tile^="script:"]');
  await expect(scripts).toHaveCount(5);
  const first = scripts.first();
  await button(first, "收起统计").click();
  await expect(button(first, "展开统计")).toBeVisible();
  const edited = await shape(page);
  await button(page, "另存为方案").click();
  const save = page.getByRole("dialog", { name: "另存为方案" });
  await save.getByLabel("方案名称").fill("日常检查");
  await button(save, "保存并应用").click();
  await expect(button(page, "画布方案")).toHaveText("日常检查");
  await expect(first.getByRole("button", { name: "运行 统计" })).toBeVisible();
  await expect(page.locator("[data-resize-card]")).toHaveCount(0);
  await page.reload();
  await enterScriptCenter(page);
  await expect(button(page, "画布方案")).toHaveText("日常检查");
  expect(await shape(page)).toEqual(edited);
  await choosePlan(page, "恢复默认布局");
  await expect(original).toHaveCount(3);
  await choosePlan(page, "日常检查");
  expect(await shape(page)).toEqual(edited);
  await choosePlan(page, "管理方案");
  await button(page, "复制 日常检查").click();
  await page.getByLabel("方案名称").fill("出差");
  await button(page, "创建副本").click();
  await button(page, "重命名 出差").click();
  await page.getByLabel("方案名称").fill("轻量");
  await button(page.getByRole("dialog"), "保存").click();
  await button(page, "删除 日常检查").click();
  await button(page, "删除方案").click();
  await expect(original).toHaveCount(3);
  await choosePlan(page, "轻量");
  expect(await shape(page)).toEqual(edited);
  await page.setViewportSize({ width: 960, height: 640 });
  await expect
    .poll(() =>
      page
        .locator(".sc-overview")
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    )
    .toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

test("贴右边的卡片能从左下角扩宽，撤销重做和取消不会覆盖概览", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 920 });
  const { errors } = await startScriptBrowser(page, baseURL);
  await button(page, "编辑画布").click();
  const before = await shape(page);
  const quick = tile(page, "quick");
  const orig = await box(quick);
  await drag(page, page.locator('[data-resize-left="quick"]'), -110, 70);
  await expect
    .poll(async () => (await box(quick)).width)
    .toBeGreaterThan(orig.width + 80);
  const after = await box(quick);
  expect(after.x + after.width).toBeCloseTo(orig.x + orig.width, 0);
  expect(after.height).toBeGreaterThan(orig.height + 55);
  const changed = await shape(page);
  await button(page, "撤销布局调整").click();
  expect(await shape(page)).toEqual(before);
  await button(page, "重做布局调整").click();
  expect(await shape(page)).toEqual(changed);
  await button(page, "取消").click();
  await expect(page.locator(".sc-default")).toBeVisible();
  await button(page, "编辑画布").click();
  expect(await shape(page)).toEqual(before);
  await drag(page, page.locator('[data-resize-card="trend"]'), -86, 42);
  await button(page, "保存并应用").click();
  await expect(button(page, "画布方案")).toHaveText("我的概览");
  const saved = await shape(page);
  expect(saved).not.toEqual(before);
  await page.reload();
  await enterScriptCenter(page);
  expect(await shape(page)).toEqual(saved);
  expect(errors).toEqual([]);
});

test("按住卡片靠近可视区底部停止移动时继续滚动；松开后停止且一次撤销即可还原", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1260, height: 666 });
  const { errors } = await startScriptBrowser(page, baseURL);
  await button(page, "编辑画布").click();
  const before = await shape(page);
  const scroll = page.locator(".sc-overview");
  const { left } = await grab(page, page.locator('[data-drag-card="quick"]'));
  const area = await box(scroll);
  await page.mouse.move(left, area.y + area.height - 6, { steps: 8 });
  const atEdge = await scroll.evaluate((el) => el.scrollTop);
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(atEdge + 54);
  await page.mouse.up();
  const scrollTop = await scroll.evaluate((el) => el.scrollTop);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  expect(await scroll.evaluate((el) => el.scrollTop)).toBeCloseTo(scrollTop, 0);
  await button(page, "撤销布局调整").click();
  expect(await shape(page)).toEqual(before);
  expect(errors).toEqual([]);
});

test("在长列表里按文件名查找并添加未设为常用的脚本，关闭编辑后只出现一张卡片", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1410, height: 820 });
  const { sidebar, errors } = await startScriptBrowser(page, baseURL);
  await addScripts(
    page,
    sidebar,
    Array.from({ length: 24 }, (_, i) => "远程检查" + (i + 1)),
  );
  await button(page, "编辑画布").click();
  await button(page, "添加卡片").click();
  const picker = page.getByRole("dialog", { name: "添加卡片" });
  const search = picker.getByLabel("搜索卡片、脚本或文件夹");
  await search.fill("24.py");
  await picker.getByRole("option", { name: "远程检查24", exact: true }).click();
  await expect(picker).toBeHidden();
  await button(page, "保存并应用").click();
  const single = page.locator('[data-script-tile^="script:"]');
  await expect(single).toHaveCount(1);
  await expect(single).toContainText("远程检查24");
  await expect(tile(page, "quick")).not.toContainText("远程检查24");
  await expect(
    single.getByRole("button", { name: "运行", exact: true }),
  ).toBeEnabled();
  expect(errors).toEqual([]);
});

test("编辑时轻点或键盘激活标题可微调，拖回原位不误开，应用一次可整体撤销", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1280, height: 740 });
  const { errors } = await startScriptBrowser(page, baseURL);
  const header = button(page, "调整卡片 运行趋势");
  const dialog = page.getByRole("dialog", { name: "调整卡片" });
  const range = (name: string) => dialog.getByRole("slider", { name });
  await expect(header).toHaveCount(0);
  await button(page, "编辑画布").click();
  const before = await shape(page);
  await header.click();
  await expect(dialog).toBeVisible();
  await expect(button(dialog, "应用调整")).toBeDisabled();
  await range("宽度").press("End");
  await expect(range("宽度")).toHaveAttribute("aria-valuetext", "100%");
  await expect(range("距左侧")).toBeDisabled();
  await range("高度").press("ArrowRight");
  await range("距顶部").press("ArrowRight");
  expect(await shape(page)).toEqual(before);
  await button(dialog, "应用调整").click();
  await expect(dialog).toBeHidden();
  const after = await shape(page);
  expect(after.find((parts) => parts[0] === "trend")).toEqual([
    "trend",
    "0%",
    "1px",
    "100%",
    "337px",
  ]);
  await button(page, "撤销布局调整").click();
  expect(await shape(page)).toEqual(before);
  await header.press("Enter");
  await expect(dialog).toBeVisible();
  await range("宽度").press("Home");
  await button(dialog, "取消").click();
  expect(await shape(page)).toEqual(before);
  await header.click({ button: "right" });
  await expect(dialog).toBeVisible();
  await button(dialog, "取消").click();
  const { left, top } = await grab(page, header);
  await page.mouse.move(left + 90, top + 46, { steps: 8 });
  await page.mouse.move(left, top, { steps: 8 });
  await page.mouse.up();
  await expect(dialog).toBeHidden();
  await button(page, "重做布局调整").click();
  expect(await shape(page)).toEqual(after);
  await button(page, "保存并应用").click();
  await expect(header).toHaveCount(0);
  await page.reload();
  await enterScriptCenter(page);
  expect(await shape(page)).toEqual(after);
  expect(errors).toEqual([]);
});

test("最小桌面窗口和三档字号下保持操作可见，长脚本名不会挤掉运行和画布控件", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 960, height: 640 });
  const { sidebar, errors } = await startScriptBrowser(page, baseURL);
  const main = page.locator("[data-script-center]");
  const name = "日志分析与统计报表生成".repeat(6);
  await button(main, "新建脚本").click();
  const form = page.getByRole("dialog", { name: "新建脚本" });
  await form.getByLabel("脚本名称").fill(name);
  await button(form, "创建脚本").click();
  const sizeDialog = page.getByRole("dialog", { name: "设置" });
  const scale = sizeDialog.getByRole("spinbutton", { name: "界面字号" });
  const ensureFits = async (label: string) => {
    await expect
      .poll(
        () =>
          main
            .locator(".sc-work")
            .evaluate((work) => work.scrollWidth - work.clientWidth),
        { message: label },
      )
      .toBeLessThanOrEqual(1);
    expect(
      await sidebar.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
  };
  for (const [tone, size] of [
    ["暖白", 20],
    ["暗夜", 12],
    ["暖白", 14],
  ] as const) {
    await button(page, "设置").click();
    await button(sizeDialog, tone).click();
    await scale.fill(String(size));
    await scale.press("Enter");
    await expect(main).toHaveCSS("font-size", size + "px");
    await page.keyboard.press("Escape");
    await expect(sizeDialog).toBeHidden();
    await button(sidebar, name).click();
    await ensureFits("详情 " + size);
    await expect(button(main, "运行")).toBeInViewport();
    await button(sidebar, "概览").click();
    await ensureFits("概览 " + size);
    const pin = button(main, name);
    await pin.scrollIntoViewIfNeeded();
    const row = await box(pin);
    expect(row.height).toBeLessThan(48);
    await expect(button(main, "运行 " + name)).toBeInViewport();
    await button(main, "编辑画布").click();
    await ensureFits("编辑画布 " + size);
    await button(main, "调整卡片 常用脚本").click();
    const modal = page.getByRole("dialog", { name: "调整卡片" });
    await expect(modal).toBeVisible();
    await button(modal, "取消").click();
    await button(main, "取消").click();
  }
  expect(errors).toEqual([]);
});

test("通栏拖到顶部再拖回不会留下空白，参考线随手势消失，保存重载后仍可复原", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 1020 });
  const { errors } = await startScriptBrowser(page, baseURL);
  await button(page, "编辑画布").click();
  const before = await shape(page);
  const board = page.locator("[data-script-canvas]");
  const dragRecent = async (dy: number) => {
    const { left, top } = await grab(
      page,
      page.locator('[data-drag-card="recent"]'),
    );
    await page.mouse.move(left, top + dy, { steps: 14 });
    const x = page.locator('[data-guide-axis="vertical"]');
    const y = page.locator('[data-guide-axis="horizontal"]');
    await expect(x).toBeVisible();
    await expect(y).toBeVisible();
    const area = await box(board);
    const card = await box(tile(page, "recent"));
    expect(Math.abs((await box(x)).x - area.x - area.width / 2)).toBeLessThan(
      1.5,
    );
    expect(Math.abs((await box(y)).y - card.y)).toBeLessThan(1.5);
    await page.mouse.up();
    await expect(page.locator("[data-guide-axis]")).toHaveCount(0);
  };
  await dragRecent(-352);
  await dragRecent(344);
  expect(await shape(page)).toEqual(before);
  await button(page, "撤销布局调整").click();
  await expect(tile(page, "recent")).toHaveCSS("top", "0px");
  await button(page, "保存并应用").click();
  await page.reload();
  await enterScriptCenter(page);
  await button(page, "编辑画布").click();
  await dragRecent(348);
  expect(await shape(page)).toEqual(before);
  await button(page, "保存并应用").click();
  await expect(tile(page, "trend")).toHaveCSS("top", "0px");
  await page.reload();
  await enterScriptCenter(page);
  expect(await shape(page)).toEqual(before);
  await expect(page.locator("[data-guide-axis]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("缩放卡片底边对齐及清理整行空白可以撤销，减少动态效果时仍看得见对齐线", async ({
  page,
  baseURL,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1420, height: 1040 });
  const { errors } = await startScriptBrowser(page, baseURL);
  await button(page, "编辑画布").click();
  const grip = page.locator('[data-resize-card="trend"]');
  await drag(page, grip, 0, -56);
  const { left, top } = await grab(page, grip);
  await page.mouse.move(left, top + 52, { steps: 7 });
  const guide = page.locator('[data-guide-axis="horizontal"]');
  await expect(guide).toBeVisible();
  const quick = await box(tile(page, "quick"));
  expect(Math.abs((await box(guide)).y - quick.y - quick.height)).toBeLessThan(
    2,
  );
  await page.mouse.up();
  await expect(guide).toHaveCount(0);
  await expect(tile(page, "trend")).toHaveCSS("height", "336px");
  await drag(page, page.locator('[data-drag-card="recent"]'), 0, 112);
  const gap = await shape(page);
  await button(page, "布局").click();
  await page.getByRole("menuitem", { name: "消除空行" }).click();
  await expect(tile(page, "recent")).toHaveCSS("top", "352px");
  await button(page, "撤销布局调整").click();
  expect(await shape(page)).toEqual(gap);
  await button(page, "重做布局调整").click();
  await button(page, "保存并应用").click();
  await expect(page.locator(".sc-card .sc-light").first()).toHaveCSS(
    "display",
    "none",
  );
  expect(errors).toEqual([]);
});
