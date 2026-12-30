import {
  createElement,
  useEffect,
  type ComponentType,
  type ReactNode,
} from "react";
import { createStore, useStore } from "zustand";

// 仅在首次挂载时请求本地模块。模块一到即可显示，避免在工作台切页时额外等待 Suspense 的回退界面。
// 多次挂载共用一次请求。卸载后没有订阅者，迟到的结果不会再更新旧组件。
export function deferredView<P extends object>(
  load: () => Promise<ComponentType<P>>,
  fallback: ReactNode = null,
) {
  type Result = { View: ComponentType<P> } | { error: unknown };
  const result = createStore<Result | null>(() => null);
  let started = false;
  function start() {
    if (started) return;
    started = true;
    void load().then(
      (View) => result.setState({ View }, true),
      (error: unknown) => result.setState({ error }, true),
    );
  }
  return function DeferredView(props: P) {
    const ready = useStore(result);
    useEffect(start, []);
    if (!ready) return fallback;
    if ("error" in ready) throw ready.error;
    return createElement(ready.View, props);
  };
}
