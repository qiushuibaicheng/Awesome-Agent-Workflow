import { expect, it, vi } from "vitest";
import type { NativeInvoke } from "../../../src/plugins/host/adapters/invoke.ts";
import { HostResources } from "../../../src/plugins/host/lifecycle/effects.ts";
import { createScriptHost } from "../../../src/plugins/host/process/scripts.ts";
import type {
  ScriptOutput,
  ScriptRunRequest,
  ScriptRunResult,
  ScriptStorageHost,
} from "../../../src/plugins/host/types.ts";

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (event: ScriptOutput) => void;
    constructor(receive: (event: ScriptOutput) => void) {
      this.onmessage = receive;
    }
  },
}));

const request: ScriptRunRequest = {
  language: "node",
  interpreter: "D:\\Node.js\\node.exe",
  source: "console.log(process.argv.slice(2))",
  fileName: "示例.mjs",
  args: ["", "路径 带空格", "A&B", "%foo%"],
  stdin: "两行输入\nabc",
  cwd: "D:\\work",
  timeoutMs: 5000,
};
const result: ScriptRunResult = {
  ok: true,
  code: 0,
  stdout: "结果",
  stderr: "",
  durationMs: 15,
  truncated: false,
};

function runner(isFirstCancelBroken = false) {
  const calls: { command: string; id: unknown }[] = [];
  type Events = { onmessage(output: ScriptOutput): void };
  const runs: { events: Events; reply(value: ScriptRunResult): void }[] = [];
  const invoke: NativeInvoke = <T>(
    command: string,
    args?: Parameters<NativeInvoke>[1],
  ) => {
    const id = args && "operationId" in args ? args.operationId : undefined;
    calls.push({ command, id });
    if (command === "script_discover") {
      return Promise.resolve([
        { language: "node", name: "node", path: request.interpreter },
      ] as T);
    }
    if (command === "cancel_command") {
      if (isFirstCancelBroken) {
        isFirstCancelBroken = false;
        return Promise.reject(new Error("IPC 暂时失败"));
      }
      return Promise.resolve(undefined as T);
    }
    expect(command).toBe("script_run");
    expect(args && "request" in args && args.request).toEqual(request);
    const events = (
      args && "events" in args ? args.events : undefined
    ) as Events;
    return new Promise<T>((resolve) => {
      runs.push({ events, reply: (value) => resolve(value as T) });
    });
  };
  const resources = new HostResources();
  const host = createScriptHost(invoke, resources);
  return {
    host,
    calls,
    resources,
    reply: (value: ScriptRunResult, index = 0) => runs[index]?.reply(value),
    send: (text: string, index = 0) =>
      runs[index]?.events.onmessage({ stream: "stdout", text }),
  };
}

it("发现解释器只进行发现调用，提交前取消不启动运行", async () => {
  const { host, calls } = runner();
  expect(await host.discover()).toEqual([
    { language: "node", name: "node", path: request.interpreter },
  ]);
  const stop = new AbortController();
  stop.abort();
  expect((await host.run(request, stop.signal)).failure).toBe("cancelled");
  expect(calls.map((x) => x.command)).toEqual(["script_discover"]);
});

it("脚本库按归属和版本提交增量，原样返回冲突，不覆盖重试", async () => {
  const owner = "dev:中文账号";
  const snapshot = { revision: 3, entries: { index: "[]", "script/a": "{}" } };
  const conflict = { revision: 4, conflict: true };
  const changes = { "script/a": null, view: "画布", history: "[]" };
  const calls: unknown[] = [];
  const invoke: NativeInvoke = <T>(
    command: string,
    args?: Parameters<NativeInvoke>[1],
  ) => {
    calls.push([command, args]);
    return Promise.resolve(
      (command === "script_storage_load" ? snapshot : conflict) as T,
    );
  };
  const resources = new HostResources();
  const storage: ScriptStorageHost | undefined = createScriptHost(
    invoke,
    resources,
  ).storage;
  if (!storage) throw new Error("应提供原生脚本库");
  expect(await storage.load(owner)).toEqual(snapshot);
  expect(await storage.save(owner, snapshot.revision, changes)).toEqual(
    conflict,
  );
  await resources.dispose();
  await expect(storage.load(owner)).rejects.toThrow("卸载");
  await expect(storage.save(owner, 4, changes)).rejects.toThrow("卸载");
  expect(calls).toEqual([
    ["script_storage_load", { owner }],
    ["script_storage_save", { owner, expectedRevision: 3, changes }],
  ]);
});

