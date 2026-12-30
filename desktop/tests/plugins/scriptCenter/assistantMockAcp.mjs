/**
 * 离线桌面验收用 ACP 对端，作为自定义 Agent 运行。
 * 命令示例 "node" "D:\workspace\desktop\tests\plugins\scriptCenter\assistantMockAcp.mjs"
 * 仅使用模拟内容。进程不读写文件、不联网、不执行脚本、不记录或回显请求正文。
 * 首行以 [停住]、[工具]、[授权]、[失败] 或 [截断] 开头可以验证对应边界。
 */
import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";
import { randomUUID } from "node:crypto";

const sessions = new Map();
const send = (frame) =>
  stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
const result = (id, value = {}) => send({ id, result: value });
const fail = (id, code, message) => send({ id, error: { code, message } });

function prompt(id, params, session) {
  const { sessionId } = params;
  const update = (data) =>
    send({ method: "session/update", params: { sessionId, update: data } });
  const text =
    params.prompt?.find((block) => block.type === "text")?.text ?? "";
  const tag = /标记为 ([a-z0-9]+) 的 Markdown/.exec(text)?.[1];
  const number = ++session.round;
  const scripts = {
    python: `print(${number})`,
    javascript: `console.log(${number});`,
    powershell: `Write-Output ${number}`,
    sh: `echo ${number}`,
    bat: `@echo ${number}`,
  };
  if (Object.hasOwn(scripts, tag)) session.tag = tag;
  if (text.startsWith("[失败]")) return fail(id, -32000, "离线模拟失败");
  if (text.startsWith("[停住]") || text.startsWith("[授权]")) {
    session.pending = id;
    if (text.startsWith("[授权]"))
      send({
        id: "approval-" + randomUUID(),
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "mock", title: "离线模拟请求" },
          options: [{ kind: "reject_once", name: "拒绝", optionId: "reject" }],
        },
      });
    return;
  }
  if (text.startsWith("[工具]")) {
    update({
      sessionUpdate: "tool_call",
      toolCallId: "fixture",
      title: "模拟工具",
      status: "pending",
    });
    return result(id, { stopReason: "end_turn" });
  }
  const lang = session.tag;
  const reply = lang
    ? "离线模拟，第 " +
      number +
      " 轮。\n```" +
      lang +
      "\n" +
      scripts[lang] +
      "\n```"
    : "离线模拟解释。没有访问文件或执行脚本。";
  for (const chunk of [reply.slice(0, 6), reply.slice(6)])
    update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: chunk },
    });
  result(id, {
    stopReason: text.startsWith("[截断]") ? "max_tokens" : "end_turn",
  });
}

function receive({ id, method, params = {} }) {
  if (!method) return;
  if (method === "initialize")
    return result(id, {
      protocolVersion: 1,
      agentInfo: { name: "aaw-script-offline", version: "1.0.0" },
      agentCapabilities: { sessionCapabilities: { list: {}, close: {} } },
    });
  if (method === "session/list") return result(id, { sessions: [] });
  if (method === "session/new") {
    const sessionId = randomUUID();
    sessions.set(sessionId, { round: 0 });
    return result(id, { sessionId });
  }
  const session = sessions.get(params.sessionId);
  if (session && (method === "session/close" || method === "session/cancel")) {
    if (session.pending !== undefined)
      result(session.pending, { stopReason: "cancelled" });
    delete session.pending;
    if (method === "session/close") sessions.delete(params.sessionId);
    if (id !== undefined) result(id);
    return;
  }
  if (id === undefined) return;
  if (session && method === "session/prompt")
    return prompt(id, params, session);
  fail(id, -32601, "离线测试对端不支持该方法");
}

for await (const line of createInterface({
  input: stdin,
  crlfDelay: Infinity,
})) {
  try {
    receive(JSON.parse(line));
  } catch {
    fail(null, -32700, "无效测试消息");
  }
}
