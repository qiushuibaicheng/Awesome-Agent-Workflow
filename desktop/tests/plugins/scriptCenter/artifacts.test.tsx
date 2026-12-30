import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { newProfile } from "../../../src/plugins/scriptCenter/library/model.ts";
import { prepareProfile } from "../../../src/plugins/scriptCenter/runs/execution.ts";
import { History } from "../../../src/plugins/scriptCenter/runs/History.tsx";
import { deferred, ready, source, success, testHost } from "./fixture.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("按本机路径去重，Windows 保留首次大小写，POSIX 区分同名大小写", () => {
  const outputs = ["A.csv", "./a.csv", "report/../A.csv"];
  const profile = { ...newProfile(), outputs };
  expect(prepareProfile({ ...profile, cwd: "/tmp" }, "python").outputs).toEqual(
    ["/tmp/A.csv", "/tmp/a.csv"],
  );
  expect(
    prepareProfile(
      {
        ...profile,
        cwd: "C:\\工作区",
        outputs: [...outputs, "c:\\工作区\\a.csv", "B.log"],
      },
      "python",
    ).outputs,
  ).toEqual(["C:/工作区/A.csv", "C:/工作区/B.log"]);
});

async function start(host = testHost()) {
  const center = await ready(host);
  center.importFiles([{ ...source, cwd: "C:\\工作区" }], null);
  const id = center.state().selectedId!;
  center.changeScript(id, (script) => ({
    ...script,
    profiles: script.profiles.map((profile) => ({
      ...profile,
      outputs: ["Alpha.csv", "alpha.csv", "beta.log"],
    })),
  }));
  await center.requestRun(id, "detail");
  const dialog = center.state().overlay;
  if (dialog?.kind !== "run") throw new Error("没有打开运行确认");
  center.confirmRun(dialog.launch);
  return center;
}

it.each(["超时", "主动停止"])(
  "产物核验%s时按时收尾，保留真实退出状态和已核实文件",
  async (mode) => {
    vi.useFakeTimers();
    const host = testHost();
    const late = deferred<Awaited<ReturnType<typeof host.files.stat>>>();
    const stat = vi.fn((path: string) =>
      path.endsWith("beta.log") ? late.promise : host.files.stat(path),
    );
    const center = await start({ ...host, files: { ...host.files, stat } });
    await vi.advanceTimersByTimeAsync(0);
    expect(stat).toHaveBeenCalledTimes(2);
    expect(center.state().active).not.toBeNull();
    if (mode === "主动停止") {
      center.stop();
      await vi.advanceTimersByTimeAsync(0);
    } else {
      await vi.advanceTimersByTimeAsync(1999);
      expect(center.state().active).not.toBeNull();
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(center.state().active).toBeNull();
    await center.shutdown();
    expect(center.state().runs).toMatchObject([
      {
        status: "success",
        exitCode: 0,
        artifacts: ["C:/工作区/Alpha.csv"],
      },
    ]);
    expect(vi.getTimerCount()).toBe(0);
    late.resolve(await host.files.stat("C:/工作区/beta.log"));
    await vi.advanceTimersByTimeAsync(0);
    expect(center.state().latest?.artifacts).toEqual(["C:/工作区/Alpha.csv"]);
    center.dispose();
  },
);

it("停止先于成功回执时不再请求产物核验", async () => {
  const result = deferred<typeof success>();
  const host = testHost(undefined, { run: () => result.promise });
  const stat = vi.fn(host.files.stat);
  const center = await start({ ...host, files: { ...host.files, stat } });
  center.stop();
  result.resolve(success);
  await center.shutdown();
  expect(stat).not.toHaveBeenCalled();
  expect(center.state().latest).toMatchObject({
    status: "success",
    artifacts: [],
  });
  center.dispose();
});

it("搜索按文件命中，按脚本或方案展示整次产物，并能定位原路径", async () => {
  const host = testHost();
  const reveal = vi.fn(host.files.openInFileManager);
  const center = await start({
    ...host,
    files: { ...host.files, openInFileManager: reveal },
  });
  await vi.waitFor(() => expect(center.state().active).toBeNull());
  render(<History center={center} artifacts />);
  const search = (value: string) =>
    fireEvent.change(screen.getByLabelText("搜索运行产物"), {
      target: { value },
    });
  expect(screen.getAllByRole("button", { name: "显示位置" })).toHaveLength(2);
  search("c:\\工作区\\ALPHA");
  expect(screen.getByText("Alpha.csv")).toBeInTheDocument();
  expect(screen.queryByText("beta.log")).toBeNull();
  expect(screen.getByText("1")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "显示位置" }));
  expect(reveal).toHaveBeenCalledWith("C:/工作区/Alpha.csv", "reveal");
  for (const query of ["demo", "默认方案"]) {
    search(query);
    expect(screen.getAllByRole("button", { name: "显示位置" })).toHaveLength(2);
  }
  search("missing");
  expect(screen.getByText("没有匹配的文件")).toBeInTheDocument();
  center.dispose();
});
