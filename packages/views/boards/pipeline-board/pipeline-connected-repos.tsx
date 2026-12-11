"use client";

import type { Repository } from "@multica/core/resources";
import { useWorkspacePaths } from "@multica/core/paths";
import { FolderGit2 } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { AppLink, useNavigation } from "../../navigation";
import { useResourceText, panel, withParams } from "../../resources/shared";
import type { RepoActivityRow } from "./pipeline-activity-aggregate";
import { useBoardsT } from "../i18n";
import { EllipsisText } from "../ellipsis-text";

export function PipelineConnectedRepos({
  repositories,
  rowsById,
}: {
  repositories: Repository[];
  rowsById: Map<string, RepoActivityRow>;
}) {
  const { t: bt } = useBoardsT();
  const rt = useResourceText();
  const paths = useWorkspacePaths();
  const { searchParams } = useNavigation();

  if (!repositories.length) return null;

  return (
    <section className="space-y-2" aria-labelledby="pipeline-connected-title">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="pipeline-connected-title" className="text-label font-semibold">
          {bt(($) => $.pipeline.connected_title)}
        </h2>
        <AppLink
          href={`${paths.settings()}?tab=code&section=repositories`}
          className="text-caption text-muted-foreground underline-offset-2 hover:underline"
        >
          {rt("code_settings")}
        </AppLink>
      </div>
      <div className={cn(panel, "divide-y")}>
        {repositories.map((repo) => {
          const row = rowsById.get(repo.id);
          const ready = repo.status === "ready";
          return (
            <div key={repo.id} className="flex min-w-0 items-center gap-3 px-4 py-3">
              <FolderGit2
                className="size-8 shrink-0 rounded-md bg-info/10 p-1.5 text-info"
                aria-hidden
              />
              <div className="min-w-0 flex-1">
                <EllipsisText content={repo.name} className="text-body font-medium" />
                <EllipsisText
                  content={repo.description || repo.provider}
                  className="text-caption text-muted-foreground"
                />
                <p className="text-caption text-muted-foreground">
                  {ready && row
                    ? `${rt("commits")} ${row.data.summary.commits.toLocaleString()} · ${rt("merges")} ${row.data.summary.merges.toLocaleString()}`
                    : rt(repo.status)}
                </p>
              </div>
              {ready ? (
                <AppLink
                  href={withParams(`${paths.boards()}?view=pipeline`, searchParams, {
                    repository: repo.id,
                    page: null,
                  })}
                  className="shrink-0 text-caption text-foreground underline-offset-2 hover:underline"
                >
                  {bt(($) => $.pipeline.connected_focus)}
                </AppLink>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}