import { expect, it } from "vitest";
import { simulateUser } from "./journey.ts";

it("用户跨目录编辑、运行、切换画布与账号，重载前后都能向独立模型对账", async () => {
  const counts: Record<string, number> = {};
  for (let user = 0; user < 48; user++) {
    const seed = Math.imul(0x9e3779b1, user + 73) >>> 0;
    for (const [name, total] of Object.entries(await simulateUser(seed, 125)))
      counts[name] = (counts[name] ?? 0) + total;
  }
  expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(6000);
  for (const action of [
    "运行-success",
    "运行-error",
    "运行-stopped",
    "运行-timeout",
    "草稿拦截",
    "删除",
    "切换账号",
    "保存概览",
    "还原草稿",
    "刷新",
  ])
    expect(counts[action], action).toBeGreaterThan(5);
}, 30000);
