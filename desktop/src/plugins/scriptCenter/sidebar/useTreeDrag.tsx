import {
  useEffect,
  useCallback,
  useLayoutEffect,
  useRef,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { DragPreview, type PreviewHandle } from "./DragPreview.tsx";
import {
  favoritesKey,
  planDrop,
  type DropResult,
  type LibraryIndex,
  type SidebarAction,
  type Source,
} from "./tree.ts";

interface DragInputs {
  readonly index: LibraryIndex;
  readonly scroller: RefObject<HTMLElement | null>;
  readonly expand: (folderId: string) => void;
  readonly submit: (action: SidebarAction) => void;
}

const threshold = 5;
const openDelay = 490;

export function useTreeDrag(input: DragInputs) {
  const current = useRef(input);
  const cancel = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  const layer = useRef<PreviewHandle>(null);
  useLayoutEffect(() => {
    current.current = input;
  });
  useEffect(() => () => cancel.current?.(), []);

  // Windows 原生窗口接管外部文件拖放。侧栏内移动走指针捕获，避免触发本机文件导入。
  const begin = useCallback(function begin(
    event: ReactPointerEvent<HTMLButtonElement>,
    source: Source,
    name: string,
  ) {
    if (!event.isPrimary || event.button !== 0 || event.pointerType === "touch")
      return;
    cancel.current?.();
    suppressClick.current = false;
    const row = event.currentTarget;
    const originX = event.clientX;
    const originY = event.clientY;
    const pointerId = event.pointerId;
    const sidebar = row.closest("[data-script-sidebar]");
    let x = originX;
    let y = originY;
    let hasMoved = false;
    let frame = 0;
    let timer = 0;
    let target: HTMLElement | null = null;
    let lastMessage = "";
    let lastIndex: LibraryIndex | undefined;
    let cached: DropResult | null = null;

    const locate = () => {
      const element = document.elementFromPoint(x, y);
      const hit = element?.closest<HTMLElement>("[data-script-drop]");
      // 仅滚动容器本身的空白处代表根目录，子树缩进和连线之间的空隙不接收投放。
      if (hit === current.current.scroller.current && element !== hit)
        return null;
      return hit && sidebar?.contains(hit) && !hit.closest("[inert]")
        ? hit
        : null;
    };
    const refresh = (isFinal = false) => {
      const next = locate();
      const destination = next?.dataset.scriptDrop || null;
      const index = current.current.index;
      // 不动的指针也会触发滚动和自动展开。目标未变时避免逐帧重复遍历兄弟节点。
      const hasChanged = next !== target || lastIndex !== index;
      if (isFinal || hasChanged) {
        cached = next && planDrop(index, source, destination);
        lastIndex = index;
      }
      const plan = cached;
      if (target !== next) {
        target?.removeAttribute("data-script-over");
        target = next;
        window.clearTimeout(timer);
        if (destination && target?.getAttribute("aria-expanded") === "false") {
          const isDescendant =
            source.kind === "folder" &&
            current.current.index.ancestors(destination).includes(source.id);
          if (
            !isDescendant &&
            (destination !== favoritesKey || source.kind === "script")
          ) {
            timer = window.setTimeout(
              () => current.current.expand(destination),
              openDelay,
            );
          }
        }
      }
      const isBlocked = !plan || "reason" in plan;
      const message = !plan
        ? "移到文件夹或「我的脚本」"
        : "reason" in plan
          ? plan.reason
          : plan.label;
      if (message !== lastMessage) {
        layer.current?.show({ name, message, isBlocked });
        lastMessage = message;
      }
      if (target && hasChanged)
        target.dataset.scriptOver = isBlocked ? "blocked" : "target";
      layer.current?.move(x, y);
      return plan;
    };
    function animate() {
      const scroller = current.current.scroller.current;
      if (!row.isConnected || !scroller) return stop();
      const box = scroller.getBoundingClientRect();
      // 靠近滚动区边缘时逐渐加速，静止悬停也会在目录展开后重新命中。
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) {
        const height = Math.min(32, box.height / 4);
        const offset =
          Math.min(0, y - box.top - height) +
          Math.max(0, y - box.bottom + height);
        if (offset)
          scroller.scrollTop +=
            Math.sign(offset) * Math.ceil(Math.abs(offset) / 3);
      }
      refresh();
      frame = window.requestAnimationFrame(animate);
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      if (hasMoved || Math.hypot(x - originX, y - originY) < threshold) return;
      hasMoved = true;
      suppressClick.current = true;
      row.setAttribute("data-script-dragging", "");
      refresh();
      frame = window.requestAnimationFrame(animate);
    }
    function stop() {
      cancel.current = null;
      window.clearTimeout(timer);
      window.cancelAnimationFrame(frame);
      target?.removeAttribute("data-script-over");
      row.removeAttribute("data-script-dragging");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", abandon);
      row.removeEventListener("lostpointercapture", abandon);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", stop);
      if (row.hasPointerCapture?.(pointerId))
        row.releasePointerCapture(pointerId);
      if (hasMoved) layer.current?.show(null);
    }
    function finish(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      const plan = hasMoved && row.isConnected && refresh(true);
      stop();
      if (plan && "action" in plan) current.current.submit(plan.action);
    }
    function abandon(e: PointerEvent) {
      if (e.pointerId === pointerId) stop();
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape" && hasMoved) {
        e.preventDefault();
        e.stopPropagation();
        stop();
      }
    }
    cancel.current = stop;
    row.setPointerCapture?.(pointerId);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", abandon);
    row.addEventListener("lostpointercapture", abandon);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", stop);
  }, []);

  const ignoreDropClick = useCallback(function ignoreDropClick(
    event: MouseEvent<HTMLButtonElement>,
  ) {
    if (!suppressClick.current || !event.detail) return false;
    suppressClick.current = false;
    return true;
  }, []);

  return {
    begin,
    ignoreDropClick,
    preview: <DragPreview ref={layer} />,
  };
}
