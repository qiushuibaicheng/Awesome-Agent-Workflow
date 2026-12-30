/**
 * 用实际控制器串联脚本树、草稿、画布、运行和分账号保存。
 * 预期状态由操作意图维护，UUID 只作为不透明句柄，不参与选路。
 */
import { deepStrictEqual as equal, ok } from "node:assert";
import {
  addFolder,
  applyProposal,
  discardDraft,
  saveRevision,
} from "../../../src/plugins/scriptCenter/library/model.ts";
import { previewStorage } from "../../../src/plugins/scriptCenter/library/persistence.ts";
import type { ScriptCenter } from "../../../src/plugins/scriptCenter/library/state.ts";
import {
  addTile,
  currentTiles,
  scriptKey,
  storeLayout,
} from "../../../src/plugins/scriptCenter/overview/layout.ts";
import type { ScriptRun } from "../../../src/plugins/scriptCenter/types.ts";
import type { ScriptRunRequest } from "../../../src/plugins/host/types.ts";
import { memory, ready, success, testHost } from "./fixture.ts";
import { randomUser } from "./random.ts";

interface Item {
  id: string;
  folderId: string | null;
  name: string;
  version: number;
  source: string;
  draft?: string;
  backup?: string;
  favorite: boolean;
  pinned: boolean;
  profile: string;
}
type RecordSummary = Pick<
  ScriptRun,
  "name" | "scriptId" | "version" | "profile" | "status"
>;
interface Expected {
  scripts: Item[];
  folders: { id: string; name: string; parentId: string | null }[];
  history: RecordSummary[];
  totals: string[];
  plans: { name: string; ids: string[] }[];
  current: string | null;
}

function check(center: ScriptCenter, model: Expected) {
  const { library, runs, daily, view, ready, saveError, loadError } =
    center.state();
  ok(ready && !saveError && !loadError);
  equal(library.folders, model.folders);
  equal(
    library.scripts.map((s) => ({
      id: s.id,
      folderId: s.folderId,
      name: s.name,
      version: s.revision.number,
      source: s.revision.source,
      draft: s.draft,
      backup: s.draftBeforeAssistant,
      favorite: s.favorite,
      pinned: s.pinned,
      profile: s.profiles.find((p) => p.id === s.profileId)?.name,
    })),
    model.scripts.map((s) => ({ draft: undefined, backup: undefined, ...s })),
  );
  equal(
    runs.map(({ name, scriptId, version, status, profile }) => ({
      name,
      scriptId,
      version,
      status,
      profile,
    })),
    model.history,
  );
  equal(
    daily.reduce((n, r) => n + r.count, 0),
    model.totals.length,
  );
  equal(
    view.layouts.map((l) => ({
      name: l.name,
      ids: l.tiles
        .flatMap((t) => (t.key.startsWith("script:") ? [t.key.slice(7)] : []))
        .sort(),
    })),
    model.plans.map((p) => ({ name: p.name, ids: [...p.ids].sort() })),
  );
  equal(
    view.layouts.find((l) => l.id === view.layoutId)?.name ?? null,
    model.current,
  );
}

function idle(center: ScriptCenter) {
  if (!center.state().active) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const off = center.store.subscribe((s) => {
      if (!s.active) {
        off();
        resolve();
      }
    });
  });
}

