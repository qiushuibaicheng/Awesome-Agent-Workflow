import { expect, type Page } from "@playwright/test";

export async function enterScriptCenter(page: Page) {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const activity = button("脚本中心");
  const login = button("手动输入身份登录");
  const first = page.locator("input:visible").first();
  await expect(activity.or(first).or(login).first()).toBeVisible({
    timeout: 60000,
  });
  if (await login.isVisible()) await login.click();
  if (!(await activity.isVisible())) {
    await first.fill("离线测试");
    await page.locator("input:visible").nth(1).fill("100001");
    await button("登录").click();
  }
  const tree = page.locator("[data-script-sidebar]");
  // 重载后工作台会先恢复选中状态，再加载脚本树。此时重复点左轨反而会收起侧栏。
  await expect(activity).toBeVisible();
  if ((await activity.getAttribute("aria-expanded")) !== "true")
    await activity.click();
  await expect(activity).toHaveAttribute("aria-expanded", "true");
  await expect(tree).toBeVisible();
  await expect(page.locator("[data-script-center]")).toBeVisible();
  return tree;
}

export async function startScriptBrowser(
  page: Page,
  baseURL: string | undefined,
) {
  if (!baseURL) throw new Error("缺少工作台测试地址");
  const origin = new URL(baseURL).origin;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/");
  const sidebar = await enterScriptCenter(page);
  return { sidebar, errors };
}
