"use client";

import { useMemo, useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import type { EntryChangeInfo, ProjectKnowledgeBase } from "./model";
import {
  filterKnowledgePages,
  KNOWLEDGE_PAGE_STATES,
  KNOWLEDGE_SECONDARY_TYPES,
  FLOW_STAGES,
  pageState,
  type KnowledgePageFilter,
  type KnowledgePageState,
  type PageRef,
} from "./knowledge-model";
import { KnowledgeStateBadge } from "./knowledge-page";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const inputClass =
  "min-w-0 rounded-md border border-surface-border bg-background px-2 py-1 text-caption text-foreground";
const PAGE_STATES: readonly KnowledgePageState[] = KNOWLEDGE_PAGE_STATES;

export type KnowledgeViewKey = "pages" | "index" | "lint" | "review" | "conflict";

/**
 * Knowledge-area view switch: pages, index, quality hints, the review queue
 * (with its pending badge) and conflict arbitration (with its conflict badge).
 */
export function KnowledgeViewSwitch({
  view,
  onSwitchView,
  pendingCount = 0,
  conflictCount = 0,
}: {
  view: KnowledgeViewKey;
  onSwitchView: (view: KnowledgeViewKey) => void;
  pendingCount?: number;
  conflictCount?: number;
}) {
  const items: readonly [KnowledgeViewKey, string][] = [
    ["pages", RESEARCH_COPY.knowledge.viewPages],
    ["index", RESEARCH_COPY.knowledge.viewIndex],
    ["lint", RESEARCH_COPY.knowledge.viewLint],
    ["review", `${RESEARCH_COPY.review.viewReview} ${pendingCount}`],
    ["conflict", `${RESEARCH_COPY.review.viewConflict} ${conflictCount}`],
  ];
  return (
    <div
      role="group"
      aria-label={RESEARCH_COPY.knowledge.viewSwitchLabel}
      className="inline-flex w-fit max-w-full flex-wrap items-center gap-0.5 rounded-lg bg-muted/60 p-0.5"
    >
      {items.map(([key, label]) => (
        <button
          key={key}
          type="button"
          data-knowledge-view={key}
          aria-pressed={view === key}
          onClick={() => onSwitchView(key)}
          className={cn(
            "rounded-md px-2 py-1 text-caption transition-colors duration-150 motion-reduce:transition-none",
            view === key
              ? "bg-background font-medium text-foreground shadow-[var(--surface-shadow)]"
              : "text-muted-foreground",
            focusRing,
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
/** Flat list of every accepted 二级类型 across the six categories. */
const SECONDARY_TYPE_OPTIONS: readonly string[] = [
  ...new Set(Object.values(KNOWLEDGE_SECONDARY_TYPES).flat()),
];

/**
 * Six-category knowledge directory with search and type/state filters.
 * Business-process pages are grouped into AS-IS / TO-BE / unlabeled.
 */
export function KnowledgeDirectory({
  catalog,
  pages,
  changes,
  selectedEntryId,
  onSelectPage,
}: {
  catalog: ProjectKnowledgeBase;
  pages: readonly PageRef[];
  changes: Readonly<Record<string, EntryChangeInfo>>;
  selectedEntryId: string | null;
  onSelectPage: (entryId: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [categoryKey, setCategoryKey] = useState("");
  const [secondaryType, setSecondaryType] = useState("");
  const [flowStage, setFlowStage] = useState("");
  const [state, setState] = useState<KnowledgePageState | "">("");
  const filter: KnowledgePageFilter = { search, categoryKey, secondaryType, flowStage, state };
  const filtered = useMemo(
    () => filterKnowledgePages(pages, filter, changes),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pages, changes, search, categoryKey, secondaryType, flowStage, state],
  );
  const hasFilter = Boolean(search.trim() || categoryKey || secondaryType || flowStage || state);
  const clear = () => {
    setSearch("");
    setCategoryKey("");
    setSecondaryType("");
    setFlowStage("");
    setState("");
  };
  const row = (page: PageRef) => {
    const pageChange = changes[page.id] ?? null;
    const pageStateValue = pageState(page.entry, pageChange);
    return (
      <li key={page.id}>
        <button
          type="button"
          data-directory-page={page.id}
          aria-current={selectedEntryId === page.id ? "true" : undefined}
          onClick={() => onSelectPage(page.id)}
          className={cn(
            "flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1 text-left text-caption transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
            selectedEntryId === page.id && "bg-primary/10 font-medium text-primary",
            focusRing,
          )}
        >
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="shrink-0 font-mono text-muted-foreground">{page.id}</span>
            <span className="min-w-0 flex-1 truncate">{page.title}</span>
          </span>
          <span className="flex flex-wrap items-center gap-1">
            {(page.entry.secondaryType ?? "").trim() ? (
              <Badge variant="outline" className="shrink-0" data-directory-secondary={page.entry.secondaryType}>
                {page.entry.secondaryType}
              </Badge>
            ) : null}
            <KnowledgeStateBadge state={pageStateValue} />
          </span>
        </button>
      </li>
    );
  };

  return (
    <nav aria-label={RESEARCH_COPY.knowledge.directoryLabel} className="grid min-w-0 gap-2 rounded-xl border border-surface-border bg-background p-2.5">
      <div className="grid min-w-0 grid-cols-2 gap-1.5" role="group" aria-label={RESEARCH_COPY.knowledge.filterLabel}>
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          aria-label={RESEARCH_COPY.knowledge.filterSearchPlaceholder}
          placeholder={RESEARCH_COPY.knowledge.filterSearchPlaceholder}
          className={cn(inputClass, "col-span-2 w-full")}
        />
        <select
          value={categoryKey}
          onChange={(event) => setCategoryKey(event.target.value)}
          aria-label={RESEARCH_COPY.knowledge.filterCategoryAll}
          className={cn(inputClass, "min-w-0 w-full")}
        >
          <option value="">{RESEARCH_COPY.knowledge.filterCategoryAll}</option>
          {catalog.knowledge.map((category) => (
            <option key={category.key} value={category.key}>
              {category.title}
            </option>
          ))}
        </select>
        <select
          value={secondaryType}
          onChange={(event) => setSecondaryType(event.target.value)}
          aria-label={RESEARCH_COPY.knowledge.filterSecondaryAll}
          className={cn(inputClass, "min-w-0 w-full")}
        >
          <option value="">{RESEARCH_COPY.knowledge.filterSecondaryAll}</option>
          {SECONDARY_TYPE_OPTIONS.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
        <select
          value={flowStage}
          onChange={(event) => setFlowStage(event.target.value)}
          aria-label={RESEARCH_COPY.knowledge.filterFlowAll}
          className={cn(inputClass, "min-w-0 w-full")}
        >
          <option value="">{RESEARCH_COPY.knowledge.filterFlowAll}</option>
          {FLOW_STAGES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
        <select
          value={state}
          onChange={(event) => setState(event.target.value as KnowledgePageState | "")}
          aria-label={RESEARCH_COPY.knowledge.filterStateAll}
          className={cn(inputClass, "min-w-0 w-full")}
        >
          <option value="">{RESEARCH_COPY.knowledge.filterStateAll}</option>
          {PAGE_STATES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
        {hasFilter ? (
          <Button type="button" size="xs" variant="outline" onClick={clear}>
            {RESEARCH_COPY.knowledge.filterClear}
          </Button>
        ) : null}
      </div>

      {hasFilter && filtered.length === 0 ? (
        <p className="p-2 text-caption text-muted-foreground">{RESEARCH_COPY.knowledge.filterEmpty}</p>
      ) : (
        <div className="grid min-w-0 gap-2">
          {catalog.knowledge.map((category) => {
            const categoryPages = filtered.filter((page) => page.categoryKey === category.key);
            if (hasFilter && categoryPages.length === 0) return null;
            const groups =
              category.key === "business_process"
                ? [
                    { key: "AS-IS", title: RESEARCH_COPY.knowledge.flowStage["AS-IS"], pages: categoryPages.filter((p) => (p.entry.flowStage ?? "").toUpperCase() === "AS-IS") },
                    { key: "TO-BE", title: RESEARCH_COPY.knowledge.flowStage["TO-BE"], pages: categoryPages.filter((p) => (p.entry.flowStage ?? "").toUpperCase() === "TO-BE") },
                    { key: "", title: RESEARCH_COPY.knowledge.flowStage.unset, pages: categoryPages.filter((p) => !["AS-IS", "TO-BE"].includes((p.entry.flowStage ?? "").toUpperCase())) },
                  ].filter((group) => group.pages.length > 0 || (!hasFilter && group.key !== ""))
                : [{ key: category.key, title: "", pages: categoryPages }];
            return (
              <div key={category.key} data-directory-category={category.key} className="grid min-w-0 gap-1">
                <h3 className="flex items-center gap-1.5 text-caption font-medium text-foreground">
                  <span>{category.title}</span>
                  <span className="tabular-nums text-muted-foreground">{categoryPages.length}</span>
                </h3>
                {categoryPages.length === 0 ? (
                  <p className="px-2 text-caption text-muted-foreground">{RESEARCH_COPY.knowledge.indexEmptyCategory}</p>
                ) : (
                  groups.map((group) => (
                    <div key={group.key || "unset"} className="grid min-w-0 gap-0.5">
                      {group.title ? (
                        <h4 className="px-2 text-caption text-muted-foreground">{group.title}</h4>
                      ) : null}
                      <ul className="grid min-w-0 gap-0.5">{group.pages.map(row)}</ul>
                    </div>
                  ))
                )}
              </div>
            );
          })}
        </div>
      )}
    </nav>
  );
}
