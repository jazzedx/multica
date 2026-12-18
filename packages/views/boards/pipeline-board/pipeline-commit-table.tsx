"use client";

import { type ReactNode } from "react";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { cn } from "@multica/ui/lib/utils";
import type { CollaborationIndex } from "../boards-model";
import type { PipelineCommitRow } from "./pipeline-board-model";
import { PipelineLineDelta } from "./pipeline-line-delta";
import { PipelineTaskLink } from "./pipeline-task-link";
import { useBoardsT } from "../i18n";
import { useLocale } from "../../i18n/use-locale";
import { EllipsisText } from "../ellipsis-text";
import { calendarDateInTz, formatActivityClock } from "../../resources/activity-time";

function AuthorCell({ name, isAgent }: { name: string; isAgent: boolean }) {
  const { t } = useBoardsT();
  const initial = name.trim().slice(0, 1).toUpperCase() || "?";
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap">
      <span
        className={cn(
          "inline-grid size-[18px] shrink-0 place-items-center rounded-md bg-surface-hover text-caption font-semibold text-muted-foreground",
          !isAgent && "rounded-full",
        )}
        aria-hidden
      >
        {initial}
      </span>
      <span className="truncate">{name}</span>
      {isAgent ? (
        <span className="inline-flex h-[18px] shrink-0 items-center rounded-full bg-surface-hover px-1.5 text-caption text-muted-foreground">
          {t(($) => $.pipeline.agent_tag)}
        </span>
      ) : null}
    </span>
  );
}

export function PipelineCommitTable({
  commits,
  tz,
  showRepository,
  collaborationIndex,
  pager,
}: {
  commits: PipelineCommitRow[];
  tz: string;
  showRepository?: boolean;
  collaborationIndex: CollaborationIndex | null;
  pager?: ReactNode;
}) {
  const { t } = useBoardsT();
  const locale = useLocale();

  return (
    <section id="pipeline-commit-section" className="overflow-hidden rounded-xl border bg-card scroll-mt-3">
      <div className="px-4 pt-3">
        <h3 className="text-label font-semibold">{t(($) => $.pipeline.commits_title)}</h3>
      </div>
      {commits.length === 0 ? (
        <p className="px-4 py-8 text-center text-caption text-muted-foreground">
          {t(($) => $.pipeline.commits_empty)}
        </p>
      ) : (
        <div
          className={cn(
            "overflow-x-auto",
            commits.length > 12 && "max-h-[min(70vh,520px)] overflow-y-auto",
          )}
        >
          <table className="w-full min-w-[720px] border-collapse text-caption">
            <thead className="sticky top-0 z-1 bg-card shadow-[0_1px_0_var(--border)]">
              <tr className="border-b text-left text-muted-foreground">
                {showRepository ? (
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_repo)}</th>
                ) : null}
                <th className="px-4 py-2 font-medium">{t(($) => $.pipeline.col_commit)}</th>
                <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_author)}</th>
                <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_delta)}</th>
                <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_task)}</th>
                <th className="px-4 py-2 font-medium text-right">{t(($) => $.pipeline.col_committed_at)}</th>
              </tr>
            </thead>
            <tbody>
              {commits.map((row) => {
                const day = calendarDateInTz(row.committedAt, tz);
                const clock = formatActivityClock(row.committedAt, locale, tz);
                const label = `${row.shortSha} ${row.subject}`;
                return (
                  <tr key={row.key} className="border-b last:border-b-0 hover:bg-surface-hover">
                    {showRepository ? (
                      <td className="max-w-[10rem] px-3 py-2 text-muted-foreground">
                        <EllipsisText content={row.repositoryName ?? "—"} />
                      </td>
                    ) : null}
                    <td className="max-w-[340px] px-4 py-2">
                      <TruncatedTooltip content={label}>
                        <span className="block min-w-0 truncate">
                          <span className="font-mono font-semibold">{row.shortSha}</span>{" "}
                          <span>{row.subject}</span>
                        </span>
                      </TruncatedTooltip>
                    </td>
                    <td className="px-3 py-2">
                      <AuthorCell name={row.author} isAgent={row.isAgent} />
                    </td>
                    <td className="px-3 py-2">
                      <PipelineLineDelta added={row.additions} removed={row.deletions} />
                    </td>
                    <td className="px-3 py-2">
                      {row.taskId ? (
                        <PipelineTaskLink
                          taskId={row.taskId}
                          collaborationIndex={collaborationIndex}
                        />
                      ) : (
                        <span className="text-muted-foreground">{t(($) => $.pipeline.task_none)}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums text-muted-foreground">
                      {day} {clock}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {pager}
    </section>
  );
}
