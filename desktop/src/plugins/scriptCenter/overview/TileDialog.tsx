import { useState } from "react";
import { fieldSurfaceClass } from "../../../shared/ui/inputStyles.ts";
import type { Tile } from "../types.ts";
import { Dialog } from "../ui/common.tsx";
import {
  columns,
  endOf,
  maxHeight,
  minimumWidth,
  minimumHeight,
  place,
  visibleHeight,
  sameLayout,
} from "./layout.ts";

const percent = (n: number) => Number(((n / columns) * 100).toFixed(1)) + "%";
const pixels = (n: number) => n + " px";

/** 拖动和微调共用同一套碰撞规则，整次微调只产生一条撤销记录。 */
export function TileDialog({
  tile,
  tiles,
  basis,
  name,
  close,
  apply,
}: {
  tile: Tile;
  tiles: readonly Tile[];
  basis?: readonly Tile[];
  name: string;
  close: () => void;
  apply: (items: readonly Tile[]) => void;
}) {
  const [position, setPosition] = useState(tile);
  const preview = place(tiles, position, basis);
  const bottom = Math.max(...tiles.map(endOf));
  const height = Math.max(bottom, ...preview.map(endOf));
  const fields = [
    {
      key: "width",
      label: "宽度",
      min: minimumWidth,
      max: columns,
      format: percent,
    },
    {
      key: "height",
      label: "高度",
      min: minimumHeight,
      max: maxHeight,
      format: pixels,
    },
    {
      key: "x",
      label: "距左侧",
      min: 0,
      max: columns - position.width,
      format: percent,
    },
    { key: "y", label: "距顶部", min: 0, max: bottom, format: pixels },
  ] as const;
  return (
    <Dialog
      title="调整卡片"
      confirm="应用调整"
      close={close}
      canSubmit={!sameLayout(tiles, preview)}
      submit={() => apply(preview)}
    >
      <p className="truncate font-medium text-ink" data-hint={name}>
        {name}
      </p>
      <div className="sc-size-preview" aria-hidden="true">
        {preview.map((item) => (
          <i
            key={item.key}
            data-target={item.key === tile.key || undefined}
            style={{
              left: percent(item.x),
              width: percent(item.width),
              top: (item.y / height) * 100 + "%",
              height: (visibleHeight(item) / height) * 100 + "%",
            }}
          />
        ))}
      </div>
      <div className="grid gap-3">
        {fields.map(({ key, label, min, max, format }) => {
          if (key === "height" && tile.folded) return null;
          const value = position[key];
          return (
            <label key={key} className="flex min-w-0 items-center gap-2">
              <span className="w-14 shrink-0 text-ui-sm">{label}</span>
              <input
                type="range"
                aria-label={label}
                min={min}
                max={max}
                step={1}
                value={value}
                className={`${fieldSurfaceClass} sc-adjust-range min-w-0 flex-1`}
                disabled={max <= min}
                aria-valuetext={format(value)}
                onChange={(ev) => {
                  const next = {
                    ...position,
                    [key]: Number(ev.currentTarget.value),
                  };
                  setPosition({
                    ...next,
                    x: Math.min(next.x, columns - next.width),
                  });
                }}
              />
              <span className="w-16 shrink-0 text-right text-ui-sm tabular-nums">
                {format(value)}
              </span>
            </label>
          );
        })}
      </div>
      <p className="text-ui-sm text-ink-mute">
        高亮区域为当前卡片，其他卡片会自动让出位置。
      </p>
    </Dialog>
  );
}
