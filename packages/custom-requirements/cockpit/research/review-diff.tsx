"use client";

import { useState } from "react";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import { DIFF_FIELD_LABELS, type DiffLine, type ProposalDiff } from "./review-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

const COLLAPSE_LINES = 6;

function DiffRow({
  line,
  sign,
  onLocate,
}: {
  line: DiffLine;
  sign: "+" | "-";
  onLocate?: (ref: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const added = sign === "+";
  const long = line.text.length > 240 || line.text.split("\n").length > COLLAPSE_LINES;
  return (
    <li
      data-diff-line={sign}
      data-diff-field={line.field}
      className={cn(
        "grid min-w-0 grid-cols-[auto_auto_minmax(0,1fr)] items-start gap-x-1.5 rounded-md px-1.5 py-1 text-caption",
        added ? "bg-success/10 text-foreground" : "bg-destructive/10 text-foreground",
      )}
    >
      <span
        aria-hidden="true"
        className={cn("font-mono font-semibold", added ? "text-success" : "text-destructive")}
      >
        {sign}
      </span>
      <span className="shrink-0 rounded-sm bg-background/70 px-1 text-micro text-muted-foreground">
        {DIFF_FIELD_LABELS[line.field]}
      </span>
      <span className="grid min-w-0 gap-1">
        <span
          className={cn(
            "min-w-0 whitespace-pre-wrap break-words",
            long && !expanded && "line-clamp-6",
          )}
        >
          {line.text}
        </span>
        {long ? (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            className={cn("w-fit rounded-sm text-caption text-primary hover:underline", focusRing)}
          >
            {expanded ? RESEARCH_COPY.review.collapse : RESEARCH_COPY.review.expand}
          </button>
        ) : null}
        {line.evidenceRefs.length > 0 ? (
          <span className="flex min-w-0 flex-wrap items-center gap-1">
            {line.evidenceRefs.map((ref) => (
              <button
                key={ref}
                type="button"
                data-diff-evidence-ref={ref}
                aria-label={RESEARCH_COPY.review.locateRef(ref)}
                onClick={() => onLocate?.(ref)}
                className={cn(
                  "rounded-sm border border-surface-border bg-background px-1 font-mono text-micro text-primary hover:border-primary/40",
                  focusRing,
                )}
              >
                {ref}
              </button>
            ))}
          </span>
        ) : null}
      </span>
    </li>
  );
}

/**
 * Line-level diff of one change proposal: `+` rows are what the proposal would
 * add or change, `-` rows are the current page lines it would replace.
 */
export function ReviewDiff({
  diff,
  onLocate,
  removedDefaultOpen = true,
}: {
  diff: ProposalDiff;
  onLocate?: (ref: string) => void;
  /** Whether the replaced current lines start expanded. Queue passes false for progressive disclosure. */
  removedDefaultOpen?: boolean;
}) {
  const [removedOpen, setRemovedOpen] = useState(removedDefaultOpen);
  if (diff.added.length === 0 && diff.removed.length === 0) {
    return (
      <p data-review-diff-empty className="text-caption text-muted-foreground">
        {RESEARCH_COPY.review.diffEmpty}
      </p>
    );
  }
  return (
    <div data-review-diff className="grid min-w-0 gap-1.5">
      {diff.added.length > 0 ? (
        <ul aria-label={RESEARCH_COPY.review.diffAddedLabel} className="grid min-w-0 gap-1">
          {diff.added.map((line, index) => (
            <DiffRow key={`added-${line.field}-${index}`} line={line} sign="+" onLocate={onLocate} />
          ))}
        </ul>
      ) : null}
      {diff.removed.length > 0 ? (
        <div className="grid min-w-0 gap-1">
          <button
            type="button"
            aria-expanded={removedOpen}
            onClick={() => setRemovedOpen((value) => !value)}
            className={cn("w-fit rounded-sm text-caption text-muted-foreground hover:underline", focusRing)}
          >
            {removedOpen ? RESEARCH_COPY.review.diffRemovedHide : RESEARCH_COPY.review.diffRemovedShow}
          </button>
          {removedOpen ? (
            <ul data-review-diff-removed className="grid min-w-0 gap-1">
              {diff.removed.map((line, index) => (
                <DiffRow key={`removed-${line.field}-${index}`} line={line} sign="-" onLocate={onLocate} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
