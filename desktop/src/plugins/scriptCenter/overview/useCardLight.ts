import { useEffect, type RefObject } from "react";

/** 只移动悬停卡片里的小块渐变，不把指针位置放进 React 状态。 */
export function useCardLight(
  panel: RefObject<HTMLElement | null>,
  editing: boolean,
) {
  useEffect(() => {
    const host = panel.current;
    if (editing || !host || typeof window.matchMedia !== "function") return;
    const fine = window.matchMedia(
      "(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)",
    );
    let frame = 0;
    let x = 0,
      y = 0;
    let card: HTMLElement | null = null;
    const paint = () => {
      frame = 0;
      if (!card?.isConnected) return;
      const layer = card.querySelector<HTMLElement>(":scope > .sc-light");
      if (!layer) return;
      const box = card.getBoundingClientRect();
      layer.style.transform = `translate3d(${Math.round(x - box.left)}px,${Math.round(y - box.top)}px,0)`;
    };
    const move = (event: PointerEvent) => {
      if (!fine.matches || event.buttons || !(event.target instanceof Element))
        return;
      card = event.target.closest<HTMLElement>(".sc-card");
      if (!card) return;
      x = event.clientX;
      y = event.clientY;
      if (!frame) frame = requestAnimationFrame(paint);
    };
    host.addEventListener("pointermove", move);
    return () => {
      host.removeEventListener("pointermove", move);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [panel, editing]);
}
