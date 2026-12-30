import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { RecoverDialog } from "../../../src/plugins/scriptCenter/ui/RecoverDialog.tsx";
import { maxRecoveryMiB } from "../../../src/plugins/scriptCenter/library/recovery.ts";
import { deferred, ready, source } from "./fixture.ts";

afterEach(cleanup);

it.each([true, false])(
  "重选副本时上一份迟到的内容或错误不会串入预览（读取成功 %s）",
  async (ok) => {
    const center = await ready();
    center.importFiles([source], null);
    await center.flush();
    center.show({ kind: "recover" });
    const { library } = center.state();
    const raw = new TextEncoder().encode(
      JSON.stringify({ schema: 1, library }),
    ).buffer;
    const delayed = deferred<ArrayBuffer>();
    render(<RecoverDialog center={center} close={() => center.show(null)} />);
    const choose = (file: unknown) =>
      fireEvent.change(screen.getByLabelText("选择备份文件"), {
        target: { files: [file] },
      });
    const submit = () => screen.getByRole("button", { name: "查看脚本" });
    choose({ name: "first.json", arrayBuffer: () => delayed.promise });
    fireEvent.click(submit());
    expect(submit()).toBeDisabled();
    choose({ name: "second.json", arrayBuffer: () => Promise.resolve(raw) });
    await act(async () => {
      if (ok) delayed.resolve(raw);
      else delayed.reject(new Error("old read error"));
      await Promise.resolve();
    });
    expect(submit()).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(submit());
    await waitFor(() => expect(screen.getByText(/second.json/)).toBeVisible());
    expect(screen.getByRole("button", { name: "找回 1 个脚本" })).toBeEnabled();
    expect(center.state().library).toBe(library);
    center.dispose();
  },
);

it("过大的文件在读取内容前就提示用户", async () => {
  const center = await ready();
  center.show({ kind: "recover" });
  render(<RecoverDialog center={center} close={() => center.show(null)} />);
  fireEvent.change(screen.getByLabelText("选择备份文件"), {
    target: {
      files: [{ name: "large.json", size: maxRecoveryMiB * 1024 * 1024 + 1 }],
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "查看脚本" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    maxRecoveryMiB + " MiB",
  );
  expect(center.state().library.scripts).toHaveLength(0);
  center.dispose();
});