export async function simulateUser(seed: number, steps: number) {
  const { pick, next } = randomUser(seed);
  const accounts = ["dev:甲", "dev:乙"];
  const models = accounts.map((): Expected => ({
    scripts: [],
    folders: [],
    history: [],
    totals: [],
    plans: [],
    current: null,
  }));
  const store = previewStorage(memory());
  let result: ScriptRun["status"] = "success";
  const requests: ScriptRunRequest[] = [];
  const host = testHost(store, {
    async run(request, signal, emit) {
      requests.push(request);
      emit?.({ stream: "stdout", text: "模拟进度\n" });
      await Promise.resolve();
      if (signal.aborted)
        return { ...success, ok: false, code: -1, failure: "cancelled" };
      if (result === "timeout")
        return { ...success, ok: false, code: -1, failure: "timeout" };
      if (result === "error")
        return { ...success, ok: false, code: 2, stderr: "模拟错误" };
      return success;
    },
  });
  let user = 0;
  const center = await ready(host, accounts[user]);
  const counts: Record<string, number> = {};
  const trace: string[] = [];
  const mark = (name: string) => {
    counts[name] = (counts[name] ?? 0) + 1;
    trace.push(name);
    if (trace.length > 12) trace.shift();
  };
  async function run(item: Item) {
    const previous = requests.length;
    const origin = next(2) ? "overview" : "detail";
    await center.requestRun(item.id, origin);
    equal(requests.length, previous);
    if (item.draft !== undefined) {
      mark("草稿拦截");
      equal(center.state().selectedId, item.id);
      equal(center.state().tab, "source");
      equal(center.state().overlay, null);
      return;
    }
    const overlay = center.state().overlay;
    ok(overlay?.kind === "run");
    equal(overlay.launch.request.source, item.source);
    equal(overlay.launch.profile.name, item.profile);
    if (!next(8)) {
      mark("取消确认");
      center.show(null);
      return;
    }
    result = pick([
      "success",
      "success",
      "success",
      "error",
      "timeout",
      "stopped",
    ] as const);
    mark("运行-" + result);
    center.confirmRun(overlay.launch);
    if (result === "stopped") center.stop();
    await idle(center);
    equal(requests.length, previous + 1);
    equal(requests.at(-1)?.source, item.source);
    models[user]!.totals.push(item.id);
    models[user]!.history.unshift({
      name: item.name,
      scriptId: item.id,
      version: item.version,
      profile: item.profile,
      status: result,
    });
    models[user]!.history.splice(100);
  }

  let step = 0;
  try {
    for (; step < steps; step++) {
      const model = models[user]!;
      const action = next(100);
      const item = model.scripts.length ? pick(model.scripts) : null;
      const folderId = pick([null, ...model.folders.map((f) => f.id)]);
      const name = "任务 " + step;
      const source = "print(" + step + ")";
      if (!item || action < 9) {
        mark("导入");
        center.importFiles([{ fileName: name + ".py", source }], folderId);
        const id = center.state().library.scripts.at(-1)!.id;
        ok(!models.some((m) => m.scripts.some((s) => s.id === id)));
        model.scripts.push({
          name,
          id,
          source,
          version: 1,
          folderId,
          favorite: false,
          pinned: model.scripts.filter((s) => s.pinned).length < 5,
          profile: "默认方案",
        });
      } else if (action < 16) {
        mark("建文件夹");
        center.change((lib) => addFolder(lib, folderId, name));
        model.folders.push({
          id: center.state().library.folders.at(-1)!.id,
          name,
          parentId: folderId,
        });
      } else if (action < 24) {
        mark("移动");
        center.navigate({
          type: "move",
          kind: "script",
          id: item.id,
          folderId,
        });
        item.folderId = folderId;
      } else if (action < 29) {
        mark("改名");
        center.changeScript(item.id, (s) => ({ ...s, name }));
        item.name = name;
      } else if (action < 38) {
        const isFavorite = next(2) === 0;
        mark(isFavorite ? "收藏" : "常用");
        if (isFavorite) {
          item.favorite = !item.favorite;
          center.navigate({
            type: "favorite",
            id: item.id,
            value: item.favorite,
          });
        } else {
          item.pinned = !item.pinned;
          center.navigate({ type: "pin", id: item.id, value: item.pinned });
        }
      } else if (action < 47) {
        mark("写草稿");
        item.draft = source;
        center.changeScript(item.id, (s) => ({ ...s, draft: source }), true);
      } else if (action < 53) {
        mark("采纳草稿");
        item.backup ??= item.draft;
        item.draft = source;
        center.changeScript(item.id, (s) => applyProposal(s, source));
      } else if (action < 57) {
        mark("还原草稿");
        item.draft = item.backup;
        item.backup = undefined;
        center.changeScript(item.id, discardDraft);
      } else if (action < 64) {
        mark("保存版本");
        item.version++;
        item.source = item.draft ?? source;
        item.draft = undefined;
        item.backup = undefined;
        center.changeScript(item.id, (s) =>
          saveRevision(s, item.source, "模拟编辑"),
        );
      } else if (action < 70) {
        mark("改参数");
        item.profile = "方案 " + step;
        center.changeScript(item.id, (s) => ({
          ...s,
          profiles: s.profiles.map((p) => ({
            ...p,
            name: item.profile,
            stdin: source,
          })),
        }));
      } else if (action < 81) {
        await run(item);
      } else if (action < 85) {
        mark("保存概览");
        const ids =
          model.plans.find((p) => p.name === model.current)?.ids ?? [];
        model.plans.push({ name, ids: [...new Set([...ids, item.id])] });
        model.current = name;
        center.changeView((v) =>
          storeLayout(v, addTile(currentTiles(v), scriptKey(item.id)), name),
        );
      } else if (action < 88) {
        mark("切换布局");
        model.current = pick([...model.plans.map((p) => p.name), null]);
        center.changeView((v) => ({
          ...v,
          layoutId: v.layouts.find((l) => l.name === model.current)?.id ?? null,
        }));
      } else if (action < 92) {
        mark("删除");
        center.remove("script", item.id);
        model.scripts = model.scripts.filter((s) => s !== item);
        model.totals = model.totals.filter((id) => id !== item.id);
        model.history = model.history.filter((r) => r.scriptId !== item.id);
        for (const plan of model.plans)
          plan.ids = plan.ids.filter((id) => id !== item.id);
      } else if (action < 96) {
        mark("刷新");
        await center.flush();
        await center.reload();
      } else if (action < 99) {
        mark("切换账号");
        user = 1 - user;
        center.setOwner(accounts[user]!);
        await center.load();
      } else {
        mark("清空记录");
        const all = next(2) === 1;
        center.clearHistory(all);
        if (all) model.totals = [];
        model.history = [];
      }
      check(center, models[user]!);
    }
    // 销毁内存态后，从同一存储分别重开两个账号，检查最后一笔防抖更新。
    await center.flush();
    for (const [index, account] of accounts.entries()) {
      const reopened = await ready(host, account);
      check(reopened, models[index]!);
      reopened.dispose();
    }
    return counts;
  } catch (cause) {
    throw new Error(
      `种子 ${seed}，步骤 ${step + 1}，最近操作 ${trace.join(" → ")}`,
      { cause },
    );
  } finally {
    center.dispose();
  }
}
