import { expect, test } from "@playwright/test";

test("项目 PR 审查只生成本地草稿，编辑稿在明确采纳后发布", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/tests/visual/githubReviewFixture.html");
  await expect(
    page.getByRole("heading", { name: "修复 PR 切换时的审查状态" }),
  ).toBeVisible();
  const local = page.getByRole("region", { name: "本地建议" });
  const published = page.getByRole("region", { name: "已发布" });
  await expect(published.getByText("这条批注来自 GitHub。")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "待合并" }).getByText("没有 Pull Request"),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "已创建" }).getByText("我创建的草稿"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /团队负责审查/ }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /他人负责审查/ })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: /已关闭的 PR/ })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "一键审查" }).click();
  await expect(
    page.getByText("已审查 2 个 PR，新增 2 条本地建议。"),
  ).toBeVisible();
  await expect(local.getByText("核对 PR 版本")).toBeVisible();
  expect(
    await page.evaluate(() =>
      sessionStorage.getItem("example-review-fixture-post-attempts"),
    ),
  ).toBeNull();
  await local.getByRole("button", { name: "review.ts:41" }).click();
  await expect(
    page.locator("[data-diff-annotation-location=true]"),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "查看第 41 行批注" }).click();
  await expect(local.locator("article")).toBeFocused();
  await local.getByRole("button", { name: "编辑" }).click();
  await local.getByRole("textbox", { name: /标题/ }).fill("重新核对 PR 版本");
  await local
    .getByRole("textbox", { name: "批注内容" })
    .fill("只应用于当前提交。");
  await local.getByRole("button", { name: "保存草稿" }).click();
  await expect(published.getByText("只应用于当前提交。")).toHaveCount(0);
  await page.reload();
  await expect(local.getByText("重新核对 PR 版本")).toBeVisible();
  await local.getByRole("button", { name: "跳过" }).click();
  await local.getByText("已跳过 1 条").click();
  await local.getByRole("button", { name: "恢复建议" }).click();
  await local.getByRole("button", { name: "采纳并发布" }).click();
  await expect(local.getByRole("alert")).toContainText(
    "模拟 GitHub 未确认发布",
  );
  await expect(local.getByText("只应用于当前提交。")).toBeVisible();
  await local.getByRole("button", { name: "采纳并发布" }).click();
  await expect(published.getByText("只应用于当前提交。")).toBeVisible();
  await expect(local.getByText("只应用于当前提交。")).toHaveCount(0);
  await expect(published.getByText(/aaw-review:/)).toHaveCount(0);
  await page.setViewportSize({ width: 960, height: 640 });
  await page.getByRole("button", { name: "切换主题" }).click();
  await expect(page.locator("html")).not.toHaveClass(/theme-warm/);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(960);
  await expect(
    page.getByRole("complementary", { name: "批注", exact: true }),
  ).toBeVisible();
});

test("分组拖动与折叠互不干扰，按账号保存顺序", async ({ page }) => {
  const open = (id: string) =>
    page.goto("/tests/visual/githubReviewFixture.html?inbox&account=" + id);
  await open("A");
  const sidebar = page.getByRole("navigation", { name: "PR 分组" });
  const headers = sidebar.locator("[data-review-header]");
  const header = (name: string) =>
    sidebar.getByRole("button", { name, exact: true });
  await expect(headers).toHaveText(["待合并", "待检视", "已创建"]);
  await expect(sidebar.getByText("A 的合并任务")).toHaveCount(2);
  await expect(sidebar.getByRole("textbox")).toHaveCount(0);
  await header("待检视").click();
  await expect(sidebar.getByText("分配给我的检视任务")).toHaveCount(0);
  await header("已创建").dragTo(header("待合并"));
  await expect(headers).toHaveText(["已创建", "待合并", "待检视"]);
  await expect(header("已创建")).toHaveAttribute("aria-expanded", "true");
  await expect(header("待检视")).toHaveAttribute("aria-expanded", "false");
  await header("待检视").click();
  await expect(sidebar.getByText("分配给我的检视任务")).toBeVisible();
  await page.reload();
  await expect(headers).toHaveText(["已创建", "待合并", "待检视"]);
  await header("已创建").dragTo(header("待检视"));
  await expect(headers).toHaveText(["待合并", "待检视", "已创建"]);
  await header("待合并").press("ArrowDown");
  await expect(headers).toHaveText(["待检视", "待合并", "已创建"]);
  await open("B");
  await expect(headers).toHaveText(["待合并", "待检视", "已创建"]);
  await expect(sidebar.getByText("B 的合并任务")).toHaveCount(2);
  await open("A");
  await expect(headers).toHaveText(["待检视", "待合并", "已创建"]);
  await sidebar
    .getByRole("region", { name: "待合并" })
    .getByText("A 的合并任务")
    .click();
  await expect(
    page.getByRole("heading", { name: "他人负责审查" }),
  ).toBeVisible();
});
