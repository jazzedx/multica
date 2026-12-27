"use client";

import { useMemo, useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import type { ReviewAction, ReviewRecord } from "./review-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const inputClass =
  "min-h-8 rounded-md border border-surface-border bg-background px-2 py-1 text-caption text-foreground";

const ACTION_FILTERS: readonly (ReviewAction | "all")[] = [
  "all",
  "accepted",
  "modified",
  "rejected",
  "marked_conflict",
  "arbitrated",
];

/** Review history: every human decision (accept / modify / reject / conflict / arbitrate). */
export function ReviewHistory({
  records,
  onLocate,
}: {
  records: readonly ReviewRecord[];
  onLocate?: (entryId: string) => void;
}) {
  const copy = RESEARCH_COPY.review;
  const [action, setAction] = useState<ReviewAction | "all">("all");
  const filtered = useMemo(
    () =>
      [...records]
        .reverse()
        .filter((record) => action === "all" || record.action === action),
    [records, action],
  );

  return (
    <section data-review-history aria-label={copy.historyTitle} className="grid min-w-0 content-start gap-2">
      <header className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className="text-title-sm font-semibold text-foreground">{copy.historyTitle}</h3>
        <select
          value={action}
          onChange={(event) => setAction(event.target.value as ReviewAction | "all")}
          aria-label={copy.historyFilterLabel}
          data-review-history-filter
          className={inputClass}
        >
          {ACTION_FILTERS.map((value) => (
            <option key={value} value={value}>
              {value === "all" ? copy.historyFilterAll : copy.actionLabels[value]}
            </option>
          ))}
        </select>
      </header>

      {filtered.length === 0 ? (
        <p data-review-history-empty className="text-caption text-muted-foreground">
          {copy.historyEmpty}
        </p>
      ) : (
        <ol className="grid min-w-0 gap-1">
          {filtered.map((record) => (
            <li
              key={record.id}
              data-review-record={record.id}
              data-review-record-action={record.action}
              className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border border-surface-border bg-background px-2.5 py-1.5 text-caption"
            >
              <span className="shrink-0 font-mono text-foreground">{record.at}</span>
              <span className="shrink-0 text-muted-foreground">{record.actor}</span>
              <Badge variant="outline" className="shrink-0">
                {copy.actionLabels[record.action] ?? record.action}
              </Badge>
              {record.decisionCode ? (
                <Badge variant="outline" data-review-decision-code className="shrink-0">
                  {copy.decisionLabels[record.decisionCode] ?? record.decisionCode}
                </Badge>
              ) : null}
              {record.entryId ? (
                onLocate ? (
                  <button
                    type="button"
                    onClick={() => onLocate(record.entryId)}
                    className={cn("shrink-0 font-mono text-primary underline underline-offset-2", focusRing)}
                  >
                    {record.entryId}
                  </button>
                ) : (
                  <span className="shrink-0 font-mono text-muted-foreground">{record.entryId}</span>
                )
              ) : null}
              {record.note ? (
                <span className="min-w-0 break-words text-muted-foreground">{record.note}</span>
              ) : null}
              {record.followUpEntryId ? (
                onLocate ? (
                  <button
                    type="button"
                    data-review-followup
                    onClick={() => onLocate(record.followUpEntryId ?? "")}
                    className={cn("shrink-0 font-mono text-primary underline underline-offset-2", focusRing)}
                  >
                    {record.followUpEntryId}
                  </button>
                ) : (
                  <span data-review-followup className="shrink-0 font-mono text-muted-foreground">
                    {record.followUpEntryId}
                  </span>
                )
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
