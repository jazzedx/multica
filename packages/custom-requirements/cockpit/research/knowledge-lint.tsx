"use client";

import { Button } from "@multica/ui/components/ui/button";
import { RESEARCH_COPY } from "./copy";
import type { KnowledgeBaseChanges, ProjectKnowledgeBase } from "./model";
import {
  computeKnowledgeLint,
  type KnowledgeLintResult,
  type LintItem,
} from "./knowledge-model";

export type KnowledgeLintGroup = keyof KnowledgeLintResult;

const GROUP_LABELS: Record<KnowledgeLintGroup, string> = {
  noEvidence: RESEARCH_COPY.knowledge.lintNoEvidence,
  conflict: RESEARCH_COPY.knowledge.lintConflict,
  orphan: RESEARCH_COPY.knowledge.lintOrphan,
  stale: RESEARCH_COPY.knowledge.lintStale,
};

const GROUP_ORDER: KnowledgeLintGroup[] = ["noEvidence", "conflict", "orphan", "stale"];

/** Four-rule quality panel: no-evidence, conflict, orphan and stale pages. */
export function KnowledgeLint({
  catalog,
  changes,
  now,
  onSelectPage,
  onFocusEvidence,
  onFocusConflict,
}: {
  catalog: ProjectKnowledgeBase;
  changes: KnowledgeBaseChanges | null;
  now?: Date;
  onSelectPage: (entryId: string) => void;
  onFocusEvidence?: (entryId: string) => void;
  onFocusConflict?: (entryId: string) => void;
}) {
  const result = computeKnowledgeLint(catalog, changes, now ?? new Date());
  const total = GROUP_ORDER.reduce((count, group) => count + result[group].length, 0);
  const handleClick = (group: KnowledgeLintGroup, item: LintItem) => {
    onSelectPage(item.entryId);
    if (group === "noEvidence") onFocusEvidence?.(item.entryId);
    if (group === "conflict") onFocusConflict?.(item.entryId);
  };
  const detailFor = (group: KnowledgeLintGroup, item: LintItem) => {
    if (group === "stale" && typeof item.days === "number") {
      return `${item.categoryTitle} · ${RESEARCH_COPY.knowledge.lintStaleDays(item.days)}`;
    }
    return item.categoryTitle;
  };
  return (
    <section aria-label={RESEARCH_COPY.knowledge.lintTitle} className="grid min-w-0 gap-3">
      <h2 className="text-body font-semibold text-foreground">{RESEARCH_COPY.knowledge.lintTitle}</h2>
      {total === 0 ? (
        <p className="rounded-xl border border-dashed border-surface-border p-4 text-center text-caption text-muted-foreground">
          {RESEARCH_COPY.knowledge.lintEmpty}
        </p>
      ) : (
        GROUP_ORDER.map((group) => (
          <section
            key={group}
            data-lint-group={group}
            className="grid min-w-0 gap-2 rounded-xl border border-surface-border bg-background p-3"
          >
            <h3 className="flex items-center gap-2 text-label font-medium text-foreground">
              <span>{GROUP_LABELS[group]}</span>
              <span className="tabular-nums text-caption text-muted-foreground">{result[group].length}</span>
            </h3>
            {result[group].length === 0 ? null : (
              <ul className="grid gap-1">
                {result[group].map((item) => (
                  <li key={`${group}-${item.entryId}`} className="min-w-0">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      aria-label={RESEARCH_COPY.knowledge.lintJumpLabel(item.title)}
                      onClick={() => handleClick(group, item)}
                    >
                      <span className="font-mono">{item.entryId}</span>
                      <span className="truncate">{item.title}</span>
                    </Button>
                    <span className="ml-2 text-caption text-muted-foreground">{detailFor(group, item)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))
      )}
    </section>
  );
}
