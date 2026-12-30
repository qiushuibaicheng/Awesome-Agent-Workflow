import { useEffect, useId, useMemo, useState, type CSSProperties } from "react";
import { Listbox } from "../../../shared/ui/controls.tsx";
import type { DailyTotal } from "../types.ts";
import { timeline } from "../runs/statistics.ts";

/** 使用本地日界线，停在工作台过夜也能显示正确的“今天”。 */
function useToday() {
  const [date, setDate] = useState(Date.now);
  useEffect(() => {
    const refresh = () => setDate(Date.now());
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    const timer = window.setTimeout(
      refresh,
      Math.max(100, midnight.getTime() - Date.now()),
    );
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [date]);
  return date;
}

type Series = ReturnType<typeof timeline>;
function Graph({ series }: { series: Series }) {
  const gradient = useId();
  const { days, step, sum } = series;
  const last = days.length - 1;
  const points = days.map((d, i) => ({
    x: (i / last) * 100,
    y: 100 - (d.count / (step * 3)) * 100,
    day: d,
  }));
  const line = points
    .map(({ x, y }, i) => {
      const before = points[i - 1];
      if (!before) return `M ${x} ${y}`;
      // 每段的控制点都在相邻两天的高度内，曲线不会让零次看起来像负数。
      const half = (x + before.x) / 2;
      return `C ${half} ${before.y} ${half} ${y} ${x} ${y}`;
    })
    .join(" ");
  const labels = Array.from({ length: 7 }, (_, i) =>
    Math.round((last * i) / 6),
  );
  return (
    <div
      className="sc-trend"
      role="img"
      aria-label={
        "每日运行次数，" +
        days.map((d) => d.label + " " + d.count + " 次").join("，")
      }
    >
      {[3, 2, 1, 0].map((tick) => (
        <div
          key={tick}
          aria-hidden="true"
          className="sc-guide"
          style={{ bottom: (tick / 3) * 100 + "%" }}
        >
          <span>{step * tick}</span>
        </div>
      ))}
      {sum.count > 0 ? (
        <div
          key={last}
          className="sc-plot"
          style={{ "--sc-last": last } as CSSProperties}
        >
          <svg
            className="sc-curve"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="currentColor" stopOpacity={0.24} />
                <stop
                  offset="100%"
                  stopColor="currentColor"
                  stopOpacity={0.015}
                />
              </linearGradient>
            </defs>
            <path
              d={line + " L 100 100 L 0 100 Z"}
              fill={`url(#${gradient})`}
            />
            <path
              d={line}
              vectorEffect="non-scaling-stroke"
              strokeLinecap="round"
              stroke="currentColor"
              strokeWidth={2.25}
              fill="none"
            />
          </svg>
          {/* 等间隔的命中区以采样点为中心。悬停无需逐帧测量或更新 React 状态。 */}
          {points.map(({ y, day: d }, i) => (
            <div
              key={d.key}
              className="sc-day"
              style={{ "--sc-index": i, "--sc-y": y + "%" } as CSSProperties}
              data-hint={`${d.label} · 运行 ${d.count} 次，成功 ${d.succeeded}，失败 ${d.completed - d.succeeded}，停止 ${d.count - d.completed}`}
            >
              <i
                data-latest={i === last || undefined}
                data-sparse={days.length === 30 || undefined}
              />
            </div>
          ))}
        </div>
      ) : (
        <div className="sc-empty-graph">
          <span>这段时间还没有运行脚本</span>
        </div>
      )}
      {labels.map((i) => (
        <span
          className="sc-date"
          key={i}
          aria-hidden="true"
          style={{ left: (i / last) * 100 + "%" }}
        >
          {days[i]?.label}
        </span>
      ))}
    </div>
  );
}
export function Trend({ daily }: { daily: readonly DailyTotal[] }) {
  const today = useToday();
  const [period, setPeriod] = useState("7");
  const series = useMemo(
    () => timeline(daily, period === "7" ? 7 : 30, today),
    [daily, period, today],
  );
  const { sum, rate, average } = series;
  const pairs = [
    { name: "运行次数", value: String(sum.count), hint: "包含手动停止的运行" },
    {
      name: "成功率",
      value: rate,
      hint: "成功次数占已结束运行的比例，不含手动停止",
    },
    {
      name: "失败次数",
      value: String(sum.completed - sum.succeeded),
      hint: "包含执行失败和超时",
    },
    { name: "平均耗时", value: average, hint: "不含手动停止的运行" },
  ];
  return (
    <>
      <div className="sc-card-head">
        <span>运行趋势</span>
        <Listbox
          label="趋势时段"
          appearance="quiet"
          value={period}
          onChange={setPeriod}
          options={[
            { value: "7", label: "近 7 天" },
            { value: "30", label: "近 30 天" },
          ]}
        />
      </div>
      <div className="sc-metrics">
        {pairs.map(({ name, value, hint }) => {
          const suffix = value.match(/%| ms$| s$/)?.[0] ?? "";
          return (
            <div
              key={name}
              className="min-w-0"
              data-hint={name + " " + value + " · " + hint}
            >
              <p className="truncate text-ui-sm text-ink-mute">{name}</p>
              <strong className="block truncate font-semibold tabular-nums">
                {suffix ? value.slice(0, -suffix.length) : value}
                {suffix && <small>{suffix}</small>}
              </strong>
            </div>
          );
        })}
      </div>
      <Graph series={series} />
    </>
  );
}
