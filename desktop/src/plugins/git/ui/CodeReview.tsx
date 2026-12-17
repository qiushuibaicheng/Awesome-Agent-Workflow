import { useEffect, useState } from "react";
import { useStore, type StoreApi } from "zustand";
import type { WorkbenchService } from "../../workbench/service.ts";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";
import {
  useToolProject,
  type ToolProjectSource,
} from "../../../shared/ui/ToolProjectSelector.tsx";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { GitBranchIcon } from "../../../shared/ui/icons.tsx";
import type {
  ProjectAnnotationEditor,
  ProjectWorkspace,
} from "../../project/service.ts";
import type { GitService } from "../service.ts";
import type { GithubRepository } from "../review/githubPullRequests.ts";
import { GithubPullRequestList } from "./GithubPullRequestList.tsx";
import { GithubPullRequestReview } from "./GithubPullRequestReview.tsx";

export interface CodeReviewProjectBinding {
  readonly accountId?: string;
  readonly watch?: ProjectWorkspace["subscribeWorkspaceActivity"];
  readonly scope?: ToolProjectSource;
  readonly annotationEditor?: ProjectAnnotationEditor;
  readonly toolPaths?: () => object;
  readonly startReview?: (project: string, prompt: string) => Promise<void>;
}

export type CodeReviewSelection =
  | { readonly kind: "idle" }
  | {
      readonly kind: "github";
      readonly repository: GithubRepository;
      readonly number: number;
      readonly project: string | null;
    };

interface ReviewViewProps {
  project: string | null;
  selection: StoreApi<CodeReviewSelection>;
  git: GitService;
  binding: ReadonlySnapshot<CodeReviewProjectBinding>;
}

export function CodeReviewSidebar({
  project,
  selection,
  git,
  binding,
}: ReviewViewProps) {
  const target = useStore(selection, (value) => value);
  const activity = useRegisteredSnapshot(binding, (value) => value);
  const accountId = activity?.accountId;
  const cwd = useToolProject(project, activity?.scope).project;
  const review = git.githubReview;
  const [origin, setOrigin] = useState<{
    cwd: string;
    repository?: GithubRepository;
  }>();

  useEffect(() => {
    if (!git.reviewInbox && accountId) void review?.connect().catch(() => {});
  }, [accountId, git, review]);

  useEffect(() => {
    if (git.reviewInbox || !cwd || !git.githubOrigin) return;
    let isCurrent = true;
    void git
      .githubOrigin(cwd)
      .then((repository) => {
        if (isCurrent) setOrigin({ cwd, repository });
      })
      .catch(() => {
        if (isCurrent) setOrigin({ cwd });
      });
    return () => {
      isCurrent = false;
    };
  }, [cwd, git]);

  return (
    <div className="flex h-full min-h-0 flex-col px-2 py-2 text-ink">
      <GithubPullRequestList
        key={accountId}
        accountId={accountId}
        inbox={git.reviewInbox}
        repository={origin?.cwd === cwd ? origin?.repository : undefined}
        review={review}
        cwd={cwd}
        toolPaths={activity?.toolPaths}
        selected={
          target.kind === "github" && project === target.project
            ? target
            : undefined
        }
        onSelect={({ repository, number }) =>
          selection.setState(
            { kind: "github", repository, number, project },
            true,
          )
        }
      />
    </div>
  );
}

export function CodeReviewWorkArea({
  project,
  git,
  workbench,
  selection,
  binding,
}: ReviewViewProps & { workbench: WorkbenchService }) {
  const target = useStore(selection, (value) => value);
  const startReview = useRegisteredSnapshot(
    binding,
    (state) => state?.startReview,
  );
  if (target.kind === "github" && target.project === project) {
    return (
      <GithubPullRequestReview
        key={[
          target.repository.owner,
          target.repository.name,
          target.number,
        ].join("/")}
        repository={target.repository}
        number={target.number}
        workbench={workbench}
        viewedFiles={git.githubViewedFiles}
        review={git.githubReview}
        onReview={
          project && startReview
            ? (prompt) => startReview(project, prompt)
            : undefined
        }
      />
    );
  }
  return (
    <div className="grid h-full min-h-0 place-items-center">
      <EmptyState
        icon={<GitBranchIcon />}
        title="选择一个 PR"
        description="从左侧选择，查看更改和批注。"
      />
    </div>
  );
}
