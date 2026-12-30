import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { enterScriptCenter, startScriptBrowser } from "./scriptBrowser.ts";

const button = (scope: Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const tab = (scope: Locator, name: string) =>
  scope.getByRole("tab", { name, exact: true });
const dialog = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });
const menu = (page: Page, name: string) =>
  page.getByRole("menuitem", { name, exact: true });
const local = (name: string, text: string) => ({
  name,
  mimeType: "text/plain",
  buffer: Buffer.from(text, "utf8"),
});

async function chooseFiles(page: Page, files: ReturnType<typeof local>[]) {
  const form = dialog(page, "导入脚本");
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    form.getByLabel("选择脚本文件").click(),
  ]);
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles(files);
  await button(form, "导入副本").click();
}

async function importScript(
  page: Page,
  sidebar: Locator,
  name: string,
  text: string,
) {
  await button(sidebar, "添加脚本或文件夹").click();
  await menu(page, "导入脚本").click();
  await chooseFiles(page, [local(name, text)]);
  await expect(dialog(page, "导入脚本")).toBeHidden();
  const detail = page.locator("[data-script-detail]");
  await expect(detail).toContainText(name);
  return detail;
}

async function replaceSource(editor: Locator, text: string) {
  await editor.click();
  await editor.press("ControlOrMeta+a");
  await editor.page().keyboard.insertText(text);
  await expect(editor).toHaveText(text);
}

// 编辑器自身可横向滚动。工作区、侧栏和弹窗不能挤出窗口或让整页跟着滚动。
async function fitsWindow(panel: Locator) {
  await expect(panel).toBeVisible();
  await expect
    .poll(() =>
      panel.evaluate((node) => {
        const { left, right } = node.getBoundingClientRect();
        return Math.max(
          node.scrollWidth - node.clientWidth,
          document.documentElement.scrollWidth - innerWidth,
          right - innerWidth,
          -left,
        );
      }),
    )
    .toBeLessThanOrEqual(1);
}

