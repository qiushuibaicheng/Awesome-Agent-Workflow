import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

interface Preview {
  readonly name: string;
  readonly message: string;
  readonly isBlocked: boolean;
}

export interface PreviewHandle {
  show: (content: Preview | null) => void;
  move: (x: number, y: number) => void;
}

// 只有浮层订阅提示和位置。切换目标不重绘文件树，指针停住也不反复测量。
export function DragPreview({ ref }: { ref: RefObject<PreviewHandle | null> }) {
  const overlay = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const point = useRef({ x: 0, y: 0 });
  function position() {
    const element = overlay.current;
    if (!element) return;
    const { x, y } = point.current;
    const rect = element.getBoundingClientRect();
    const left = Math.max(
      6,
      Math.min(x + 13, window.innerWidth - rect.width - 6),
    );
    const top =
      y + rect.height + 18 > window.innerHeight ? y - rect.height - 8 : y + 13;
    element.style.transform = `translate3d(${left}px, ${Math.max(6, top)}px, 0)`;
  }
  useImperativeHandle(
    ref,
    () => ({
      show: setPreview,
      move(x, y) {
        if (point.current.x === x && point.current.y === y) return;
        point.current = { x, y };
        position();
      },
    }),
    [],
  );
  useLayoutEffect(position, [preview]);
  return (
    preview &&
    createPortal(
      <div
        ref={overlay}
        data-script-preview=""
        role="status"
        className="pointer-events-none fixed top-0 left-0 z-[100] flex max-w-[min(22rem,calc(100vw-12px))] flex-col rounded-popover border border-line bg-surface px-3 py-2 text-ui-sm shadow-floating"
      >
        <span className="truncate text-ink">{preview.name}</span>
        <span
          className={`truncate ${preview.isBlocked ? "text-danger-ink" : "text-ink-mute"}`}
        >
          {preview.message}
        </span>
      </div>,
      document.body,
    )
  );
}
