"use client";

import { Fragment } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import { missingGapQuestion, type OutlineCoverage, type OutlineItemCoverage } from "./gap-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

export interface GapOutlineViewProps {
  coverage: OutlineCoverage;
  onMissingClick?: (itemId: string) => void;
  /** Shared gap selection for uncovered outline items (MULT-269). */
  selected?: ReadonlySet<string>;
  onToggleGap?: (gapId: string, checked: boolean) => void;
  onOpenEntry?: (entryId: string) => void;
}

function OutlineRow({
  coverageItem,
  onMissingClick,
  selected,
  onToggleGap,
  onOpenEntry,
}: {
  coverageItem: OutlineItemCoverage;
  onMissingClick?: (itemId: string) => void;
  selected?: ReadonlySet<string>;
  onToggleGap?: (gapId: string, checked: boolean) => void;
  onOpenEntry?: (entryId: string) => void;
}) {
  const copy = RESEARCH_COPY.gap;
  const { item, covered, entryIds, entryRefs } = coverageItem;
  const question = missingGapQuestion(item);
  const gapId = `GAP-M-${item.id}`;
  const checkboxId = `outline-check-${item.id}`;
  const refs =
    entryRefs && entryRefs.length > 0
      ? entryRefs
      : entryIds.map((id) => ({ id, title: id }));
  return (
    <li
      data-gap-outline-item={item.id}
      data-outline-item={item.id}
      data-covered={covered ? "true" : "false"}
      data-outline-covered={covered ? "true" : "false"}
      className={cn(
        "grid min-w-0 gap-1 rounded-md border px-2 py-1.5",
        covered ? "border-surface-border bg-background" : "border-warning/40 bg-warning/5",
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        {!covered && onToggleGap ? (
          <Checkbox
            id={checkboxId}
            data-outline-check={item.id}
            checked={selected?.has(gapId) ?? false}
            onCheckedChange={(checked) => onToggleGap(gapId, checked === true)}
            aria-label={item.title}
            className="mt-0.5"
          />
        ) : (
          <div className="mt-0.5 w-4 shrink-0" aria-hidden="true" />
        )}
        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="min-w-0 break-words text-caption font-medium text-foreground">
              {covered ? (
                item.title
              ) : (
                <label htmlFor={checkboxId} className="min-w-0 break-words">
                  {item.title}
                </label>
              )}
            </span>
            <Badge
              variant={covered ? "secondary" : "outline"}
              data-gap-outline-status
              className={cn(covered ? "text-muted-foreground" : "border-warning/50 text-foreground")}
            >
              {covered ? copy.outlineCoveredBadge : copy.outlineMissingBadge}
            </Badge>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-1 text-caption text-muted-foreground">
            <span>{copy.outlineBasisLabel}</span>
            {covered && refs.length > 0 ? (
              refs.map((ref, index) => (
                <Fragment key={ref.id}>
                  {index > 0 ? <span>{copy.listSeparator}</span> : null}
                  {onOpenEntry ? (
                    <button
                      type="button"
                      data-outline-entry={ref.id}
                      onClick={() => onOpenEntry(ref.id)}
                      className={cn(
                        "min-w-0 break-words rounded px-1 text-left text-primary underline-offset-2 hover:underline",
                        focusRing,
                      )}
                    >
                      {ref.title}
                    </button>
                  ) : (
                    <span data-outline-entry={ref.id} className="min-w-0 break-words">
                      {ref.title}
                    </span>
                  )}
                </Fragment>
              ))
            ) : (
              <span>{copy.outlineNoMaterial}</span>
            )}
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
              <p
                data-gap-outline-question
                className="min-w-0 break-words text-caption text-muted-foreground"
              >
                {question}
              </p>
            )
          ) : null}
        </div>
      </div>
    </li>
  );
}

/** 7-group / 21-item standard outline coverage: read-only evidence plus missing-item selection. */
export function GapOutlineView({
  coverage,
  onMissingClick,
  selected,
  onToggleGap,
  onOpenEntry,
}: GapOutlineViewProps) {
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
            data-outline-group={group.groupId}
            className="grid min-w-0 gap-1.5"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h3 className="text-label font-medium">{group.group}</h3>
              <span
                data-gap-outline-group-progress
                data-outline-group-coverage
                className="text-caption tabular-nums text-muted-foreground"
              >
                {copy.outlineGroupHeader(group.covered, group.total, group.percent)}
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
                  selected={selected}
                  onToggleGap={onToggleGap}
                  onOpenEntry={onOpenEntry}
                />
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
