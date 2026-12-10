"use client";

import type { Repository } from "@multica/core/resources";
import { PipelineRangePicker } from "./pipeline-range-picker";
import { PipelineRepositorySelect } from "./pipeline-repository-select";
import type { PipelineDayCount } from "./pipeline-filters";
import { useBoardsT } from "../i18n";

export function PipelineBoardHeader({
  readyRepos,
  repositoryId,
  onRepositoryChange,
  period,
  onPeriodChange,
  scopeNames,
  unconfiguredCount,
  dayCount,
  toolLine,
}: {
  readyRepos: Repository[];
  repositoryId: string | null;
  onRepositoryChange: (id: string | null) => void;
  period: string;
  onPeriodChange: (days: string) => void;
  scopeNames: string;
  unconfiguredCount: number;
  dayCount: PipelineDayCount;
  toolLine?: string | null;
}) {
  const { t } = useBoardsT();

  const rangeLabel =
    dayCount === 30 ? t(($) => $.pipeline.range_30d) : t(($) => $.pipeline.range_7d);

  return (
    <header className="space-y-2 border-b border-border pb-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1 text-caption text-muted-foreground">
          <span className="text-label font-medium text-foreground">{scopeNames}</span>
          <span className="text-faint-foreground"> · </span>
          {rangeLabel}
          {unconfiguredCount > 0 ? (
            <>
              <span className="text-faint-foreground"> · </span>
              {t(($) => $.pipeline.unconfigured_skip, { count: unconfiguredCount })}
            </>
          ) : null}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {readyRepos.length !== 1 ? (
            <PipelineRepositorySelect
              readyRepos={readyRepos}
              value={repositoryId}
              onChange={onRepositoryChange}
            />
          ) : readyRepos.length === 1 && readyRepos[0] ? (
            <span className="text-caption text-muted-foreground">
              {t(($) => $.pipeline.repo_label)}:{" "}
              <span className="font-medium text-foreground">{readyRepos[0].name}</span>
            </span>
          ) : null}
          <PipelineRangePicker period={period} onPeriodChange={onPeriodChange} />
        </div>
      </div>
      {toolLine ? <p className="text-caption text-muted-foreground">{toolLine}</p> : null}
    </header>
  );
}