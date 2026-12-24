"use client";

import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import type { EntryChangeInfo, ProjectKnowledgeBase } from "./model";
import {
  buildKnowledgeIndex,
  pageState,
  parseEntryEvidence,
  type PageRef,
} from "./knowledge-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Six-category index of every knowledge page in the current project. */
export function KnowledgeIndex({
  catalog,
  changes,
  onSelectPage,
}: {
  catalog: ProjectKnowledgeBase;
  changes: Readonly<Record<string, EntryChangeInfo>>;
  onSelectPage: (entryId: string) => void;
}) {
  const sections = buildKnowledgeIndex(catalog);
  return (
    <section aria-label={RESEARCH_COPY.knowledge.indexTitle} className="grid min-w-0 gap-3">
      <h2 className="text-body font-semibold text-foreground">{RESEARCH_COPY.knowledge.indexTitle}</h2>
      {sections.map((section) => (
        <section
          key={section.categoryKey}
          data-index-category={section.categoryKey}
          className="grid min-w-0 gap-2 rounded-xl border border-surface-border bg-background p-3"
        >
          <h3 className="flex items-center gap-2 text-label font-medium text-foreground">
            <span>{section.categoryTitle}</span>
            <span className="tabular-nums text-caption text-muted-foreground">{section.pages.length}</span>
          </h3>
          {section.pages.length === 0 ? (
            <p className="text-caption text-muted-foreground">{RESEARCH_COPY.knowledge.indexEmptyCategory}</p>
          ) : (
            <table className="w-full min-w-0 table-fixed border-collapse text-caption">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="w-auto truncate py-1 pr-2 font-medium">{RESEARCH_COPY.knowledge.indexColumnTitle}</th>
                  <th className="w-20 py-1 pr-2 font-medium">{RESEARCH_COPY.knowledge.indexColumnState}</th>
                  <th className="w-40 py-1 pr-2 font-medium">{RESEARCH_COPY.knowledge.indexColumnUpdated}</th>
                  <th className="w-20 py-1 font-medium">{RESEARCH_COPY.knowledge.indexColumnEvidence}</th>
                </tr>
              </thead>
              <tbody>
                {section.pages.map((page: PageRef) => {
                  const evidence = parseEntryEvidence(page.entry);
                  const hasEvidence = evidence.refs.length > 0 || evidence.materialFallback.length > 0;
                  return (
                    <tr key={page.id} className="border-t border-surface-border">
                      <td className="min-w-0 truncate py-1 pr-2">
                        <button
                          type="button"
                          onClick={() => onSelectPage(page.id)}
                          className={cn("min-w-0 truncate text-left font-medium text-primary underline-offset-2 hover:underline", focusRing)}
                        >
                          {page.title}
                        </button>
                      </td>
                      <td className="py-1 pr-2">{pageState(page.entry, changes[page.id] ?? null)}</td>
                      <td className="truncate py-1 pr-2 font-mono text-muted-foreground">
                        {page.entry.updatedAt?.trim() || RESEARCH_COPY.knowledge.indexEmptyValue}
                      </td>
                      <td className="py-1">
                        {hasEvidence ? RESEARCH_COPY.knowledge.indexHasEvidence : RESEARCH_COPY.knowledge.indexNoEvidence}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      ))}
    </section>
  );
}
