import { describe, expect, it, vi } from "vitest";
import {
  addScript,
  emptyLibrary,
  newProfile,
  saveRevision,
} from "../../../src/plugins/scriptCenter/library/model.ts";
import {
  argumentsOf,
  appendOutput,
  execute,
  forHistory,
  liveOutputLimit,
  prepareLaunch,
  prepareProfile,
} from "../../../src/plugins/scriptCenter/runs/execution.ts";
import {
  countRun,
  timeline,
} from "../../../src/plugins/scriptCenter/runs/statistics.ts";
import {
  baseTiles,
  place,
} from "../../../src/plugins/scriptCenter/overview/layout.ts";
import type {
  LibraryScript,
  ArgumentField,
  DailyTotal,
  RunProfile,
} from "../../../src/plugins/scriptCenter/types.ts";
import type {
  ScriptHost,
  ScriptRunResult,
  ScriptInterpreter,
} from "../../../src/plugins/host/types.ts";
import {
  deferred,
  py,
  ready,
  source,
  success,
  testHost,
  user,
} from "./fixture.ts";
import type { ScriptCenter } from "../../../src/plugins/scriptCenter/library/state.ts";
const field: ArgumentField = {
  label: "输入",
  kind: "text",
  option: "",
  value: "",
  enabled: true,
};
function example(profile: Partial<RunProfile> = {}): LibraryScript {
  const script = addScript(emptyLibrary(), {
    ...source,
    language: "python",
    name: "管理",
    folderId: null,
  }).scripts[0]!;
  const selected = { ...newProfile(), name: "每日", ...profile };
  return {
    ...script,
    profiles: [...script.profiles, selected],
    profileId: selected.id,
  };
}
const detail = (center: ScriptCenter) => {
  const overlay = center.state().overlay;
  if (overlay?.kind !== "run") throw Error("缺少本次运行确认");
  return overlay.launch;
};
function whenIdle(c: ScriptCenter) {
  if (!c.state().active) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const off = c.store.subscribe((s) => {
      if (!s.active) {
        off();
        resolve();
      }
    });
  });
}

