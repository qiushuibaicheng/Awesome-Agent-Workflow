import { useRef } from "react";
import {
  DiffContent,
  type DiffPosition,
} from "../../../shared/ui/DiffContent.tsx";

/** 让用户先看完整差异，再决定是否写入草稿。 */
export function ScriptChanges({
  before,
  after,
  name,
}: {
  readonly before: string;
  readonly after: string;
  readonly name: string;
}) {
  const position = useRef<DiffPosition>({ left: 0, right: 0 });
  return (
    <section
      aria-label="脚本更改预览"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-base"
    >
      <DiffContent
        file={{
          kind: before ? "modified" : "added",
          path: name,
          before: before.replaceAll("\r\n", "\n"),
          after: after.replaceAll("\r\n", "\n"),
          added: null,
          removed: null,
          notice: null,
          canRestore: false,
        }}
        positionRef={position}
        split={false}
        wrap
      />
    </section>
  );
}
