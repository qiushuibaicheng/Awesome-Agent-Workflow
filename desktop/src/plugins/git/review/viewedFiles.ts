import type { HostStorage } from "../../host/types.ts";
import type { GithubRepository } from "./githubPullRequests.ts";

export interface GithubViewedFiles {
  read(
    repository: GithubRepository,
    number: number,
    revision: string,
  ): readonly string[];
  save(
    repository: GithubRepository,
    number: number,
    revision: string,
    files: readonly string[],
  ): void;
}

function storageKey({ owner, name }: GithubRepository, number: number) {
  return [
    "aaw-desktop/github-reviewed/v1",
    owner.toLowerCase(),
    name.toLowerCase(),
    number,
  ].join("/");
}

export function createGithubViewedFiles(
  storage: Pick<HostStorage, "getItem" | "setItem">,
): GithubViewedFiles {
  return {
    read(repository, number, revision) {
      try {
        const raw = storage.getItem(storageKey(repository, number));
        if (!raw) return [];
        const saved: unknown = JSON.parse(raw);
        if (
          typeof saved !== "object" ||
          saved === null ||
          !("revision" in saved) ||
          saved.revision !== revision ||
          !("files" in saved) ||
          !Array.isArray(saved.files)
        )
          return [];
        return saved.files.filter(
          (file): file is string => typeof file === "string",
        );
      } catch {
        return [];
      }
    },
    save(repository, number, revision, files) {
      storage.setItem(
        storageKey(repository, number),
        JSON.stringify({ revision, files }),
      );
    },
  };
}