describe("运行前的独立快照", () => {
  it("选中的方案、工作目录和自定义解释器生成独立 argv，保留引号和空字符串", () => {
    const fields: ArgumentField[] = [
      {
        ...field,
        option: " --input  ",
        kind: "file",
        value: "D:\\测试 目录\\demo file.txt",
      },
      { ...field, enabled: false, option: "--private", value: "未启用" },
      { ...field, kind: "flag", option: "--dry-run" },
      { ...field, value: 'say "hello" & 2' },
      { ...field, value: "" },
    ];
    const script = {
      ...example({
        cwd: " C:\\仓库\\个人 ",
        outputs: ["out.txt", "out.txt", "D:\\日志.txt"],
        fields,
        stdin: "第一行\n第二行",
        timeoutSeconds: 37,
      }),
      interpreter: "C:\\Tools\\Python.exe",
    };
    const launch = prepareLaunch(script, [py], "overview");
    expect(launch.request).toEqual({
      language: "python",
      interpreter: script.interpreter,
      fileName: source.fileName,
      source: source.source,
      cwd: "C:\\仓库\\个人",
      args: [
        "--input",
        "D:\\测试 目录\\demo file.txt",
        "--dry-run",
        'say "hello" & 2',
        "",
      ],
      stdin: "第一行\n第二行",
      timeoutMs: 37000,
    });
    expect(launch.outputs).toEqual(["C:/仓库/个人/out.txt", "D:/日志.txt"]);
    expect(launch.profile.name).toBe("每日");
    expect(launch.origin).toBe("overview");
  });
  it.each([
    "",
    "python",
    "./python",
    "\\root",
    "\\\\host\\x",
    "//aaw-remote/x/abc",
    "C:/py\0.exe",
  ])("拒绝缺失和非本机解释器 %j", (path) => {
    expect(() =>
      prepareLaunch({ ...example(), interpreter: path }, [], "detail"),
    ).toThrow(/解释器/);
  });
  it("编辑方案和运行前执行相同校验", () => {
    const p = newProfile();
    for (const timeoutSeconds of [0, 1.1, 1801, NaN, Infinity])
      expect(() => prepareProfile({ ...p, timeoutSeconds }, "shell")).toThrow(
        /1800/,
      );
    expect(() => argumentsOf([{ ...field, kind: "flag" }])).toThrow(/开关/);
    expect(() => argumentsOf([{ ...field, value: "\0" }])).toThrow(/无效/);
    expect(() => argumentsOf(Array.from({ length: 257 }, () => field))).toThrow(
      /256/,
    );
    expect(() =>
      argumentsOf([{ ...field, value: "文".repeat(44000) }]),
    ).toThrow(/128/);
    expect(() =>
      prepareLaunch({ ...example(), draft: " " }, [py], "detail"),
    ).toThrow(/草稿/);
    expect(() =>
      prepareProfile({ ...p, outputs: ["输出.log"] }, "node"),
    ).toThrow(/工作目录/);
    expect(() =>
      prepareProfile({ ...p, outputs: ["//share/logs"] }, "node"),
    ).toThrow(/绝对路径/);
    expect(() =>
      prepareProfile(
        { ...p, outputs: Array.from({ length: 21 }, () => "/a") },
        "node",
      ),
    ).toThrow(/20/);
    expect(() =>
      prepareProfile({ ...p, stdin: "字".repeat(90000) }, "node"),
    ).toThrow(/标准输入/);
    for (const value of ["%TEMP%", "a&b", "test!", "x\nx", '"quoted"'])
      expect(() =>
        prepareProfile({ ...p, fields: [{ ...field, value }] }, "batch"),
      ).toThrow(/特殊字符/);
  });
  it("产物只记录约定路径且成功后实际存在的文件，错误时跳过检查", async () => {
    const launch = prepareLaunch(
      example({ cwd: "/tmp", outputs: ["report.md", "folder", "missing"] }),
      [py],
      "detail",
    );
    const stat = vi.fn((path: string) =>
      path.endsWith("missing")
        ? Promise.reject(new Error("不存在"))
        : Promise.resolve({
            name: path,
            path,
            directory: path.endsWith("folder"),
            symlink: false,
          }),
    );
    const run = (result: ScriptRunResult) =>
      execute(
        launch,
        {
          discover: () => Promise.resolve([]),
          run: () => Promise.resolve(result),
        },
        { stat },
        new AbortController().signal,
        () => {},
      );
    expect((await run(success)).artifacts).toEqual(["/tmp/report.md"]);
    expect(await run({ ...success, ok: false, code: 8 })).toMatchObject({
      artifacts: [],
      status: "error",
      exitCode: 8,
    });
    expect(
      (await run({ ...success, ok: false, code: -1, failure: "timeout" }))
        .status,
    ).toBe("timeout");
    expect(stat).toHaveBeenCalledTimes(3);
  });
  it("超长日志截取首尾不切断表情，不保存参数或标准输入", async () => {
    const launch = prepareLaunch(
      example({ stdin: "私密输入", fields: [{ ...field, value: "参数内容" }] }),
      [py],
      "detail",
    );
    const log =
      "开头" +
      "a".repeat(6141) +
      "😀" +
      "b".repeat(9000) +
      "😀" +
      "c".repeat(6141) +
      "结尾";
    const run = await execute(
      launch,
      {
        discover: () => Promise.resolve([]),
        run: () => Promise.resolve({ ...success, stdout: log, stderr: log }),
      },
      testHost().files,
      new AbortController().signal,
      () => {},
    );
    expect(appendOutput("x".repeat(liveOutputLimit - 1), "ABC")).toHaveLength(
      liveOutputLimit,
    );
    const saved = forHistory(run);
    expect(saved.truncated).toBe(true);
    expect(saved.stdout).toMatch(/^开头[\s\S]+省略[\s\S]+结尾$/);
    expect(
      new TextDecoder().decode(new TextEncoder().encode(saved.stdout)),
    ).toEqual(saved.stdout);
    expect(JSON.stringify(saved)).not.toMatch(/私密输入|参数内容/);
  });
});
describe("用户点击运行到最终回执", () => {
  it("首次运行需确认，未授权不执行，修改会使原确认过期，授权不会跨身份延续", async () => {
    const run = vi.fn<ScriptHost["run"]>(() => Promise.resolve(success));
    const c = await ready(testHost(undefined, { run }));
    c.importFiles([source], null);
    const id = c.state().selectedId!;
    await c.requestRun(id, "detail");
    expect(run).not.toHaveBeenCalled();
    const stale = detail(c);
    c.changeScript(id, (s) => saveRevision(s, "print(2)", "变更"));
    expect(() => c.confirmRun(stale, true)).toThrow(/修改/);
    c.show(null);
    await c.requestRun(id, "detail");
    c.confirmRun(detail(c), true);
    await whenIdle(c);
    expect(c.state().tab).toBe("params");
    expect(run.mock.calls[0]?.[0].source).toBe("print(2)");
    c.navigate({ type: "nav", page: "overview" });
    await c.requestRun(id, "overview");
    await whenIdle(c);
    expect(run).toHaveBeenCalledTimes(2);
    expect(c.state().latest?.origin).toBe("overview");
    c.changeScript(id, (s) => ({ ...s, interpreter: "C:/python.exe" }));
    await c.requestRun(id, "overview");
    expect(detail(c).request.interpreter).toBe("C:/python.exe");
    c.confirmRun(detail(c), true);
    await whenIdle(c);
    c.setOwner(null);
    c.setOwner(user);
    await c.load();
    await c.requestRun(id, "overview");
    expect(detail(c).origin).toBe("overview");
    expect(run).toHaveBeenCalledTimes(3);
    c.dispose();
  });
  it("正在发现解释器时导航到别处，迟到的信息不能导致运行弹窗或自动执行", async () => {
    const detect = deferred<readonly ScriptInterpreter[]>(),
      discover = vi.fn(() => detect.promise);
    const c = await ready(testHost(undefined, { discover }));
    c.importFiles([source], null);
    const id = c.state().selectedId!;
    const first = c.requestRun(id, "detail"),
      second = c.requestRun(id, "detail");
    c.navigate({ type: "nav", page: "history" });
    detect.resolve([py]);
    await Promise.all([first, second]);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(c.state()).toMatchObject({
      page: "history",
      overlay: null,
      active: null,
      runs: [],
    });
    c.dispose();
  });
  it("缺解释器转到详情处理，草稿阻止概览快跑，网页没有本机能力", async () => {
    const c = await ready(
      testHost(undefined, { discover: () => Promise.resolve([]) }),
    );
    c.importFiles([source], null);
    const id = c.state().selectedId!;
    c.navigate({ type: "nav", page: "overview" });
    await c.requestRun(id, "overview");
    expect(c.state()).toMatchObject({
      selectedId: id,
      overlay: { kind: "interpreter", id },
      active: null,
    });
    c.show(null);
    c.changeScript(id, (s) => ({ ...s, draft: "x" }));
    c.navigate({ type: "nav", page: "overview" });
    await c.requestRun(id, "overview");
    expect(c.state()).toMatchObject({
      selectedId: id,
      tab: "source",
      active: null,
    });
    expect(c.state().error).toMatch(/草稿/);
    const web = await ready({
      ...testHost(),
      isNative: () => false,
      scripts: undefined,
    });
    web.importFiles([source], null);
    await web.requestRun(web.state().selectedId!, "detail");
    expect(web.state().error).toMatch(/网页预览/);
    web.dispose();
    c.dispose();
  });
  it("连续停止只取消一次，回收前不允许删除、二次启动或重载", async () => {
    const done = deferred<ScriptRunResult>(),
      aborted = vi.fn();
    const run: ScriptHost["run"] = (_request, signal, onOutput) => {
      signal.addEventListener("abort", aborted);
      onOutput?.({ stream: "stdout", text: "第一步\n" });
      onOutput?.({ stream: "stderr", text: "提示" });
      return done.promise;
    };
    const c = await ready(testHost(undefined, { run }));
    c.importFiles([source], null);
    const id = c.state().selectedId!;
    await c.requestRun(id, "detail");
    const launch = detail(c);
    c.confirmRun(launch);
    expect(c.state().active?.isStopping).toBe(false);
    expect(c.state().active?.output.getState()).toEqual({
      stdout: "第一步\n",
      stderr: "提示",
    });
    c.stop();
    c.stop();
    expect(aborted).toHaveBeenCalledTimes(1);
    expect(c.state().active?.isStopping).toBe(true);
    expect(() => c.confirmRun(launch)).toThrow(/等待/);
    expect(() => c.remove("script", id)).toThrow(/停止/);
    expect(() => c.reload()).toThrow(/停止/);
    done.resolve({ ...success, ok: false, failure: "cancelled", code: -1 });
    await c.shutdown();
    expect(c.state()).toMatchObject({
      active: null,
      runs: [{ status: "stopped" }],
    });
    c.dispose();
  });
  it("切换账号时停止进程且丢弃上个账号的迟到回执", async () => {
    const running = deferred<ScriptRunResult>();
    const aborted = vi.fn();
    const c = await ready(
      testHost(undefined, {
        run: (_r, s) => {
          s.addEventListener("abort", aborted);
          return running.promise;
        },
      }),
    );
    c.importFiles([source], null);
    await c.requestRun(c.state().selectedId!, "detail");
    c.confirmRun(detail(c));
    c.setOwner("dev:切换");
    await c.load();
    expect(aborted).toHaveBeenCalledOnce();
    running.resolve(success);
    await c.shutdown();
    expect(c.state()).toMatchObject({
      runs: [],
      latest: null,
      active: null,
      daily: [],
    });
    c.dispose();
  });
  it("编辑中不运行，原样离开不追问，有修改才确认放弃", async () => {
    const c = await ready();
    c.importFiles([source], null);
    const id = c.state().selectedId!;
    c.navigate({ type: "nav", page: "overview" });
    c.setEditing(baseTiles());
    await c.requestRun(id, "overview");
    expect(c.state().overlay).toBeNull();
    c.navigate({ type: "open", id });
    expect(c.state().selectedId).toBe(id);
    c.navigate({ type: "nav", page: "overview" });
    c.setEditing(place(baseTiles(), { ...baseTiles()[0]!, folded: true }));
    c.navigate({ type: "open", id });
    expect(c.state().overlay?.kind).toBe("discard");
    c.dispose();
  });
});

