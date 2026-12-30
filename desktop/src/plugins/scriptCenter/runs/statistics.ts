import type { DailyTotal, ScriptRun } from "../types.ts";
import { elapsed } from "./format.ts";

const blank = () => ({ count: 0, completed: 0, succeeded: 0, durationMs: 0 });
function dateKey(date: Date) {
  return (
    (date.getFullYear() * 100 + date.getMonth() + 1) * 100 + date.getDate()
  );
}
function relativeDay(now: number, offset: number) {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + offset);
  return date;
}

/** 只按脚本和本地自然日累计，不在统计中再复制路径、参数或日志。详情轮换不会丢掉这 30 天的计数。 */
export function countRun(
  daily: readonly DailyTotal[],
  run: Pick<ScriptRun, "scriptId" | "startedAt" | "status" | "durationMs">,
  now = Date.now(),
): readonly DailyTotal[] {
  const day = dateKey(new Date(run.startedAt));
  const min = dateKey(relativeDay(now, -29));
  const max = dateKey(new Date(now));
  const kept = daily.filter((row) => row.day >= min && row.day <= max);
  if (day < min || day > max) return kept;
  const i = kept.findIndex(
    (row) => row.day === day && row.scriptId === run.scriptId,
  );
  const prior = kept[i] ?? blank();
  const completed = run.status !== "stopped";
  const total: DailyTotal = {
    day,
    scriptId: run.scriptId,
    count: prior.count + 1,
    completed: prior.completed + Number(completed),
    succeeded: prior.succeeded + Number(run.status === "success"),
    durationMs: prior.durationMs + (completed ? run.durationMs : 0),
  };
  if (i >= 0) kept[i] = total;
  else kept.push(total);
  return kept;
}

export function timeline(
  daily: readonly DailyTotal[],
  length: 7 | 30,
  now = Date.now(),
) {
  const days = Array.from({ length }, (_, index) => {
    const date = relativeDay(now, index - length + 1);
    const key = dateKey(date);
    return {
      ...blank(),
      key,
      label:
        index === length - 1
          ? "今天"
          : `${date.getMonth() + 1}/${date.getDate()}`,
    };
  });
  const byDay = new Map(days.map((day) => [day.key, day]));
  const sum = blank();
  for (const row of daily) {
    const day = byDay.get(row.day);
    if (!day) continue;
    for (const target of [day, sum]) {
      target.count += row.count;
      target.completed += row.completed;
      target.succeeded += row.succeeded;
      target.durationMs += row.durationMs;
    }
  }
  const rate = sum.completed
    ? String(Number(((sum.succeeded / sum.completed) * 100).toFixed(1))) + "%"
    : "—";
  const average = sum.completed
    ? elapsed(Math.round(sum.durationMs / sum.completed))
    : "—";
  const peak = Math.max(...days.map((day) => day.count));
  const unit = Math.max(1, 10 ** Math.floor(Math.log10(Math.max(1, peak / 3))));
  const step = Math.max(1, Math.ceil(peak / 3 / unit) * unit);
  return { days, sum, rate, average, step };
}
