import type {} from "cordis";
import type { ReadonlySnapshot } from "../../shared/state/readonlySnapshot.ts";
import type { Page } from "./types.ts";

declare module "cordis" {
  interface Context {
    scriptCenter: ScriptCenterService;
  }
}

/** 其他插件只可导航和订阅状态，不能静默读取源码或发起执行。 */
export interface ScriptCenterService {
  readonly status: ReadonlySnapshot<{
    readonly page: Page;
    readonly running: boolean;
    readonly count: number;
  }>;
  open(): void;
}
