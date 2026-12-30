import {
  fireEvent,
  render,
  screen,
  cleanup,
  act,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { scriptText } from "../../../src/plugins/scriptCenter/library/decoding.ts";
import { readScriptFile } from "../../../src/plugins/scriptCenter/library/imports.ts";
import { maxSourceBytes } from "../../../src/plugins/scriptCenter/library/model.ts";
import {
  ScriptWorkspace,
  type WorkspaceProps,
} from "../../../src/plugins/scriptCenter/ui/ScriptWorkspace.tsx";
import { ready, testHost } from "./fixture.ts";

const utf8 = (value: string) => new TextEncoder().encode(value);
const chinese = [0xd6, 0xd0, 0xce, 0xc4];
const bat = Uint8Array.of(...utf8("echo "), ...chinese, 13, 10);
function raw(bytes: Uint8Array) {
  return {
    content: btoa(String.fromCharCode(...bytes)),
    offset: 0,
    bytes: bytes.length,
    dirty: false,
    edits: [],
    version: "1",
  };
}
afterEach(cleanup);

it("同一段中文按不同文件实际编码读取，去掉 BOM 且保留原有换行", () => {
  expect(scriptText("old.bat", bat)).toEqual({
    source: "echo 中文\r\n",
    conversion: "GB18030 / GBK",
  });
  expect(scriptText("utf8.py", utf8("\ufeffprint('中文')"))).toEqual({
    source: "print('中文')",
  });
  expect(
    scriptText("ps.ps1", Uint8Array.of(255, 254, 0x2d, 0x4e, 0x87, 0x65)),
  ).toEqual({ source: "中文", conversion: "UTF-16 LE" });
  expect(
    scriptText("ps.ps1", Uint8Array.of(254, 255, 0x4e, 0x2d, 0x65, 0x87)),
  ).toEqual({ source: "中文", conversion: "UTF-16 BE" });
  expect(scriptText("new.cmd", utf8("echo 中文\r\n"))).toEqual({
    source: "echo 中文\r\n",
  });
});
it("严格检查截断、多余控制字符和重编码后的长度限制", () => {
  const cases = [
    Uint8Array.of(0xff, 0xfe, 0x20),
    Uint8Array.of(0x81),
    Uint8Array.of(0xef, 0xbb, 0xbf, 0xd6, 0xd0),
    Uint8Array.of(1, 2, 3, 6, 7),
    Uint8Array.of(66, 0, 35),
    new Uint8Array(maxSourceBytes + 1),
    new Uint8Array(maxSourceBytes).fill(0xd6),
  ];
  for (const value of cases)
    expect(() => scriptText("script.sh", value)).toThrow();
  expect(() => scriptText("unknown.dat", bat)).toThrow(/仅支持/);
});
it.each(["\n", "\r\n", "\r"])(
  "按 Python 声明处理编码，仅更新转换副本的声明 %j",
  (eol) => {
    const first = "#!/usr/bin/python" + eol;
    const comment = "# -*- coding: cp936 -*-" + eol;
    const input = Uint8Array.of(
      ...utf8(first + comment + "print('"),
      ...chinese,
      ...utf8("')" + eol + "# coding: gbk"),
    );
    const out = scriptText("入口.py", input);
    expect(out.source).toBe(
      first +
        comment.replace("cp936", "utf-8") +
        "print('中文')" +
        eol +
        "# coding: gbk",
    );
    expect(out.conversion).toContain("编码声明");
    expect(scriptText("first.py", utf8("# coding=GBK\nprint(1)")).source).toBe(
      "# coding=utf-8\nprint(1)",
    );
    expect(
      scriptText("literal.py", utf8("print(1)\n# coding: gbk")).source,
    ).toBe("print(1)\n# coding: gbk");
    expect(() =>
      scriptText("latin.py", utf8("# coding=latin-1\nvalue=1")),
    ).toThrow(/latin-1/);
  },
);
it("优先使用宿主版本化的完整字节，草稿、分段、超长和已变化不能退回旧预览", async () => {
  const preview = vi.fn(testHost().files.preview.bind(testHost().files));
  const textWindow = vi.fn(() => Promise.resolve(raw(bat)));
  const input = await readScriptFile(
    { textWindow, preview },
    "D:/工具/旧脚本.bat",
  );
  expect(input).toMatchObject({
    fileName: "旧脚本.bat",
    source: "echo 中文\r\n",
    cwd: "D:/工具",
  });
  expect(textWindow).toHaveBeenCalledWith("D:/工具/旧脚本.bat", {
    op: "read",
    offset: 0,
    navigation: true,
  });
  for (const change of [
    { bytes: 1000 },
    { offset: 4 },
    { dirty: true },
    { bytes: maxSourceBytes + 1 },
  ]) {
    await expect(
      readScriptFile(
        {
          textWindow: () => Promise.resolve({ ...raw(bat), ...change }),
          preview,
        },
        "D:/工具/不完整.cmd",
      ),
    ).rejects.toThrow(/不完整.cmd/);
  }
  expect(preview).not.toHaveBeenCalled();
});
it("混合编码的一批文件先确认，取消不留任何副本，确认后不自动运行", async () => {
  const host = testHost();
  const run = vi.fn();
  const center = await ready({
    ...host,
    scripts: { ...host.scripts!, run },
    dialogs: {
      ...host.dialogs,
      pickFiles: () => Promise.resolve(["C:/tool.bat", "C:/test.js"]),
    },
    files: {
      ...host.files,
      textWindow: (path) =>
        Promise.resolve(
          raw(path.endsWith(".bat") ? bat : utf8("console.log(1)")),
        ),
    },
  });
  const props: WorkspaceProps = {
    center,
    host: host as unknown as WorkspaceProps["host"],
    project: {} as WorkspaceProps["project"],
    agents: {} as WorkspaceProps["agents"],
  };
  render(<ScriptWorkspace {...props} />);
  const open = async () => {
    act(() => center.navigate({ type: "import", folderId: null }));
    expect(
      await screen.findByRole("dialog", { name: "确认脚本编码" }),
    ).toHaveTextContent("echo 中文");
    expect(center.state().library.scripts).toHaveLength(0);
  };
  await open();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await open();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "导入 2 个副本" }));
    await center.flush();
  });
  expect(center.state().library.scripts.map((s) => s.revision.source)).toEqual([
    "echo 中文\r\n",
    "console.log(1)",
  ]);
  expect(run).not.toHaveBeenCalled();
  center.dispose();
});

