"use client";

import type { Repository } from "@multica/core/resources";
import { useBoardsT } from "../i18n";
import type { PipelineDayCount } from "./pipeline-filters";

function rangeLabel(t: ReturnType<typeof useBoardsT>["t"], days: PipelineDayCount) {
  return days === 30
    ? t(($) => $.pipeline.range_30d)
    : t(($) => $.pipeline.range_7d);
}

/** @deprecated Use PipelineBoardHeader scope row instead. */
export function PipelineScopeLine({
  activeRepos,
  unconfiguredCount,
  dayCount,
  toolName,
  toolCommits,
}: {
  activeRepos: Repository[];
  unconfiguredCount: number;
  dayCount: PipelineDayCount;
  toolName?: string;
  toolCommits?: number;
}) {
  const { t } = useBoardsT();
  const names =
    activeRepos.length > 0
      ? activeRepos.map((repo) => repo.name).join("、")
      : t(($) => $.pipeline.scope_unknown);

  return (
    <div className="w-full space-y-1 border-b border-border pb-3">
      <p className="text-caption text-muted-foreground">
        {t(($) => $.pipeline.range)}：
        <span className="font-medium text-foreground">{names}</span>
        <span className="text-faint-foreground"> · </span>
        {rangeLabel(t, dayCount)}
        {unconfiguredCount > 0 ? (
          <>
            <span className="text-faint-foreground"> · </span>
            {t(($) => $.pipeline.unconfigured_skip, { count: unconfiguredCount })}
          </>
        ) : null}
      </p>
      {toolName != null && toolCommits != null && toolCommits > 0 ? (
        <p className="text-caption text-muted-foreground">
          {t(($) => $.pipeline.tool_line, { name: toolName, count: toolCommits })}
        </p>
      ) : null}
    </div>
  );
}