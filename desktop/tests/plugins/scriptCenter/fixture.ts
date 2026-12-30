import type {
  ScriptStorageHost,
  ScriptHost,
  ScriptRunResult,
} from "../../../src/plugins/host/types.ts";
import { createCenter } from "../../../src/plugins/scriptCenter/library/state.ts";
import { previewStorage } from "../../../src/plugins/scriptCenter/library/persistence.ts";

export function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    data,
  };
}
export function deferred<T>() {
  let resolve!: (data: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
export const user = "dev:测试员";
export const success: ScriptRunResult = {
  ok: true,
  code: 0,
  stdout: "完成",
  stderr: "",
  durationMs: 150,
  truncated: false,
};
export const source = { fileName: "demo.py", source: "print(1)\n" };
export const py = {
  language: "python",
  name: "Python",
  path: "C:\\Python\\python.exe",
} as const;
export function testHost(
  storage: ScriptStorageHost = previewStorage(memory()),
  runtime: Partial<ScriptHost> = {},
): Parameters<typeof createCenter>[0] {
  return {
    storage: memory(),
    isNative: () => true,
    scripts: {
      storage,
      discover: () => Promise.resolve([py]),
      run: () => Promise.resolve(success),
      ...runtime,
    },
    dialogs: {
      pickDirectory: () => Promise.resolve(null),
      pickFiles: () => Promise.resolve([]),
      saveFile: () => Promise.resolve(null),
    },
    files: {
      stat: (path) =>
        Promise.resolve({ name: path, path, symlink: false, directory: false }),
      preview: () =>
        Promise.resolve({
          kind: "text",
          bytes: 8,
          mime: "text/plain",
          content: source.source,
        }),
      openInFileManager: async () => {},
    },
    skills: { writeTextFile: async () => {} },
  };
}
export async function ready(host = testHost(), owner = user) {
  const center = createCenter(host);
  center.setOwner(owner);
  await center.load();
  return center;
}
