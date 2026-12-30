import { expect, it, vi } from "vitest";
import { AcpConnection } from "../../../src/plugins/acpConnection/channels/AcpConnection.ts";
import { LogSink } from "../../../src/plugins/diagnostics/capture/logSink.ts";
import { standardAcpPeer } from "../../helpers/standardAcpPeer.ts";
import { responseWriteObserver } from "../../../src/contracts/agent/responseWrite.ts";

const secret = "TEST_PRIVATE_PAYLOAD";
const normal = "TEST_PUBLIC_PAYLOAD";

async function fixture() {
  const peer = standardAcpPeer();
  const logs = new LogSink(300, "debug");
  const raw: string[] = [];
  const connection = new AcpConnection(peer.client, 4, {
    recordRaw: (line) => raw.push(line),
    logger: logs.createLogger("acp"),
  });
  const publicChannel = connection.openChannel();
  const protectedChannel = connection.openChannel({
    isDiagnosticPrivate: true,
  });
  const first = publicChannel.port;
  const second = protectedChannel.port;
  const notify = vi.fn();
  second.setNotificationHandler(notify);
  await first.request("initialize", {});
  peer.handlers.set("session/new", ({ params }) => {
    const sessionId = String(params?.cwd);
    if (sessionId === "protected") {
      peer.update({ text: secret + "-early" }, sessionId);
      peer.update({ text: normal + "-parallel" }, "public");
    }
    return { sessionId };
  });
  await first.request("session/new", { cwd: "public" });
  await second.request("session/new", { cwd: "protected" });
  const verify = () => {
    expect(raw.join("\n")).not.toContain(secret);
    expect(JSON.stringify(logs.snapshot())).not.toContain(secret);
  };
  return {
    connection,
    peer,
    first,
    second,
    protectedChannel,
    raw,
    notify,
    verify,
  };
}

it("同一连接上只保护标记会话，握手期间、流式更新和反向请求均按各自归属处理", async () => {
  const { connection, peer, first, second, raw, notify, verify } =
    await fixture();
  try {
    expect(notify).toHaveBeenCalledOnce();
    const responders = vi.fn(() =>
      Promise.resolve({ answer: secret + "-answered" }),
    );
    second.setServerRequestHandler(responders);
    peer.handlers.set("session/prompt", async ({ params, id }) => {
      const sessionId = String(params?.sessionId);
      const data = sessionId === "protected" ? secret : normal;
      peer.update({ text: data + "-chunk" }, sessionId);
      if (sessionId === "protected") {
        await peer.request("session/request_permission", {
          sessionId,
          title: secret + "-permission",
        });
        await peer.request("elicitation/create", {
          requestId: id,
          message: secret + "-question",
        });
      }
      return { text: data + "-result" };
    });
    const [one, two] = await Promise.all([
      first.request("session/prompt", {
        sessionId: "public",
        query: normal + "-request",
      }),
      second.request("session/prompt", {
        sessionId: "protected",
        query: secret + "-request",
      }),
    ]);
    expect(one).toEqual({ text: normal + "-result" });
    expect(two).toEqual({ text: secret + "-result" });
    expect(responders).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(peer.received)).toContain(secret + "-request");
    expect(JSON.stringify(peer.received)).toContain(secret + "-answered");
    expect(JSON.stringify(notify.mock.calls)).toContain(secret + "-chunk");
    for (const item of ["request", "result", "chunk", "parallel"])
      expect(raw.join("\n")).toContain(normal + "-" + item);
    verify();
  } finally {
    await connection.close();
  }
});

it("出错、超时和取消不留正文，关闭后的迟到消息仍受保护", async () => {
  const { connection, peer, first, second, protectedChannel, raw, verify } =
    await fixture();
  try {
    peer.handlers.set("session/prompt", () => {
      throw new Error(secret + "-error");
    });
    await expect(
      second.request("session/prompt", {
        sessionId: "protected",
        query: secret,
      }),
    ).rejects.toThrow("临时会话");
    second.notify("session/cancel", {
      sessionId: "protected",
      reason: secret + "-stop",
    });
    first.notify("session/cancel", {
      sessionId: "public",
      reason: normal + "-stop",
    });
    second.setServerRequestHandler(() =>
      Promise.reject(new Error(secret + "-error-response")),
    );
    await peer.request("session/request_permission", {
      sessionId: "protected",
      title: secret + "-permission",
    });
    let expired: string | number | undefined;
    peer.handlers.set("test/slow", ({ id }) => {
      expired = id;
      return new Promise(() => {});
    });
    await expect(
      second.request(
        "test/slow",
        { sessionId: "protected" },
        { timeoutMs: 20 },
      ),
    ).rejects.toThrow();
    expect(expired).toBeTypeOf("number");
    await second.request("session/close", { sessionId: "protected" });
    protectedChannel.close();
    peer.send({ id: expired, result: { text: secret + "-late-result" } });
    peer.send({
      method: "elicitation/create",
      params: { requestId: expired, message: secret + "-late-form" },
    });
    peer.update({ text: secret + "-late-chunk" }, "protected");
    peer.send({
      method: "session/update",
      params: { update: { text: secret + "-no-session" } },
    });
    peer.peer.writeStderr(secret + "-stderr");
    peer.peer.writeLine(secret + "-not-json");
    peer.update({ text: normal + "-active" }, "public");
    expect(connection.boundSessions).toBe(1);
    for (const item of ["stop", "active"])
      expect(raw.join("\n")).toContain(normal + "-" + item);
    verify();
  } finally {
    await connection.close();
  }
});

it("普通会话重新绑定先前释放的 ID 后，原文采集随新会话恢复", async () => {
  const { connection, peer, second, raw, verify } = await fixture();
  try {
    await second.request("session/close", { sessionId: "protected" });
    const fresh = connection.openChannel();
    await fresh.port.request("session/new", { cwd: "protected" });
    peer.update({ text: normal + "-reused" }, "protected");
    expect(raw.join("\n")).toContain(normal + "-reused");
    verify();
  } finally {
    await connection.close();
  }
});

it("反向请求走带回执写入路径时，回执照常发出且只采集普通会话的答复", async () => {
  const { connection, peer, first, second, raw, verify } = await fixture();
  try {
    const confirmed = vi.fn();
    Object.assign(peer.client, {
      writeLineConfirmed: (line: string) => {
        peer.client.writeLine(line);
        return Promise.resolve();
      },
    });
    for (const [port, label, id] of [
      [first, normal, "public"],
      [second, secret, "protected"],
    ] as const) {
      port.setServerRequestHandler(() =>
        Promise.resolve({
          answer: label + "-confirmed",
          [responseWriteObserver]: confirmed,
        }),
      );
      expect(
        (await peer.request("session/request_permission", { sessionId: id }))
          .result,
      ).toEqual({ answer: label + "-confirmed" });
    }
    await vi.waitFor(() => expect(confirmed).toHaveBeenCalledTimes(2));
    expect(raw.join("\n")).toContain(normal + "-confirmed");
    verify();
  } finally {
    await connection.close();
  }
});
