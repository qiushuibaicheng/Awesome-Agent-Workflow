import { describe, it, expect, vi } from "vitest";
import { assistantHarness } from "./assistantHarness.ts";
import {
  buildPrompt,
  isSameDraft,
  maxReplyLength,
  prepareLog,
  reviewScriptReply,
  sourceLimit,
} from "../../../src/plugins/scriptCenter/assistant/prompt.ts";

const fence = "```";
const updated = `${fence}python\nprint(2)\n${fence}`;
describe("脚本助手 · 收发边界", () => {
  it("要求和源码明示，不把运行配置、环境和历史序列化进消息", () => {
    const source = "print('仅供测试')\n";
    const extra = {
      cwd: "D:/private",
      stdin: "sensitive input",
      history: [{ output: "unrelated" }],
    };
    const result = buildPrompt({
      request: "按任务生成",
      task: "modify",
      language: "python",
      source,
      ...extra,
    });
    expect(result.text).toContain(JSON.stringify(source));
    expect(result.text).not.toMatch(/private|sensitive|unrelated|错误输出/);
    expect(result.display).toMatchObject({
      visible: "按任务生成",
      source: "scriptCenter",
    });
    const snapshot = {
      id: "a",
      language: "python" as const,
      name: "脚本",
      source,
    };
    expect(isSameDraft(snapshot, { ...snapshot })).toBe(true);
    for (const change of [
      { name: "改名" },
      { id: "b" },
      { source: "changed" },
      { language: "node" as const },
    ])
      expect(isSameDraft(snapshot, { ...snapshot, ...change })).toBe(false);
    expect(isSameDraft(snapshot, null)).toBe(false);
  });
  it("敏感行、私钥、多种格式的凭据和用户路径都不会留在建议附件中", () => {
    const log = [
      "-----BEGIN PRIVATE KEY-----",
      "dummy-secret".repeat(420),
      "-----END PRIVATE KEY-----",
      "Cookie: fakeSession=abc",
      "authorization=Bearer SOME-TOKEN",
      "https://masked:secret@example.invalid",
      "https://sample.invalid/foo?access_token=XYZ",
      "API_KEY='example'",
      "DEPLOY_PASSWORD=testing",
      "C:\\Users\\alice\\tests",
      "/home/demo/test.py",
      "Error: invalid argument",
    ].join("\n");
    const masked = prepareLog(log);
    expect(masked).not.toMatch(
      /dummy-secret|PRIVATE KEY|fakeSession|SOME-TOKEN|masked|XYZ|example|testing|alice|demo/,
    );
    expect(masked).toContain("Error: invalid argument");
    expect(prepareLog("sample\n".repeat(1024))).toHaveLength(4096);
    expect(prepareLog("a".repeat(70000) + " error: bad path")).toMatch(
      /bad path$/,
    );
    expect(prepareLog("fragment\n-----END RSA PRIVATE KEY-----\nerror")).toBe(
      "[密钥已隐藏]\nerror",
    );
    expect(prepareLog("token=" + "a".repeat(70000))).toBe("[敏感行已隐藏]");
  });
  it("只识别唯一完整代码块，保留缩进、原换行方式和文尾行为", () => {
    const scriptCandidate = (
      reply: string,
      language: "python" | "node",
      source: string,
    ) =>
      reviewScriptReply(reply, {
        task: "modify",
        request: "修改",
        language,
        source,
      }).candidate;
    expect(scriptCandidate(updated, "python", "old\r\n")).toBe("print(2)\r\n");
    expect(
      scriptCandidate("说明\n~~~JS\n  console.log(1);\n~~~\n", "node", "x"),
    ).toBe("  console.log(1);");
    for (const bad of [
      "",
      updated + updated,
      updated.slice(0, -1),
      updated.replace("python", "javascript"),
      updated.replace("python", ""),
      updated.replace("print(2)", " "),
      updated.replace("print(2)", "a".repeat(sourceLimit + 1)),
      updated.replace("print(2)", "a\0b"),
    ]) {
      expect(scriptCandidate(bad, "python", "original")).toBeNull();
    }
    expect(scriptCandidate(updated, "python", "print(2)\n")).toBeNull();
  });
});

