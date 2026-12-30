import { Buffer } from "node:buffer";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { enterScriptCenter, startScriptBrowser } from "./scriptBrowser.ts";

async function hoverCenter(page: Page, target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error("拖动目标不可见");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 10,
  });
}
async function startDrag(page: Page, source: Locator, destination: Locator) {
  await source.hover();
  await page.mouse.down();
  await hoverCenter(page, destination);
  await expect(page.locator("[data-script-preview]")).toBeVisible();
}

test("script-center 从生产工作台创建层级，用鼠标移动脚本并保留收藏", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(105000);
  await page.setViewportSize({ width: 1350, height: 900 });
  const { sidebar, errors } = await startScriptBrowser(page, baseURL);
  const row = (name: string) =>
    sidebar.getByRole("button", { name, exact: true });
  const item = (name: string) =>
    page.getByRole("menuitem", { name, exact: true });
  async function folder(name: string, parent?: string) {
    if (parent) await row(parent).click({ button: "right" });
    else await row("添加脚本或文件夹").click();
    await item(parent ? "新建子文件夹" : "新建文件夹").click();
    const dialog = page.getByRole("dialog", { name: "新建文件夹" });
    await dialog.getByLabel("文件夹名称").fill(name);
    await dialog.getByRole("button", { name: "新建", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(row(name)).toBeVisible();
  }
  await expect(page.getByText("全部脚本", { exact: true })).toHaveCount(0);
  await folder("开发工具");
  await folder("项目构建", "开发工具");
  await folder("发布");
  await folder("每日", "发布");
  await row("发布").click();
  await expect(row("每日")).toBeHidden();
  await row("项目构建").click({ button: "right" });
  await item("新建脚本").click();
  const name = "检查所有项目的依赖版本并生成每日汇总报告";
  const form = page.getByRole("dialog", { name: "新建脚本" });
  await form.getByLabel("脚本名称").fill(name);
  await form.getByLabel("文件名", { exact: true }).fill("daily_check.py");
  await form.getByRole("button", { name: "创建脚本" }).click();
  await expect(form).toBeHidden();
  const file = (group: string) =>
    sidebar
      .getByRole("group", { name: group, exact: true })
      .getByRole("button", { name, exact: true });
  await expect(file("项目构建")).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[data-script-center]")).toContainText(name);
  await startDrag(page, row("开发工具"), row("项目构建"));
  await expect(page.locator("[data-script-preview]")).toContainText(
    "不能移到自身或下级文件夹",
  );
  await page.mouse.up();
  await expect(file("项目构建")).toBeVisible();

  await startDrag(page, file("项目构建"), row("我的收藏"));
  await page.mouse.up();
  await expect(file("我的收藏")).toBeVisible();
  await expect(file("项目构建")).toBeVisible();

  await startDrag(page, file("项目构建"), row("发布"));
  await expect(row("每日")).toBeVisible();
  await hoverCenter(page, row("每日"));
  await expect(page.locator("[data-script-preview]")).toContainText(
    "发布 / 每日",
  );
  await page.mouse.up();
  await expect(file("每日")).toBeVisible();
  await expect(file("项目构建")).toHaveCount(0);
  await expect(file("我的收藏")).toBeVisible();
  await file("我的收藏").click();
  await expect(file("我的收藏")).toHaveAttribute("aria-current", "page");
  await file("我的收藏").click({ button: "right" });
  await expect(item("删除脚本")).toHaveCount(0);
  await item("在文件夹中显示").click();
  await expect(file("每日")).toHaveAttribute("aria-current", "page");

  const appearance = page.getByRole("button", { name: /^切换至(暖白|暗夜)$/ });
  const before = await appearance.getAttribute("aria-label");
  await appearance.click();
  await expect(appearance).not.toHaveAttribute("aria-label", before!);
  await page.setViewportSize({ width: 920, height: 720 });
  const panel = sidebar.getByRole("navigation", { name: "我的脚本" });
  await expect
    .poll(() => panel.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1);
  await expect(file("每日").locator("[data-hint]")).toHaveAttribute(
    "data-hint",
    /发布 \/ 每日 \/ daily_check\.py/,
  );
  await row("搜索脚本").click();
  await sidebar.getByRole("searchbox").fill("daily_check.py");
  await expect(file("每日")).toBeVisible();
  await expect(row("项目构建")).toHaveCount(0);
  await row("关闭脚本搜索").click();
  await startDrag(page, file("每日"), row("我的脚本"));
  await page.mouse.up();
  await expect(file("每日")).toHaveCount(0);
  await expect(row(name)).toHaveCount(2);
  await page.reload();
  await enterScriptCenter(page);
  await expect(row(name)).toHaveCount(2);
  await expect(file("我的收藏")).toBeVisible();
  await expect(file("每日")).toHaveCount(0);
  // 最小窗口下拖住最后一项，让滚动区自行回到顶部后再移入首个文件夹。
  await page.setViewportSize({ width: 960, height: 640 });
  for (let i = 1; i <= 6; i++) await folder("归档 " + i);
  await row("归档 6").hover();
  const scrollTop = () => panel.evaluate((element) => element.scrollTop);
  await expect.poll(scrollTop).toBeGreaterThan(0);
  const bounds = await panel.boundingBox();
  if (!bounds) throw new Error("找不到左侧脚本树");
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 4, {
    steps: 10,
  });
  await expect.poll(scrollTop).toBe(0);
  await hoverCenter(page, row("开发工具"));
  await expect(page.locator("[data-script-preview]")).toContainText(
    "移到 开发工具",
  );
  await page.mouse.up();
  await expect(
    sidebar
      .getByRole("group", { name: "开发工具", exact: true })
      .getByRole("button", { name: "归档 6", exact: true }),
  ).toBeVisible();
  await expect(file("我的收藏")).toBeVisible();
  expect(errors).toEqual([]);
});

