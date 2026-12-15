"use client";

import { cn } from "@multica/ui/lib/utils";
import type { PipelineOpenRow } from "./pipeline-board-model";
import { SLOW_MERGE_HOURS, formatDurationHours } from "./pipeline-board-model";
import { PipelineTaskLink } from "./pipeline-task-link";
import type { CollaborationIndex } from "../boards-model";
import type { OpenBlockCopy } from "./pipeline-open-block";
import { useBoardsT } from "../i18n";
import { EllipsisText } from "../ellipsis-text";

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

export function PipelineOpenSection({
  rows,
  repository,
  blockLabels,
  collaborationIndex,
  loadError,
  loading,
  onRetry,
}: {
  rows: PipelineOpenRow[];
  repository?: string;
  blockLabels: OpenBlockCopy[];
  collaborationIndex: CollaborationIndex | null;
  loadError?: boolean;
  loading?: boolean;
  onRetry?: () => void;
}) {
  const { t } = useBoardsT();

  return (
    <section id="pipeline-open-section" className="scroll-mt-3 overflow-hidden rounded-xl border bg-card">
      <div className="px-4 pt-3">
        <h3 className="text-label font-semibold">{t(($) => $.pipeline.open_title)}{repository && ` · ${repository}`}</h3>
      </div>
      {loadError ? (
        <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-caption text-muted-foreground">
          <p>{t(($) => $.pipeline.open_load_failed)}</p>
          {onRetry ? (
            <button
              type="button"
              className="text-brand hover:underline"
              onClick={() => onRetry()}
            >
              {t(($) => $.retry)}
            </button>
          ) : null}
        </div>
      ) : loading ? (
        <p className="px-4 py-8 text-center text-caption text-muted-foreground">
          {t(($) => $.pipeline.open_loading)}
        </p>
      ) : rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-caption text-muted-foreground">
          {t(($) => $.pipeline.open_none)}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-caption">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="px-4 py-2 font-medium">{t(($) => $.pipeline.col_mr)}</th>
                <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_author)}</th>
                <th className="px-3 py-2 font-medium text-right">{t(($) => $.pipeline.col_waiting)}</th>
                <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_stuck)}</th>
                <th className="px-4 py-2 font-medium">{t(($) => $.pipeline.col_task)}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const block = blockLabels[index];
                return (
                  <tr key={row.key} className="border-b last:border-b-0 hover:bg-surface-hover">
                    <td className="max-w-[280px] px-4 py-2">
                      <EllipsisText content={row.title}>
                        <span className="font-mono font-semibold">#{row.number}</span>{" "}
                        <span className="text-body">{row.title}</span>
                      </EllipsisText>
                    </td>
                    <td className="px-3 py-2">
                      <AuthorCell name={row.author} isAgent={row.isAgent} />
                    </td>
                    <td
                      className={cn(
                        "px-3 py-2 text-right font-mono tabular-nums",
                        row.waitHours > SLOW_MERGE_HOURS && "font-semibold text-warning",
                      )}
                    >
                      {formatDurationHours(row.waitHours)}
                    </td>
                    <td className="px-3 py-2">
                      {block ? (
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate font-medium text-foreground">{block.stageTitle}</span>
                          {block.stallReason ? (
                            <span className="truncate text-caption text-muted-foreground">
                              {block.stallReason}
                            </span>
                          ) : null}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">{t(($) => $.pipeline.open_review_wait)}</span>
                      )}
                    </td>
                    <td className="px-4 py-2">
                      {row.taskId ? (
                        <PipelineTaskLink
                          taskId={row.taskId}
                          collaborationIndex={collaborationIndex}
                        />
                      ) : (
                        <span className="text-muted-foreground">{t(($) => $.pipeline.task_none)}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}