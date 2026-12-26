"use client";

import { Badge } from "@multica/ui/components/ui/badge";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import { missingGapQuestion, type OutlineCoverage, type OutlineItemCoverage } from "./gap-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

export interface GapOutlineViewProps {
  coverage: OutlineCoverage;
  onMissingClick?: (itemId: string) => void;
}

function OutlineRow({
  coverageItem,
  onMissingClick,
}: {
  coverageItem: OutlineItemCoverage;
  onMissingClick?: (itemId: string) => void;
}) {
  const copy = RESEARCH_COPY.gap;
  const { item, covered, entryIds } = coverageItem;
  const question = missingGapQuestion(item);
  return (
    <li
      data-gap-outline-item={item.id}
      data-covered={covered ? "true" : "false"}
      className={cn(
        "grid min-w-0 gap-0.5 rounded-md border px-2 py-1.5",
        covered ? "border-surface-border bg-background" : "border-warning/40 bg-warning/5",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="min-w-0 break-words text-caption font-medium text-foreground">
          {item.title}
        </span>
        <Badge
          variant={covered ? "secondary" : "outline"}
          data-gap-outline-status
          className={cn(covered ? "text-muted-foreground" : "border-warning/50 text-foreground")}
        >
          {covered ? copy.outlineCoveredBadge : copy.outlineMissingBadge}
        </Badge>
        {covered && entryIds.length > 0 ? (
          <span className="min-w-0 font-mono text-caption text-muted-foreground">
            {entryIds.slice(0, 3).join("、")}
          </span>
        ) : null}
      </div>
      {!covered ? (
        onMissingClick ? (
          <button
            type="button"
            data-gap-outline-question
            onClick={() => onMissingClick(item.id)}
            className={cn(
              "min-w-0 break-words rounded text-left text-caption text-muted-foreground hover:text-foreground",
              focusRing,
            )}
          >
            {question}
          </button>
        ) : (
          <p data-gap-outline-question className="min-w-0 break-words text-caption text-muted-foreground">
            {question}
          </p>
        )
      ) : null}
    </li>
  );
}

/** Read-only view of the 7-group / 21-item standard outline coverage. */
export function GapOutlineView({ coverage, onMissingClick }: GapOutlineViewProps) {
  const copy = RESEARCH_COPY.gap;
  return (
    <section
      data-gap-outline
      aria-label={copy.outlineViewTitle}
      className="grid min-w-0 gap-3 rounded-xl border bg-card p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className="text-label font-semibold">{copy.outlineViewTitle}</h3>
        <Badge variant="outline" data-gap-outline-total className="tabular-nums">
          {copy.outlineTotal(coverage.covered, coverage.total, coverage.percent)}
        </Badge>
      </div>
      <div className="grid min-w-0 gap-3">
        {coverage.groups.map((group) => (
          <div
            key={group.groupId}
            data-gap-outline-group={group.groupId}
            className="grid min-w-0 gap-1.5"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="text-label font-medium">{group.group}</span>
              <span
                data-gap-outline-group-progress
                className="text-caption tabular-nums text-muted-foreground"
              >
                {copy.outlineItemProgress(group.covered, group.total)}
              </span>
              <span
                role="presentation"
                className="ml-auto block h-1.5 w-24 overflow-hidden rounded-full bg-muted"
              >
                <span
                  data-gap-outline-group-bar
                  style={{ width: `${group.percent}%` }}
                  className="block h-full rounded-full bg-primary"
                />
              </span>
            </div>
            <ul className="grid min-w-0 gap-1">
              {group.items.map((coverageItem) => (
                <OutlineRow
                  key={coverageItem.item.id}
                  coverageItem={coverageItem}
                  onMissingClick={onMissingClick}
                />
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
