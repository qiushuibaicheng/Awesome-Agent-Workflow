import { expect, it, vi } from "vitest";
import {
  addScript,
  emptyLibrary,
  saveRevision,
} from "../../../src/plugins/scriptCenter/library/model.ts";
import {
  previewStorage,
  readCenter,
  serializeBackup,
} from "../../../src/plugins/scriptCenter/library/persistence.ts";
import {
  parseBackup,
  restoreCopies,
} from "../../../src/plugins/scriptCenter/library/recovery.ts";
import { parseView } from "../../../src/plugins/scriptCenter/library/storage.ts";
import { baseTiles } from "../../../src/plugins/scriptCenter/overview/layout.ts";
import {
  execute,
  prepareLaunch,
} from "../../../src/plugins/scriptCenter/runs/execution.ts";
import { memory, py, ready, source, testHost, user } from "./fixture.ts";

function oldScript() {
  const library = addScript(emptyLibrary(), {
    ...source,
    language: "python",
    name: "报表",
    folderId: null,
    cwd: "C:/工作区",
  });
  const script = library.scripts[0]!;
  return {
    ...script,
    profiles: script.profiles.map((profile) => ({
      ...profile,
      stdin: "输入内容",
      fields: [
        {
          kind: "file" as const,
          option: "--input",
          label: "原始文件",
          value: "C:/原始.csv",
          enabled: true,
        },
      ],
      outputs: ["旧文件.csv", "//server/share/no-longer-available"],
    })),
  };
}

it.each([false, true])(
  "旧库保留历史和文件参数，运行后不探测文件，兼容旧版回退（含历史版本 %s）",
  async (withRevision) => {
    const first = oldScript();
    const script = withRevision
      ? saveRevision(first, "print(2)", "新版")
      : first;
    const storage = previewStorage(memory());
    const host = testHost(storage);
    const run = await execute(
      prepareLaunch(script, [py], "detail"),
      host.scripts!,
      new AbortController().signal,
      () => {},
    );
    const key = "script/" + script.id;
    await storage.save(user, 0, {
      index: JSON.stringify({ schema: 1, folders: [], ids: [script.id] }),
      [key]: JSON.stringify(script),
      history: JSON.stringify({
        schema: 1,
        runs: [{ ...run, artifacts: ["C:/工作区/旧文件.csv"] }],
      }),
    });
    const stat = vi.fn();
    const files = { ...host.files, stat };
    const center = await ready({ ...host, files });
    expect(center.state().library.scripts[0]?.profiles[0]).not.toHaveProperty(
      "outputs",
    );
    expect(center.state().runs).toEqual([run]);
    expect(center.state().daily[0]?.count).toBe(1);
    expect((await storage.load(user)).revision).toBe(1);

    await center.requestRun(script.id, "detail");
    const dialog = center.state().overlay;
    if (dialog?.kind !== "run") throw Error("缺少运行确认");
    expect(dialog.launch.request).toMatchObject({
      cwd: "C:/工作区",
      stdin: "输入内容",
      args: ["--input", "C:/原始.csv"],
    });
    center.confirmRun(dialog.launch);
    await vi.waitFor(() => expect(center.state().active).toBeNull());
    expect(stat).not.toHaveBeenCalled();
    expect(center.state().runs).toHaveLength(2);
    expect(center.state().runs[0]).not.toHaveProperty("artifacts");
    center.changeScript(script.id, (item) => ({ ...item, favorite: true }));
    await center.flush();
    const { entries } = await storage.load(user);
    const legacyScript = { profiles: [{ outputs: [] }] };
    const legacyRuns = [{ artifacts: [] }, { artifacts: [] }];
    expect(JSON.parse(entries[key]!)).toMatchObject(legacyScript);
    expect(JSON.parse(entries.history!)).toMatchObject({ runs: legacyRuns });
    const backup = serializeBackup(center.state());
    expect(JSON.parse(backup)).toMatchObject({
      library: { scripts: [legacyScript] },
      runs: legacyRuns,
    });
    expect(backup).not.toContain("旧文件.csv");
    expect(parseBackup(backup)).toEqual(center.state().library);
    const { data } = await readCenter(storage, user);
    expect(data.library).toEqual(center.state().library);
    expect(data.runs).toEqual(center.state().runs);
    center.dispose();
  },
);

it("旧 JSON 备份恢复脚本时保留输入和工作目录，不携带旧路径", () => {
  const script = oldScript();
  const backup = parseBackup(
    JSON.stringify({
      schema: 1,
      library: { ...emptyLibrary(), scripts: [script] },
    }),
  );
  const restored = restoreCopies(
    emptyLibrary(),
    backup,
    new Set([script.id]),
    "找回",
  );
  expect(restored.scripts[0]?.profiles[0]).toMatchObject({
    cwd: "C:/工作区",
    stdin: "输入内容",
    fields: script.profiles[0]!.fields,
  });
  expect(JSON.stringify(restored)).not.toContain("旧文件.csv");
});

it("旧画布只清理含文件卡的方案，空方案恢复默认，保留当前选择", () => {
  const retired = { ...baseTiles()[0]!, key: "artifacts", width: 48 };
  const recent = baseTiles()[2]!;
  const manual = {
    id: "manual",
    name: "自定义",
    tiles: [{ ...recent, y: 123 }],
  };
  const view = {
    schema: 1,
    expanded: ["folder"],
    layoutId: "only",
    layouts: [
      { id: "only", name: "单卡", tiles: [retired] },
      { id: "mixed", name: "混排", tiles: [retired, recent] },
      manual,
    ],
  };
  expect(parseView(JSON.stringify(view))).toEqual({
    ...view,
    layouts: [
      { id: "only", name: "单卡", tiles: baseTiles() },
      { id: "mixed", name: "混排", tiles: [{ ...recent, y: 0 }] },
      manual,
    ],
  });
  expect(() =>
    parseView(JSON.stringify(view).replace("artifacts", "unknown")),
  ).toThrow(/概览方案/);
});