test.describe("script-center 本地脚本", () => {
  test.describe.configure({ timeout: 90000 });

  test("保护未保存的新建脚本和参数，支持从空库直接进入找回副本", async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 960, height: 640 });
    const { errors } = await startScriptBrowser(page, baseURL);
    const main = page.locator("[data-script-center]");
    await button(main, "从备份找回").click();
    await button(dialog(page, "从本地副本找回脚本"), "取消").click();
    const create = dialog(page, "新建脚本");
    const discard = page.getByRole("alertdialog", { name: "放弃未保存的修改" });
    await button(main, "新建脚本").click();
    await button(create, "取消").click();
    await expect(create).toBeHidden();
    await expect(discard).toBeHidden();

    await button(main, "新建脚本").click();
    await create.getByLabel("脚本名称").fill("每日巡检");
    await create.getByLabel("源代码").fill("print('保留输入')");
    await page.keyboard.press("Escape");
    await expect(discard).toBeVisible();
    await button(discard, "继续编辑").click();
    await expect(create.getByLabel("源代码")).toHaveValue("print('保留输入')");
    await page.mouse.click(8, 8);
    await expect(discard).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(discard).toBeHidden();
    await expect(create.getByLabel("脚本名称")).toHaveValue("每日巡检");
    await button(create, "创建脚本").click();
    await tab(main, "运行参数").click();
    await button(main, "配置参数").click();
    const params = dialog(page, "配置运行参数");
    await params.getByLabel("方案名称").fill("保留方案");
    await button(params, "关闭").click();
    await button(discard, "继续编辑").click();
    await expect(params.getByLabel("方案名称")).toHaveValue("保留方案");
    await button(params, "取消").click();
    await button(discard, "放弃修改").click();
    await expect(params).toBeHidden();
    await expect(main).not.toContainText("保留方案");
    expect(errors).toEqual([]);
  });

  test("批量转码可先核对中文和编码声明，取消后不残留，重载后副本完整", async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 960, height: 640 });
    const { sidebar, errors } = await startScriptBrowser(page, baseURL);
    const bytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
    const batch = [
      local("现有.js", "console.log(123)"),
      {
        ...local("构建.cmd", ""),
        buffer: Buffer.concat([Buffer.from("echo "), bytes]),
      },
      {
        ...local("工具.ps1", ""),
        buffer: Buffer.from("\ufeffWrite-Output '中文'", "utf16le"),
      },
      {
        ...local("汇总.py", ""),
        buffer: Buffer.concat([
          Buffer.from("# coding: gbk\nprint('"),
          bytes,
          Buffer.from("')"),
        ]),
      },
    ];
    const preview = dialog(page, "确认脚本编码");
    async function select() {
      await button(sidebar, "添加脚本或文件夹").click();
      await menu(page, "导入脚本").click();
      await chooseFiles(page, batch);
      await fitsWindow(preview);
      await expect(preview).toContainText("echo 中文");
      await expect(preview).toContainText("Write-Output '中文'");
      await expect(preview).toContainText("# coding: utf-8");
      await expect(button(sidebar, "现有")).toHaveCount(0);
    }
    await select();
    await button(preview, "取消").click();
    await select();
    await button(preview, "导入 4 个副本").click();
    const editor = page.getByRole("textbox", { name: "脚本源码" });
    await expect(editor).toContainText("print('中文')");
    await page.reload();
    await enterScriptCenter(page);
    for (const [name, line] of [
      ["构建", "echo 中文"],
      ["工具", "Write-Output '中文'"],
      ["汇总", "# coding: utf-8"],
    ] as const) {
      await button(sidebar, name).click();
      await tab(page.locator("[data-script-detail]"), "源代码").click();
      await expect(editor).toContainText(line);
    }
    expect(errors).toEqual([]);
  });

  test("从文件夹批量导入同名脚本，失败不留半批，副本独立保存", async ({
    page,
    baseURL,
  }) => {
    const { sidebar, errors } = await startScriptBrowser(page, baseURL);
    const center = page.locator("[data-script-center]");
    await button(sidebar, "添加脚本或文件夹").click();
    await menu(page, "新建文件夹").click();
    const folder = dialog(page, "新建文件夹");
    await folder.getByLabel("文件夹名称").fill("研发部 月报");
    await button(folder, "新建").click();
    await button(sidebar, "研发部 月报").click({ button: "right" });
    await menu(page, "导入脚本").click();

    const python = 'print("原始报表")';
    const node = 'console.log("同名脚本")';
    const first = local("月报.py", "\uFEFF" + python);
    await chooseFiles(page, [
      first,
      local("过大.py", "x".repeat(256 * 1024 + 1)),
    ]);
    const form = dialog(page, "导入脚本");
    await expect(form.getByRole("alert")).toContainText(
      "单个脚本不能超过 256 KiB",
    );
    await expect(button(sidebar, "月报")).toHaveCount(0);
    await chooseFiles(page, [first, local("月报.js", node)]);
    await expect(form).toBeHidden();
    await expect(
      page.getByRole("status").filter({ hasText: "已导入 2 个脚本副本" }),
    ).toHaveText("已导入 2 个脚本副本，原文件保持不变");

    const group = sidebar.getByRole("group", {
      name: "研发部 月报",
      exact: true,
    });
    const original = button(group, "月报");
    const other = button(group, "月报 (2)");
    const editor = center.getByRole("textbox", { name: "脚本源码" });
    await expect(original).toBeVisible();
    await expect(other).toHaveAttribute("aria-current", "page");
    await expect(editor).toHaveText(node);
    await other.click({ button: "right" });
    await menu(page, "重命名").click();
    const rename = dialog(page, "重命名脚本");
    await rename.getByLabel("脚本名称").fill(" 月报 ");
    await button(rename, "保存").click();
    await expect(rename.getByRole("alert")).toHaveText("这里已有同名脚本");
    await button(rename, "取消").click();

    await original.click({ button: "right" });
    await menu(page, "创建副本").click();
    const copy = button(group, "月报 副本");
    await expect(copy).toHaveAttribute("aria-current", "page");
    await expect(editor).toHaveText(python);
    const revised = 'print("仅修改副本")';
    await replaceSource(editor, revised);
    await button(center, "保存版本").click();
    await expect(center).toContainText("已保存 v2");
    await page.reload();
    await enterScriptCenter(page);
    for (const [entry, text] of [
      [original, python],
      [other, node],
      [copy, revised],
    ] as const) {
      await entry.click();
      await tab(center, "源代码").click();
      await expect(editor).toHaveText(text);
    }
    expect(errors).toEqual([]);
  });

  test("看到本机草稿后直接刷新，最后一次输入仍可恢复和放弃", async ({
    page,
    baseURL,
  }) => {
    const { sidebar, errors } = await startScriptBrowser(page, baseURL);
    const original = 'print("正式版本")';
    const detail = await importScript(page, sidebar, "刷新验证.py", original);
    const editor = detail.getByRole("textbox", { name: "脚本源码" });
    const revised = 'print("刚刚输入的中文")';
    await replaceSource(editor, revised);
    // 用户在看到草稿提示的瞬间就可能刷新，这里不应增加等待或其他写入。
    await expect(detail).toContainText("本机草稿");
    await page.reload();
    await enterScriptCenter(page);
    await button(sidebar, "刷新验证").click();
    await expect(detail).toContainText("源码有未保存的草稿");
    await button(detail, "检查草稿").click();
    await expect(editor).toHaveText(revised);
    await button(detail, "放弃草稿").click();
    await button(dialog(page, "放弃当前草稿？"), "放弃草稿").click();
    await expect(editor).toHaveText(original);
    await editor.click();
    await editor.press("ControlOrMeta+z");
    await expect(editor).toHaveText(original);
    await expect(detail).toContainText("已保存 v1");
    await expect(button(detail, "保存版本")).toBeDisabled();
    expect(errors).toEqual([]);
  });

  test("源码草稿跨重载，版本差异可查，恢复保留历史，预览不运行本机脚本", async ({
    page,
    baseURL,
  }) => {
    await page.clock.install();
    const { sidebar, errors } = await startScriptBrowser(page, baseURL);
    const center = page.locator("[data-script-center]");
    const original = 'print("旧版本")';
    const revised = 'print("已修改")';
    const detail = await importScript(page, sidebar, "检查.py", original);
    const editor = detail.getByRole("textbox", { name: "脚本源码" });
    await expect(editor).toHaveText(original);
    await expect(button(detail, "保存版本")).toBeDisabled();
    await replaceSource(editor, revised);
    await expect(detail).toContainText("本机草稿 · 请保存版本后再运行");
    // 保留正常编辑后停留片刻再刷新的路径，刷新前不做其他写库操作。
    await page.clock.fastForward(1000);
    await page.reload();
    await enterScriptCenter(page);
    await button(sidebar, "检查").click();
    await expect(detail).toContainText("源码有未保存的草稿");
    await button(detail, "检查草稿").click();
    await expect(editor).toHaveText(revised);
    await button(detail, "保存版本").click();
    await expect(detail).toContainText("已保存 v2");
    await replaceSource(editor, 'print("误改")');
    await button(detail, "放弃草稿").click();
    const discard = dialog(page, "放弃当前草稿？");
    await button(discard, "放弃草稿").click();
    await expect(editor).toHaveText(revised);
    await expect(button(detail, "保存版本")).toBeDisabled();

    await tab(detail, "版本历史").click();
    await button(detail, "查看差异").click();
    const diff = detail.getByRole("region", { name: "脚本更改预览" });
    await expect(diff).toContainText("旧版本");
    await expect(diff).toContainText("已修改");
    await button(detail, "恢复").click();
    await button(dialog(page, "恢复版本 v1"), "恢复为新版本").click();
    await expect(editor).toHaveText(original);
    await expect(detail).toContainText("已保存 v3");
    await tab(detail, "版本历史").click();
    await expect(detail).toContainText("恢复自 v1");
    for (const version of ["v1", "v2", "v3"]) {
      await expect(detail.getByText(version, { exact: true })).toBeVisible();
    }

    await button(sidebar, "概览").click();
    await button(center, "运行 检查").click();
    await expect(center.getByRole("alert")).toContainText(
      "网页预览可编辑脚本和参数，不会启动本机程序",
    );
    await button(sidebar, "运行记录").click();
    await expect(center).toContainText("暂无运行记录");
    expect(errors).toEqual([]);
  });

  test("窄窗下更换本机解释器，另存并切换参数方案，概览沿用当前方案", async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 960, height: 640 });
    const { sidebar, errors } = await startScriptBrowser(page, baseURL);
    const name = "按工作目录批量检查项目依赖并生成每日变更报告";
    const detail = await importScript(
      page,
      sidebar,
      name + ".py",
      'print("文件名和路径含中文")',
    );
    await fitsWindow(detail);
    await fitsWindow(sidebar);
    await tab(detail, "运行参数").click();
    await button(detail, "更换").click();
    const choose = async (scope: Locator, label: string, option: string) => {
      await scope.getByRole("combobox", { name: label, exact: true }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    const interpreter = dialog(page, "选择解释器");
    await choose(interpreter, "本机解释器", "指定其他路径…");
    const path = interpreter.getByLabel("解释器路径");
    await path.fill("python.exe");
    await button(interpreter, "保存").click();
    await expect(interpreter.getByRole("alert")).toHaveText(
      "解释器需要本机绝对路径",
    );
    const python =
      "C:\\开发环境\\项目自动检测组件\\隔离环境\\Python 3.12\\Scripts\\python.exe";
    await path.fill(python);
    await fitsWindow(interpreter);
    await button(interpreter, "保存").click();
    await expect(detail).toContainText("单独指定");
    await expect(detail.getByText(python, { exact: true })).toBeVisible();
    await fitsWindow(detail);

    await button(detail, "配置参数").click();
    const setup = dialog(page, "配置运行参数");
    await setup.getByRole("checkbox", { name: "另存为新方案" }).press("Space");
    const profile = dialog(page, "另存为参数方案");
    const config =
      "只检查生产依赖（合并所有业务模块的静态检查结果、依赖版本差异和打包日志并生成每日归档清单）";
    await profile.getByLabel("方案名称").fill(config);
    await profile.getByLabel("超时时间（秒）").fill("120");
    const cwd = "D:\\研发资料\\构建结果\\项目组 01";
    await profile.getByLabel("工作目录").fill(cwd);
    await profile.locator("summary").filter({ hasText: "标准输入" }).click();
    await expect(profile.getByLabel("产物路径")).toHaveCount(0);
    const stdin = "每日检查\n订单模块";
    await profile.getByRole("textbox", { name: "标准输入" }).fill(stdin);
    await button(profile, "添加参数").click();
    await profile.getByLabel("参数 1 显示名称").fill("项目名称");
    await profile.getByLabel("参数 1 选项名").fill("--project");
    await profile.getByLabel("参数 1 值").fill("订单模块");
    await button(profile, "添加参数").click();
    await choose(profile, "参数 2 类型", "开关");
    await profile.getByLabel("参数 2 显示名称").fill("跳过缓存");
    await button(profile, "保存").click();
    await expect(profile.getByRole("alert")).toContainText(
      "开关参数需要填写选项名",
    );
    await profile.getByLabel("参数 2 选项名").fill("--no-cache");
    await fitsWindow(profile);
    await button(profile, "保存").click();
    await expect(profile).toBeHidden();

    const active = detail.getByRole("combobox", { name: "参数方案" });
    const project = detail.getByRole("textbox", { name: "项目名称" });
    const flag = detail.getByRole("switch", { name: "跳过缓存" });
    await expect(active).toHaveText(config);
    await expect(detail).toContainText(cwd + " · 120 秒");
    await expect(project).toHaveValue("订单模块");
    await expect(flag).toBeChecked();
    await project.fill("库存模块");
    await flag.press("Space");
    await expect(flag).not.toBeChecked();
    await choose(detail, "参数方案", "默认方案");
    await expect(project).toHaveCount(0);
    await expect(flag).toHaveCount(0);
    await expect(detail).toContainText("临时目录 · 60 秒");
    await choose(detail, "参数方案", config);
    await expect(project).toHaveValue("库存模块");
    await expect(flag).not.toBeChecked();
    await fitsWindow(detail);

    await page.reload();
    await enterScriptCenter(page);
    const center = page.locator("[data-script-center]");
    await button(sidebar, "概览").click();
    await expect(center.getByText(config, { exact: true })).toBeVisible();
    await expect(
      center.getByRole("combobox", { name: "参数方案" }),
    ).toHaveCount(0);
    await expect(button(center, "配置参数")).toHaveCount(0);
    await fitsWindow(center);
    await button(sidebar, name).click();
    await expect(active).toHaveText(config);
    await expect(detail.getByText(python, { exact: true })).toBeVisible();
    await expect(project).toHaveValue("库存模块");
    await expect(flag).not.toBeChecked();
    await button(detail, "配置参数").click();
    await setup.locator("summary").filter({ hasText: "标准输入" }).click();
    await expect(setup.getByRole("textbox", { name: "标准输入" })).toHaveValue(
      stdin,
    );
    await button(setup, "取消").click();
    await fitsWindow(detail);
    expect(errors).toEqual([]);
  });
});

