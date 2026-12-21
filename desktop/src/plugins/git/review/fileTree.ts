import type { GithubPullFile } from "./codehubReview.ts";

export interface ReviewFolder {
  path: string;
  folders: Map<string, ReviewFolder>;
  files: GithubPullFile[];
}

function folder(path: string): ReviewFolder {
  return { path, folders: new Map(), files: [] };
}

// 目录先于同层文件，保留接口返回的相对顺序。上一个、下一个也按树的顺序走。
export function reviewFileTree(
  files: readonly GithubPullFile[],
  needle: string,
) {
  const root = folder("");
  for (const file of files) {
    if (
      needle &&
      !file.filename.toLowerCase().includes(needle) &&
      !file.previous_filename?.toLowerCase().includes(needle)
    )
      continue;
    const segments = file.filename.split("/");
    segments.pop();
    let parent = root;
    for (const name of segments) {
      let child = parent.folders.get(name);
      if (!child) {
        child = folder(parent.path ? parent.path + "/" + name : name);
        parent.folders.set(name, child);
      }
      parent = child;
    }
    parent.files.push(file);
  }
  const ordered: GithubPullFile[] = [];
  function visit(current: ReviewFolder) {
    current.folders.forEach(visit);
    ordered.push(...current.files);
  }
  visit(root);
  return { root, ordered };
}
