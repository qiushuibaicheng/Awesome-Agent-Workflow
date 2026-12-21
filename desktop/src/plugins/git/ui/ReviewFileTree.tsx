import { useEffect, useRef, type ReactNode } from "react";
import { pathName } from "../../../shared/panelPaths.ts";
import { FileEntryLabel } from "../../../shared/ui/file-icons/FileEntryLabel.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import {
  TreeBranch,
  treeChevronClass,
} from "../../../shared/ui/TreeMotion.tsx";
import { CheckIcon, ChevronRightIcon } from "../../../shared/ui/icons.tsx";
import type { ReviewFolder } from "../review/fileTree.ts";
import { GitLineTotals } from "./GitLineStats.tsx";

export function ReviewFileTree({
  root,
  activePath,
  viewed,
  collapsed,
  onToggle,
  onSelect,
}: {
  root: ReviewFolder;
  activePath: string;
  viewed: ReadonlySet<string>;
  collapsed: ReadonlySet<string>;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
}) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activePath, root]);
  function entries(parent: ReviewFolder): ReactNode {
    return (
      <>
        {[...parent.folders].map(([name, child]) => {
          const isOpen = !collapsed.has(child.path);
          return (
            <div key={"dir:" + child.path}>
              <NavigationRow
                layout="tree"
                aria-expanded={isOpen}
                data-hint={child.path}
                onClick={() => onToggle(child.path)}
              >
                <ChevronRightIcon
                  aria-hidden="true"
                  className={
                    "ui-icon-14 shrink-0 text-ink-mute " +
                    treeChevronClass +
                    (isOpen ? " rotate-90" : "")
                  }
                />
                <FileEntryLabel
                  name={name}
                  folder={isOpen ? "open" : "closed"}
                />
              </NavigationRow>
              <TreeBranch open={isOpen}>
                <div className="ml-3 border-l border-line pl-1">
                  {entries(child)}
                </div>
              </TreeBranch>
            </div>
          );
        })}
        {parent.files.map((file) => {
          const path = file.filename;
          const isActive = path === activePath;
          const isViewed = viewed.has(path);
          return (
            <NavigationRow
              key={path}
              ref={isActive ? current : undefined}
              layout="tree"
              aria-current={isActive ? "true" : undefined}
              aria-label={path + (isViewed ? "，已阅" : "")}
              data-hint={
                file.previous_filename
                  ? file.previous_filename + " → " + path
                  : path
              }
              onClick={() => onSelect(path)}
            >
              <FileEntryLabel
                name={pathName(path)}
                nameClassName={isViewed && !isActive ? "text-ink-mute" : ""}
              />
              {isViewed ? (
                <CheckIcon
                  aria-hidden="true"
                  className="ui-icon-14 shrink-0 text-ok-ink"
                />
              ) : (
                (file.additions > 0 || file.deletions > 0) && (
                  <span className="text-ui-caption">
                    <GitLineTotals
                      added={file.additions}
                      removed={file.deletions}
                    />
                  </span>
                )
              )}
            </NavigationRow>
          );
        })}
      </>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto p-1.5">{entries(root)}</div>
  );
}