test("多窗口保存冲突可以先导出，再挑选找回的脚本，不覆盖另一个窗口", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90000);
  const { sidebar, errors } = await startScriptBrowser(page, baseURL);
  const one = 'print("最初的版本")',
    two = 'print("在另一个窗口保存")',
    draft = 'print("本窗口的手工草稿")';
  await importScript(page, sidebar, "报表.py", one);
  const other = await page.context().newPage();
  try {
    const { sidebar: second, errors: otherErrors } = await startScriptBrowser(
      other,
      baseURL,
    );
    await button(second, "报表").click();
    const editor = other.getByRole("textbox", { name: "脚本源码" });
    const main = other.locator("[data-script-center]");
    await tab(main, "源代码").click();
    await expect(editor).toHaveText(one);
    await replaceSource(page.getByRole("textbox", { name: "脚本源码" }), two);
    await button(page.locator("[data-script-center]"), "保存版本").click();
    await expect(page.locator("[data-script-detail]")).toContainText(
      "已保存 v2",
    );
    await replaceSource(editor, draft);
    await expect(main.getByRole("alert")).toContainText("另一窗口已更新");
    await button(main, "导出本地副本").click();
    const [download] = await Promise.all([
      other.waitForEvent("download"),
      button(dialog(other, "导出本地副本"), "选择保存位置").click(),
    ]);
    const buffer = await readFile(await download.path());
    expect(JSON.parse(buffer.toString("utf8"))).toMatchObject({
      library: { scripts: [{ draft, revision: { source: one } }] },
    });
    await button(main, "重新加载").click();
    await button(
      dialog(other, "重新加载脚本库？"),
      "放弃本地修改并重载",
    ).click();
    await expect(main.getByRole("alert")).toHaveCount(0);
    await button(second, "报表").click();
    await tab(main, "源代码").click();
    await expect(editor).toHaveText(two);
    await button(second, "我的脚本").click({ button: "right" });
    await menu(other, "备份与恢复").hover();
    await menu(other, "从副本找回脚本").click();
    const select = dialog(other, "从本地副本找回脚本");
    await select
      .getByLabel("选择备份文件")
      .setInputFiles(local("bad.json", "{}"));
    await button(select, "查看脚本").click();
    await expect(select.getByRole("alert")).toContainText("完整 JSON");
    await select.getByLabel("选择备份文件").setInputFiles({
      name: download.suggestedFilename(),
      mimeType: "application/json",
      buffer,
    });
    await button(select, "查看脚本").click();
    const recover = dialog(other, "选择要找回的脚本");
    await expect(recover).toContainText("含草稿");
    await button(recover, "找回 1 个脚本").click();
    await expect(recover).toBeHidden();
    await expect(button(second, "找回的脚本")).toBeVisible();
    await other.reload();
    await enterScriptCenter(other);
    const branch = button(second, "找回的脚本");
    if ((await branch.getAttribute("aria-expanded")) !== "true")
      await branch.click();
    await button(
      second.getByRole("group", { name: "找回的脚本" }),
      "报表",
    ).click();
    await tab(main, "源代码").click();
    await expect(editor).toHaveText(draft);
    await expect(button(second, "报表")).toHaveCount(2);
    expect([...errors, ...otherErrors]).toEqual([]);
  } finally {
    await other.close({ runBeforeUnload: false });
  }
});