it("转码导入经重载后使用副本名，导出的 PowerShell 版本与草稿都只有一个 UTF-8 标记", async () => {
  const host = testHost();
  const saved = new Map<string, string>();
  const center = await ready({
    ...host,
    dialogs: {
      ...host.dialogs,
      saveFile: (options) => Promise.resolve(options.defaultPath),
    },
    skills: {
      writeTextFile: (file, source) => {
        saved.set(file, source);
        return Promise.resolve();
      },
    },
  });
  const source = "Write-Output '中文'\r\n";
  center.importFiles(
    [
      { fileName: "日志.ps1", source, conversion: "UTF-16 LE" },
      { fileName: "测试.cmd", ...scriptText("测试.cmd", bat) },
      { fileName: "本地.sh", source: "echo local\n" },
    ],
    null,
    true,
  );
  await center.flush();
  await center.reload();
  const [ps, cmd, shell] = center.state().library.scripts;
  for (const item of [ps!, cmd!, shell!]) await center.exportScript(item);
  expect(saved.get("日志-副本.ps1")).toBe("\ufeff" + source);
  expect(saved.get("测试-副本.cmd")).toBe("echo 中文\r\n");
  expect(saved.get("本地.sh")).toBe("echo local\n");
  const draft = "Write-Output '手写草稿'\n";
  center.changeScript(ps!.id, (s) => ({ ...s, draft: "\ufeff\ufeff" + draft }));
  center.changeScript(cmd!.id, (s) => ({ ...s, draft: "\ufeffecho 中文" }));
  center.changeScript(shell!.id, (s) => ({ ...s, draft: "\ufeffecho local" }));
  for (const item of center.state().library.scripts)
    await center.exportScript(item, true);
  expect(saved.get("日志-草稿.ps1")).toBe("\ufeff" + draft);
  expect(saved.get("测试-草稿.cmd")).toBe("echo 中文");
  expect(saved.get("本地-草稿.sh")).toBe("echo local");
  expect(
    scriptText("日志-草稿.ps1", utf8(saved.get("日志-草稿.ps1")!)),
  ).toEqual({ source: draft });
  expect(center.state().library.scripts[0]?.revision.source).toBe(source);
  expect(saved.size).toBe(6);
  center.dispose();
});
