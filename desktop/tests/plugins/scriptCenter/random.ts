/**
 * 失败时按种子与首个失败步骤重放。随机选择只依赖整数序列，不依赖 UUID 或机器时间。
 */
export function randomUser(seed: number) {
  let word = seed >>> 0;
  const next = (range: number) => {
    word ^= word << 13;
    word ^= word >>> 17;
    word ^= word << 5;
    return Math.floor(((word >>> 0) / 0x100000000) * range);
  };
  function pick<T>(items: readonly T[]): T {
    if (!items.length) throw new Error("模拟列表为空");
    return items[next(items.length)]!;
  }
  return { next, pick };
}