test("长目录从末尾跨屏导航、筛选后仍可拖入收藏", async ({ page, baseURL }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 1100, height: 700 });
  const { sidebar, errors } = await startScriptBrowser(page, baseURL);
  const row = (name: string) =>
    sidebar.getByRole("button", { name, exact: true });
  const first = row("巡检100"),
    last = row("巡检228");
  for (let i = 0; i < 3; i++) {
    await row("添加脚本或文件夹").click();
    await page.getByRole("menuitem", { name: "导入脚本", exact: true }).click();
    const form = page.getByRole("dialog", { name: "导入脚本" });
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      form.getByLabel("选择脚本文件").click(),
    ]);
    await chooser.setFiles(
      Array.from({ length: 43 }, (_, j) => ({
        name: "巡检" + (100 + i * 43 + j) + ".py",
        mimeType: "text/plain",
        buffer: Buffer.from("print(1)\n"),
      })),
    );
    await form.getByRole("button", { name: "导入副本" }).click();
    await expect(form).toBeHidden();
  }
  await expect(last).toBeInViewport();
  await expect(last.locator("svg")).toBeVisible();
  await last.click();
  await page.keyboard.press("Home");
  await expect(row("我的脚本")).toBeFocused();
  await page.keyboard.press("End");
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport();
  await row("搜索脚本").click();
  await sidebar.getByRole("searchbox").fill("巡检100");
  await expect(last).toHaveCount(0);
  await row("关闭脚本搜索").click();
  await expect(first).toBeInViewport();
  await expect(first.locator("svg")).toBeVisible();
  await last.hover();
  const pane = sidebar.getByRole("navigation", { name: "我的脚本" });
  const bounds = await pane.boundingBox();
  if (!bounds) throw new Error("未找到脚本目录");
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 2, {
    steps: 8,
  });
  await expect
    .poll(() => pane.evaluate((n) => n.scrollTop), { timeout: 15000 })
    .toBe(0);
  await hoverCenter(page, row("我的收藏"));
  await expect(page.locator("[data-script-preview]")).toBeVisible();
  await page.mouse.up();
  await expect(last).toHaveCount(2);
  expect(errors).toEqual([]);
});
