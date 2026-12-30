import { emptyLibrary, emptyView } from "./model.ts";
import type { CenterState } from "./state.ts";

// 插件从工作台启动时就可以订阅状态，首次打开才装配实际读写和执行逻辑。
export function initialState(): CenterState {
  return {
    library: emptyLibrary(),
    view: emptyView(),
    runs: [],
    daily: [],
    ready: false,
    conflict: false,
    pendingOther: false,
    stoppingPrevious: false,
    saving: false,
    page: "overview",
    selectedId: null,
    tab: "params",
    error: null,
    loadError: null,
    saveError: null,
    overlay: null,
    editing: null,
    interpreters: [],
    discoveryError: null,
    isDiscovering: false,
    active: null,
    latest: null,
  };
}
