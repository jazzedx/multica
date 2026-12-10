"use client";

import type { Repository } from "@multica/core/resources";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";

export function PipelineRepositorySelect({
  readyRepos,
  value,
  onChange,
  className,
}: {
  readyRepos: Repository[];
  /** `null` = all ready repositories (same as code-repo dashboard). */
  value: string | null;
  onChange: (id: string | null) => void;
  className?: string;
}) {
  const { t } = useBoardsT();

  return (
    <label className={cn("flex min-w-0 items-center gap-2 text-caption text-muted-foreground", className)}>
      <span className="shrink-0">{t(($) => $.pipeline.repo_label)}</span>
      <select
        className="max-w-[min(100%,18rem)] truncate rounded-md border bg-background px-2 py-1 text-caption text-foreground"
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value ? event.target.value : null)}
        disabled={readyRepos.length === 0}
      >
        <option value="">{t(($) => $.pipeline.all_repos)}</option>
        {readyRepos.map((repo) => (
          <option key={repo.id} value={repo.id}>
            {repo.name}
          </option>
        ))}
      </select>
    </label>
  );
}