it("近 30 天统计跨月跨年，超过 100 次不丢计数，手动停止不污染成功率和平均耗时", () => {
  const now = new Date(2027, 0, 4, 1, 15).getTime();
  let rows: readonly DailyTotal[] = [];
  const add = (
    day: number,
    status: "success" | "error" | "timeout" | "stopped",
    durationMs: number,
  ) => {
    rows = countRun(
      rows,
      {
        scriptId: "demo",
        status,
        startedAt: new Date(2027, 0, 4 - day, 0, 30).getTime(),
        durationMs,
      },
      now,
    );
  };
  add(30, "success", 111);
  add(29, "success", 123);
  add(7, "timeout", 987);
  add(6, "error", 491);
  add(0, "stopped", 30000);
  for (let i = 0; i < 150; i++) add(0, "success", 150);
  const week = timeline(rows, 7, now);
  expect(week.sum).toEqual({
    count: 152,
    completed: 151,
    succeeded: 150,
    durationMs: 22991,
  });
  expect(week.rate).toBe("99.3%");
  expect(week.average).toBe("152 ms");
  expect(week.days.map((d) => d.label)).toEqual([
    "12/29",
    "12/30",
    "12/31",
    "1/1",
    "1/2",
    "1/3",
    "今天",
  ]);
  expect(week.step * 3).toBeGreaterThanOrEqual(151);
  expect(timeline(rows, 30, now).sum.count).toBe(154);
  expect(timeline(rows, 7, new Date(2027, 1, 1).getTime()).sum.count).toBe(0);
});
