"use client";

import type { Repository } from "@multica/core/resources";
import { PipelineRangePicker } from "./pipeline-range-picker";
import { PipelineRepositorySelect } from "./pipeline-repository-select";
import { useBoardsT } from "../i18n";

export function PipelineBoardHeader({
  readyRepos,
  repositoryId,
  onRepositoryChange,
  period,
  onPeriodChange,
  unconfiguredCount,
  toolLine,
}: {
  readyRepos: Repository[];
  repositoryId: string | null;
  onRepositoryChange: (id: string | null) => void;
  period: string;
  onPeriodChange: (days: string) => void;
  unconfiguredCount: number;
  toolLine?: string | null;
}) {
  const { t } = useBoardsT();

  return (
    <header className="space-y-2 border-b border-border pb-3">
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
        {unconfiguredCount > 0 ? (
          <span className="text-caption text-muted-foreground">
            {t(($) => $.pipeline.unconfigured_skip, { count: unconfiguredCount })}
          </span>
        ) : null}
      </div>
      {toolLine ? <p className="text-caption text-muted-foreground">{toolLine}</p> : null}
    </header>
  );
}