describe("脚本助手 · 原生会话", () => {
  it("追问时区分澄清问题、没有改动、格式不对与超长回复", async () => {
    const h = assistantHarness({
      language: "python",
      task: "modify",
      source: "print(2)\r\n",
    });
    await h.session.start();
    for (const [reply, hint] of [
      ["需要读取哪个目录？", "继续补充"],
      [updated, "与当前源码相同"],
      [updated.replace("python", "bat"), "Python"],
      [updated.replace("print(2)", "a".repeat(sourceLimit + 1)), "精简"],
    ] as const) {
      h.start();
      h.chunk(reply);
      h.end();
      const state = h.current();
      expect(state).toMatchObject({ phase: "chat", candidate: null });
      expect(state?.phase === "chat" && state.message).toContain(hint);
      expect(h.session.canApply("print(2)\r\n")).toBe(false);
      expect(h.session.followUp("再试一次")).toBe(true);
    }
    h.start();
    h.chunk(updated.replace("print(2)", "print(3)"));
    h.end();
    expect(h.current()).toMatchObject({
      phase: "chat",
      candidate: "print(3)\r\n",
      message: "",
    });
    await h.session.close();
  });

  it("固定种子模拟 64 位用户各 8 轮追问，取消、截断和错误语言不会遗留可采纳的改动", async () => {
    const tags = {
      python: "py",
      node: "javascript",
      powershell: "ps1",
      batch: "cmd",
      shell: "bash",
    } as const;
    const langs = Object.keys(tags) as (keyof typeof tags)[];
    for (let user = 0; user < 64; user++) {
      const seed = 0x5c710000 + user;
      let word = seed;
      const pick = (limit: number) => {
        word = (Math.imul(word, 1664525) + 1013904223) >>> 0;
        return Math.floor((word / 0x100000000) * limit);
      };
      const language = langs[user % langs.length]!;
      const h = assistantHarness({
        language,
        task: user % 7 ? "modify" : "explain",
        source: "old\n",
      });
      await h.session.start();
      for (let turn = 1; turn <= 8; turn++) {
        const trace = "种子 " + seed + " 第 " + turn + " 轮";
        if (turn > 1)
          expect(h.session.followUp("补充要求 " + turn), trace).toBe(true);
        expect(h.session.canApply("answer-" + (turn - 1) + "\n"), trace).toBe(
          false,
        );
        expect(h.session.followUp("重复点击"), trace).toBe(false);
        h.start();
        const choice = pick(6);
        const body = "answer-" + turn + "\n";
        const response =
          fence +
          (choice === 0 ? "other" : tags[language]) +
          "\n" +
          body +
          fence;
        for (let offset = 0; offset < response.length;) {
          const size = 1 + pick(11);
          h.chunk(response.slice(offset, offset + size));
          offset += size;
        }
        if (choice === 1) h.end("cancelled");
        else if (choice === 2) h.end("completed", "max_tokens");
        else h.end();
        const valid = choice > 2 && user % 7 !== 0;
        expect(h.current(), trace).toMatchObject({
          phase: "chat",
          candidate: valid ? body : null,
          isRunning: false,
        });
        expect(h.session.canApply(body), trace).toBe(valid);
      }
      await h.session.close();
      expect(h.send).toHaveBeenCalledTimes(8);
      expect(h.close).toHaveBeenCalledOnce();
      expect(h.session.canApply("answer-8\n")).toBe(false);
    }
  });
  it("多轮共用同一个临时会话，第二轮清掉旧候选，收尾只清理一次", async () => {
    const h = assistantHarness();
    await h.session.start();
    await h.session.start();
    expect(h.open).toHaveBeenCalledOnce();
    expect(h.open).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: "mock",
        ephemeral: true,
        cwd: h.workspace.text,
        workspacePath: h.workspace.text,
      }),
    );
    expect(h.send).toHaveBeenCalledOnce();
    expect(h.send.mock.calls[0]?.[1]).toContain("print(1)");
    expect(h.session.followUp("重复发送")).toBe(false);
    h.start();
    h.chunk(updated.slice(0, 3));
    h.chunk(updated.slice(3));
    h.end();
    expect(h.current()).toMatchObject({
      isRunning: false,
      candidate: "print(2)\n",
    });
    expect(h.session.followUp("保留注释")).toBe(true);
    expect(h.send.mock.calls[1]?.[1]).toBe("保留注释");
    expect(h.current()).toMatchObject({ isRunning: true, candidate: null });
    h.start();
    h.chunk(updated);
    h.end("completed", "max_tokens");
    expect(h.current()).toMatchObject({ isRunning: false, candidate: null });
    await Promise.all([h.session.close(), h.session.close()]);
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.close).toHaveBeenCalledExactlyOnceWith(h.target);
    expect(h.offEvents).toHaveBeenCalledOnce();
    expect(h.offTurns).toHaveBeenCalledOnce();
    expect(h.action).toHaveBeenLastCalledWith("", {
      kind: "assistWorkspace",
      release: h.workspace.token,
    });
    const before = h.states.length;
    h.start();
    h.chunk(updated);
    h.end();
    h.refusal();
    expect(h.states).toHaveLength(before);
  });
  it.each(["tool", "refusal", "oversize"] as const)(
    "遇到 %s 即停止，永不展示半成品",
    async (reason) => {
      const h = assistantHarness();
      await h.session.start();
      h.start();
      h.chunk(updated);
      if (reason === "oversize") h.chunk("a".repeat(maxReplyLength));
      else h[reason]();
      h.end();
      await h.session.close();
      expect(h.cancel).toHaveBeenCalledExactlyOnceWith(h.target);
      expect(h.close).toHaveBeenCalledOnce();
      expect(h.current()).toMatchObject({
        phase: "failed",
        message: expect.stringMatching(
          reason === "oversize" ? /过长/ : /授权/,
        ) as unknown,
      });
      expect(h.session.followUp("继续")).toBe(false);
    },
  );
  it("用户取消发生在临时目录创建之前", async () => {
    const h = assistantHarness();
    const start = h.session.start();
    await h.session.close();
    await start;
    expect(h.action).toHaveBeenLastCalledWith("", {
      kind: "assistWorkspace",
      release: h.workspace.token,
    });
    expect(h.open).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });
  it("授权对象发生变化或用户取消连接时，迟到的会话会直接关闭", async () => {
    const h = assistantHarness();
    const opening = h.session.start();
    await Promise.resolve();
    expect(h.open).toHaveBeenCalledOnce();
    await h.session.close();
    await opening;
    expect(h.send).not.toHaveBeenCalled();
    expect(h.close).toHaveBeenCalledOnce();
    const other = assistantHarness();
    other.open.mockResolvedValue({ ...h.target, agentKey: "different-key" });
    await other.session.start();
    await other.session.close();
    expect(other.current()).toMatchObject({ phase: "failed" });
    expect(other.send).not.toHaveBeenCalled();
    expect(other.close).toHaveBeenCalledOnce();
  });
  it("只解释时不能采纳，即使 Agent 违反约定给出了代码", async () => {
    const h = assistantHarness({ task: "explain" });
    await h.session.start();
    h.start();
    h.chunk(updated);
    h.end();
    expect(h.current()).toMatchObject({ candidate: null, isRunning: false });
    await h.session.close();
  });
  it("取消、退订和关闭会话分别失败也归还临时目录", async () => {
    const h = assistantHarness();
    const broken = () => {
      throw new Error("interrupted");
    };
    h.offEvents.mockImplementation(broken);
    h.cancel.mockImplementation(broken);
    h.close.mockRejectedValue(new Error("already closed"));
    await h.session.start();
    await h.session.close();
    expect(h.offTurns).toHaveBeenCalledOnce();
    expect(h.cancel).toHaveBeenCalledOnce();
    expect(h.close).toHaveBeenCalledOnce();
    expect(h.action).toHaveBeenLastCalledWith("", {
      kind: "assistWorkspace",
      release: h.workspace.token,
    });
  });
  it("等待会话就绪超时，立刻释放已拿到的会话，迟到的响应不能发送消息", async () => {
    vi.useFakeTimers();
    try {
      const h = assistantHarness();
      let ready!: () => void;
      h.ready.mockReturnValue(
        new Promise((resolve) => {
          ready = resolve;
        }),
      );
      const opening = h.session.start();
      await vi.advanceTimersByTimeAsync(45001);
      expect(h.current()).toMatchObject({
        phase: "failed",
        message: expect.stringMatching(/连接 Agent 超时/) as unknown,
      });
      expect(h.close).toHaveBeenCalledOnce();
      ready();
      await opening;
      expect(h.send).not.toHaveBeenCalled();
      expect(h.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it("错误不回显原始身份信息；启动失败归还目录，发送失败关闭会话", async () => {
    const h = assistantHarness();
    h.open.mockRejectedValue(new Error("401 auth credential=example"));
    await h.session.start();
    await h.session.close();
    expect(h.current()).toMatchObject({
      phase: "failed",
      message: expect.stringMatching(/登录/) as unknown,
    });
    expect(JSON.stringify(h.states)).not.toContain("example");
    expect(h.action).toHaveBeenLastCalledWith("", {
      kind: "assistWorkspace",
      release: h.workspace.token,
    });
    const failed = assistantHarness();
    failed.send.mockReturnValue(false);
    await failed.session.start();
    await failed.session.close();
    expect(failed.close).toHaveBeenCalledOnce();
    expect(failed.current()).toMatchObject({
      phase: "failed",
      message: expect.stringMatching(/未发出/) as unknown,
    });
  });
  it("浏览器不能发送，长时间没有回复自动停止", async () => {
    const web = assistantHarness();
    web.host.isNative.mockReturnValue(false);
    await web.session.start();
    expect(web.open).not.toHaveBeenCalled();
    expect(web.current()).toMatchObject({
      phase: "failed",
      message: expect.stringMatching(/浏览器/) as unknown,
    });
    vi.useFakeTimers();
    try {
      const h = assistantHarness();
      await h.session.start();
      h.start();
      await vi.advanceTimersByTimeAsync(180001);
      expect(h.current()).toMatchObject({
        phase: "failed",
        message: expect.stringMatching(/3 分钟/) as unknown,
      });
      expect(h.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

it("首轮预览和发送完全一致，斜杠开头的追问也只作文字", async () => {
  const request = " /summary 请解释";
  const h = assistantHarness({ request });
  await h.session.start();
  const preview = buildPrompt({
    request,
    task: "modify",
    language: "python",
    source: "print(1)\n",
  });
  expect(preview.text.startsWith("/")).toBe(false);
  expect(preview.text).toContain(request.trim());
  expect(h.send.mock.calls[0]?.[1]).toBe(preview.text);
  h.start();
  h.chunk(updated);
  h.end();
  expect(h.session.followUp("/tmp/示例")).toBe(true);
  expect(h.send.mock.calls[1]?.[1]).toMatch(/^请把以下内容[\s\S]+\/tmp\/示例$/);
  await h.session.close();
});