it("脚本库读写异常交给调用方处理，不用空库或成功结果掩盖", async () => {
  const { storage } = createScriptHost(
    () => Promise.reject(new Error("脚本库读写失败")),
    new HostResources(),
  );
  if (!storage) throw new Error("应提供原生脚本库");
  await expect(storage.load("dev:A")).rejects.toThrow("脚本库读写失败");
  await expect(storage.save("dev:A", 0, { index: "{}" })).rejects.toThrow(
    "脚本库读写失败",
  );
});

it("运行参数逐项透传，输出订阅在结束时释放", async () => {
  const { host, calls, resources, send, reply } = runner();
  const stop = new AbortController();
  const receive = vi.fn();
  const run = host.run(request, stop.signal, receive);
  send("第一段");
  reply({ ...result, code: 9 });
  expect(await run).toMatchObject({ ok: false, code: 9 });
  send("迟到输出");
  stop.abort();
  await resources.dispose();
  expect(receive).toHaveBeenCalledExactlyOnceWith({
    stream: "stdout",
    text: "第一段",
  });
  expect(calls.map((x) => x.command)).toEqual(["script_run"]);
});

it("停止使用相同操作标识，保留退出前输出并等待原生确认", async () => {
  const { host, calls, reply } = runner();
  const stop = new AbortController();
  let finished = false;
  const run = host.run(request, stop.signal).then((value) => {
    finished = true;
    return value;
  });
  stop.abort();
  await Promise.resolve();
  expect(finished).toBe(false);
  expect(calls[0]?.id).toEqual(expect.any(String));
  expect(calls).toEqual([
    { command: "script_run", id: calls[0]?.id },
    { command: "cancel_command", id: calls[0]?.id },
  ]);
  reply({
    ...result,
    ok: false,
    code: -1,
    failure: "cancelled",
    truncated: true,
  });
  expect(await run).toMatchObject({
    ok: false,
    stdout: "结果",
    failure: "cancelled",
    truncated: true,
  });
});

it("卸载取消原生进程并忽略迟到回调", async () => {
  const { host, calls, send, resources, reply } = runner();
  const stop = new AbortController();
  const receive = vi.fn();
  const run = host.run(request, stop.signal, receive);
  await resources.dispose();
  stop.abort();
  send("忽略");
  reply(result);
  await expect(run).rejects.toThrow("卸载");
  expect(receive).not.toHaveBeenCalled();
  expect(calls.map((x) => x.command)).toEqual(["script_run", "cancel_command"]);
});

it("停止消息首次传递失败时重试原操作，卸载不会再次使用失败的请求", async () => {
  const { host, calls, resources, reply } = runner(true);
  const stop = new AbortController();
  const run = host.run(request, stop.signal);
  stop.abort();
  await Promise.resolve();
  await resources.dispose();
  expect(calls).toEqual([
    { command: "script_run", id: calls[0]?.id },
    { command: "cancel_command", id: calls[0]?.id },
    { command: "cancel_command", id: calls[0]?.id },
  ]);
  reply({ ...result, ok: false, code: -1, failure: "cancelled" });
  await expect(run).rejects.toThrow("卸载");
});

it("原生调用失败不会误报执行成功", async () => {
  const host = createScriptHost(
    () => Promise.reject(new Error("主窗口不可用")),
    new HostResources(),
  );
  expect(await host.run(request, new AbortController().signal)).toMatchObject({
    ok: false,
    code: -1,
    failure: "spawn",
    stderr: "主窗口不可用",
  });
});

it("并发运行时分别订阅输出，只取消指定的操作", async () => {
  const { host, calls, send, reply } = runner();
  const first = new AbortController();
  const second = new AbortController();
  const output: [string[], string[]] = [[], []];
  const a = host.run(request, first.signal, (o) => output[0].push(o.text));
  const b = host.run(request, second.signal, (o) => output[1].push(o.text));
  send("乙", 1);
  send("甲", 0);
  second.abort();
  expect(calls[0]?.id).not.toEqual(calls[1]?.id);
  expect(calls[2]).toEqual({ command: "cancel_command", id: calls[1]?.id });
  reply({ ...result, ok: false, code: -1, failure: "cancelled" }, 1);
  expect((await b).failure).toBe("cancelled");
  send("迟到", 1);
  send("甲二", 0);
  reply(result);
  expect((await a).ok).toBe(true);
  expect(output).toEqual([["甲", "甲二"], ["乙"]]);
});