test("连续导入成功提示不会拦截画布方案菜单", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1120, height: 700 });
  const { sidebar } = await startScriptBrowser(page, baseURL);
  await importScript(page, sidebar, "初次.py", "print(1)");
  await importScript(page, sidebar, "第二次.py", "print(2)");
  const main = page.locator("[data-script-center]");
  const notice = main.getByRole("status").filter({ hasText: "原文件保持不变" });
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveCSS("pointer-events", "none");
  await button(sidebar, "概览").click();
  await button(main, "编辑画布").click();
  await button(main, "另存为方案").click();
  const box = dialog(page, "另存为方案");
  await box.getByLabel("方案名称").fill("每日");
  await button(box, "保存并应用").click();
  await button(main, "画布方案").click();
  await page.getByRole("menuitemradio", { name: "恢复默认布局" }).click();
  await expect(button(main, "画布方案")).toHaveText("默认布局");
});

test("右键导出时草稿和已保存版本可以分别下载，不改变版本和编辑状态", async ({
  page,
  baseURL,
}) => {
  const { sidebar, errors } = await startScriptBrowser(page, baseURL);
  const original = "print('已保存')",
    draft = "print('暂存')";
  const detail = await importScript(page, sidebar, "检查.py", original);
  const editor = detail.getByRole("textbox", { name: "脚本源码" });
  await replaceSource(editor, draft);
  for (const saved of [false, true]) {
    await button(sidebar, "检查").click({ button: "right" });
    await menu(page, "导出脚本").click();
    const box = dialog(page, "导出脚本");
    await expect(box.getByText(draft, { exact: true })).toBeVisible();
    if (saved) {
      await box.getByRole("combobox", { name: "导出内容" }).click();
      await page.getByRole("option", { name: "已保存 v1" }).click();
      await expect(box.getByText(original, { exact: true })).toBeVisible();
    }
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      button(box, saved ? "导出已保存版本" : "导出草稿").click(),
    ]);
    expect(download.suggestedFilename()).toBe(
      saved ? "检查.py" : "检查-草稿.py",
    );
    expect(await readFile(await download.path(), "utf8")).toBe(
      saved ? original : draft,
    );
    await expect(editor).toHaveText(draft);
    await expect(detail).toContainText("本机草稿");
  }
  expect(errors).toEqual([]);
});
