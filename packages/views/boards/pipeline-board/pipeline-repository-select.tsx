"use client";

import type { Repository } from "@multica/core/resources";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";

const ALL_REPOS_VALUE = "__all__";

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
  const selectValue = value ?? ALL_REPOS_VALUE;
  const items = [
    { value: ALL_REPOS_VALUE, label: t(($) => $.pipeline.all_repos) },
    ...readyRepos.map((repo) => ({ value: repo.id, label: repo.name })),
  ];

  return (
    <Select
      value={selectValue}
      onValueChange={(next) => {
        if (!next) return;
        onChange(next === ALL_REPOS_VALUE ? null : next);
      }}
      items={items}
      disabled={readyRepos.length === 0}
    >
      <SelectTrigger
        size="sm"
        className={cn("h-8 max-w-[min(100%,20rem)]", className)}
        aria-label={t(($) => $.pipeline.repo_label)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="start">
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value} className="truncate">
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}