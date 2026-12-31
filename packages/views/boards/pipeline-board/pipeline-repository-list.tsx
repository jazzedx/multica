"use client";

import { ChevronRight, FolderGit2 } from "@multica/ui/icons";
import { buttonVariants } from "@multica/ui/components/ui/button";
import { useWorkspacePaths } from "@multica/core/paths";
import type { Repository } from "@multica/core/resources";
import { AppLink } from "../../navigation";
import { useBoardsT } from "../i18n";
import type { RepoActivityRow } from "./pipeline-activity-aggregate";

function repositoryStatusLabel(
  status: string,
  t: ReturnType<typeof useBoardsT>["t"],
): string {
  if (status === "ready") return t(($) => $.pipeline.repo_status_ready);
  if (status === "unconfigured") return t(($) => $.pipeline.repo_status_unconfigured);
  if (status === "unsupported") return t(($) => $.pipeline.repo_status_unsupported);
  return status;
}

/**
 * The connected repositories carried over from the retired Code activity page:
 * one row per repository with its window totals, linking to the repository's
 * activity detail. The list keeps unconfigured repositories visible so an
 * admin can jump straight to the code settings.
 */
export function PipelineRepositoryList({
  repositories,
  rows,
  loading = false,
  admin,
  settingsHref,
}: {
  repositories: Repository[];
  rows: RepoActivityRow[];
  loading?: boolean;
  admin?: boolean;
  settingsHref?: string;
}) {
  const { t } = useBoardsT();
  const paths = useWorkspacePaths();
  if (repositories.length === 0) return null;
  const byId = new Map(rows.map((row) => [row.repository.id, row.data]));
  const unconfigured = repositories.filter((repo) => repo.status !== "ready").length;

  return (
    <section id="pipeline-repos-section" className="overflow-hidden rounded-xl border bg-card scroll-mt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-3 pb-2">
        <div className="flex items-baseline gap-3">
          <h3 className="text-label font-medium">{t(($) => $.pipeline.connected_title)}</h3>
          {unconfigured > 0 ? (
            <span className="text-caption text-muted-foreground">
              {t(($) => $.pipeline.repo_list_unconfigured, { count: unconfigured })}
            </span>
          ) : null}
        </div>
        {admin && unconfigured > 0 && settingsHref ? (
          <AppLink
            href={settingsHref}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            {t(($) => $.pipeline.code_settings)}
          </AppLink>
        ) : null}
      </div>
      <ul className="divide-y divide-border border-t">
        {repositories.map((repo) => {
          const data = byId.get(repo.id);
          const summary = data
            ? t(($) => $.pipeline.repo_list_summary, {
                commits: data.summary.commits.toLocaleString(),
                merges: data.summary.merges.toLocaleString(),
              })
            : repo.status === "ready" && loading
              ? t(($) => $.pipeline.activity_loading)
              : repositoryStatusLabel(repo.status, t);
          return (
            <li key={repo.id}>
              <AppLink
                href={paths.repositoryDetail(repo.id)}
                className="flex min-w-0 items-center gap-3 px-4 py-3 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <FolderGit2
                  aria-hidden="true"
                  className="size-8 shrink-0 rounded-md bg-info/10 p-1.5 text-info"
                />
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-body font-medium">{repo.name}</span>
                  <span className="block truncate text-caption text-muted-foreground">
                    {repo.description || repo.provider}
                  </span>
                  <span className="block break-words text-caption text-muted-foreground">
                    {summary}
                  </span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground"
                />
              </AppLink>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
