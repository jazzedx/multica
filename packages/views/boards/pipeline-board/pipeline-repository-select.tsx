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
import { EllipsisText } from "../ellipsis-text";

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
  const labelOf = (next: string | null) =>
    items.find((item) => item.value === (next ?? ALL_REPOS_VALUE))?.label ?? "";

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
      {/* Repository names are long (`org/repo-with-a-long-name`), so the filter
          gets a fixed, roomy width and every label that still overflows ends in
          an ellipsis with the full name on hover. */}
      <SelectTrigger
        size="sm"
        className={cn("h-8 w-68 max-w-full min-w-0", className)}
        aria-label={t(($) => $.pipeline.repo_label)}
      >
        <SelectValue>
          {(selected) => (
            <EllipsisText content={labelOf(selected as string | null)} className="flex-1 text-left" />
          )}
        </SelectValue>
      </SelectTrigger>
      {/* The board filter must open below the trigger: Base UI's
          alignItemWithTrigger layout overlays the trigger with the menu, which
          hid the selected repo behind the popup on the pipeline board. */}
      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        side="bottom"
        className="max-w-[20rem]"
      >
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            <EllipsisText content={item.label} className="flex-1" />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
