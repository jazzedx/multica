"use client";

import * as React from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@multica/ui/components/ui/sheet";
import { ChevronRight, LayoutGrid, Network } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import { KnowledgeViewSwitch, type KnowledgeViewKey } from "./knowledge-directory";
import type { KnowledgeBaseMaterial } from "./model";
import {
  KNOWLEDGE_STATUS_FILTERS,
  type KnowledgeChangeFacet,
  type KnowledgeStatusFilter,
} from "./knowledge-model";

export type KnowledgeCanvasView = "cards" | "graph";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const viewButtonClass =
  "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-caption transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none hover:text-foreground";
const viewButtonActive = "bg-background font-medium text-foreground shadow-sm";
const filterPillClass =
  "rounded-md px-2.5 py-1 text-caption transition-colors duration-150 motion-reduce:transition-none hover:text-foreground";
const filterPillActive = "bg-surface font-medium text-foreground shadow-sm";

const WIDE_QUERY = "(min-width: 1440px)";

/** True at 1440px and wider; jsdom (no matchMedia) defaults to the wide layout. */
export function useIsWideKnowledge(): boolean {
  return React.useSyncExternalStore(
    (onChange) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return () => {};
      }
      const mql = window.matchMedia(WIDE_QUERY);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    () => (typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(WIDE_QUERY).matches
      : true),
    () => true,
  );
}

export interface CanvasHeaderProps {
  domainTitle: string;
  focusMaterial: KnowledgeBaseMaterial | null;
  focusLinkedCount: number;
  view: KnowledgeCanvasView;
  onView: (view: KnowledgeCanvasView) => void;
  /** Canvas view switch, top actions and the status filter only belong to the pages view. */
  showCanvasChrome?: boolean;
  topActions: React.ReactNode;
  statusFilter: KnowledgeStatusFilter;
  statusCounts: Record<KnowledgeStatusFilter, number>;
  onStatusFilter: (filter: KnowledgeStatusFilter) => void;
  changeFilter: KnowledgeChangeFacet;
  changeCounts: Record<KnowledgeChangeFacet, number>;
  onChangeFilter: (filter: KnowledgeChangeFacet) => void;
  diffEnabled: boolean;
  changedCount: number;
  hasMaterials: boolean;
  /** Rendered between the breadcrumb row and the status-filter row (the knowledge view switch). */
  middle?: React.ReactNode;
  /** Rendered in the breadcrumb row right before the canvas view switch (e.g. the directory toggle). */
  leadingActions?: React.ReactNode;
}

/**
 * Breadcrumb row + optional canvas view switch / top actions + optional status
 * filter row. Shared by the generic StructuredCanvas and the knowledge nav.
 */
export function CanvasHeader({
  domainTitle,
  focusMaterial,
  focusLinkedCount,
  view,
  onView,
  showCanvasChrome = true,
  topActions,
  statusFilter,
  statusCounts,
  onStatusFilter,
  changeFilter,
  changeCounts,
  onChangeFilter,
  diffEnabled,
  changedCount,
  hasMaterials,
  middle,
  leadingActions,
}: CanvasHeaderProps) {
  const statusFilters = KNOWLEDGE_STATUS_FILTERS.map((key) => ({
    key,
    label: RESEARCH_COPY.knowledge.statusFilter[key],
  }));
  const changeFilters: { key: KnowledgeChangeFacet; label: string }[] = [
    { key: "all", label: RESEARCH_COPY.knowledge.changeFilter.all },
    { key: "added", label: RESEARCH_COPY.knowledge.changeFilter.added },
    { key: "revised", label: RESEARCH_COPY.knowledge.changeFilter.revised },
  ];
  const filterLabel = (label: string, count: number) => `${label}（${count}）`;
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
        <nav
          aria-label={RESEARCH_COPY.overviewTitle}
          className="flex min-w-0 items-center gap-1 text-caption text-muted-foreground"
        >
          <span className="shrink-0">{RESEARCH_COPY.canvasAll}</span>
          <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate font-medium text-foreground">{domainTitle}</span>
          {focusMaterial ? (
            <Badge variant="secondary" className="shrink-0">
              {RESEARCH_COPY.navEntryCount(focusLinkedCount)}
            </Badge>
          ) : null}
        </nav>
        {showCanvasChrome ? (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
            {leadingActions}
            <div
              role="group"
              aria-label={RESEARCH_COPY.viewSwitchLabel}
              className="flex max-w-full flex-wrap items-center gap-1 rounded-lg bg-muted/60 p-1"
            >
              <button
                type="button"
                aria-pressed={view === "cards"}
                onClick={() => onView("cards")}
                className={cn(viewButtonClass, view === "cards" && viewButtonActive)}
              >
                <LayoutGrid className="size-3.5" aria-hidden="true" />
                {RESEARCH_COPY.viewCards}
              </button>
              <button
                type="button"
                aria-pressed={view === "graph"}
                onClick={() => onView("graph")}
                className={cn(viewButtonClass, view === "graph" && viewButtonActive)}
              >
                <Network className="size-3.5" aria-hidden="true" />
                {RESEARCH_COPY.viewGraph}
              </button>
            </div>
            {topActions}
          </div>
        ) : null}
      </div>
      {middle}
      {showCanvasChrome ? (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          {diffEnabled ? (
            <Badge variant="secondary" className="shrink-0">
              {RESEARCH_COPY.diffChangedCount(changedCount)}
            </Badge>
          ) : null}
          {hasMaterials ? (
            <>
              <div
                role="group"
                aria-label={RESEARCH_COPY.knowledge.filterStatusGroupLabel}
                className="inline-flex flex-wrap items-center gap-0.5 rounded-lg bg-muted/50 p-0.5"
              >
                <span className="px-1.5 text-caption text-muted-foreground">
                  {RESEARCH_COPY.knowledge.filterStatusGroupLabel}
                </span>
                {statusFilters.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    data-filter-group="status"
                    data-filter={item.key}
                    aria-label={filterLabel(item.label, statusCounts[item.key])}
                    aria-pressed={statusFilter === item.key}
                    onClick={() => onStatusFilter(item.key)}
                    className={cn(
                      filterPillClass,
                      focusRing,
                      statusFilter === item.key ? filterPillActive : "text-muted-foreground",
                    )}
                  >
                    {item.label}
                    <span className="ml-1 tabular-nums opacity-70">{statusCounts[item.key]}</span>
                  </button>
                ))}
              </div>
              <div
                role="group"
                aria-label={RESEARCH_COPY.knowledge.filterChangeGroupLabel}
                className="inline-flex flex-wrap items-center gap-0.5 rounded-lg bg-muted/50 p-0.5"
              >
                <span className="px-1.5 text-caption text-muted-foreground">
                  {RESEARCH_COPY.knowledge.filterChangeGroupLabel}
                </span>
                {changeFilters.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    data-filter-group="change"
                    data-filter={item.key}
                    aria-label={filterLabel(item.label, changeCounts[item.key])}
                    aria-pressed={changeFilter === item.key}
                    onClick={() => onChangeFilter(item.key)}
                    className={cn(
                      filterPillClass,
                      focusRing,
                      changeFilter === item.key ? filterPillActive : "text-muted-foreground",
                    )}
                  >
                    {item.label}
                    <span className="ml-1 tabular-nums opacity-70">{changeCounts[item.key]}</span>
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export interface KnowledgeNavProps {
  // View switch (shared by all five views)
  view: KnowledgeViewKey;
  onSwitchView: (view: KnowledgeViewKey) => void;
  pendingCount: number;
  conflictCount: number;
  // Breadcrumb (shown in all five views)
  domainTitle: string;
  focusMaterial: KnowledgeBaseMaterial | null;
  focusLinkedCount: number;
  // Canvas view switch and top actions (pages view only)
  canvasView: KnowledgeCanvasView;
  onCanvasView: (view: KnowledgeCanvasView) => void;
  topActions: React.ReactNode;
  showCanvasChrome: boolean;
  // Status / AI change filters (pages view only)
  statusFilter: KnowledgeStatusFilter;
  statusCounts: Record<KnowledgeStatusFilter, number>;
  onStatusFilter: (filter: KnowledgeStatusFilter) => void;
  changeFilter: KnowledgeChangeFacet;
  changeCounts: Record<KnowledgeChangeFacet, number>;
  onChangeFilter: (filter: KnowledgeChangeFacet) => void;
  diffEnabled: boolean;
  changedCount: number;
  hasEntries: boolean;
  /** Latest extraction batch proposal count; omitted when no batch is active. */
  currentExtractionCount?: number;
  onOpenCurrentExtraction?: () => void;
  // Directory: single instance created by the parent
  directory: React.ReactNode;
  isWide: boolean;
  dirOpen: boolean;
  onDirOpenChange: (open: boolean) => void;
  /** MULT-251: optional refinement notice rendered between the toolbar and the content. */
  refinementNotice?: React.ReactNode;
  /** Content area: the structured list (pages) or the active knowledge view. */
  children?: React.ReactNode;
}

/**
 * Fixed knowledge navigation layer: a single toolbar (breadcrumb, five-view
 * switch, canvas switch/actions, status filter) above a 232px directory column
 * (>=1440px) or a directory drawer (<1440px) next to the main list.
 */
export function KnowledgeNav({
  view,
  onSwitchView,
  pendingCount,
  conflictCount,
  domainTitle,
  focusMaterial,
  focusLinkedCount,
  canvasView,
  onCanvasView,
  topActions,
  showCanvasChrome,
  statusFilter,
  statusCounts,
  onStatusFilter,
  changeFilter,
  changeCounts,
  onChangeFilter,
  diffEnabled,
  changedCount,
  hasEntries,
  currentExtractionCount,
  onOpenCurrentExtraction,
  directory,
  isWide,
  dirOpen,
  onDirOpenChange,
  refinementNotice,
  children,
}: KnowledgeNavProps) {
  return (
    <div
      data-knowledge-main
      className="flex min-h-0 min-w-0 flex-col gap-2 overflow-hidden"
    >
      <div data-knowledge-nav className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <header data-knowledge-toolbar className="flex shrink-0 flex-col gap-1.5">
          <CanvasHeader
            domainTitle={domainTitle}
            focusMaterial={focusMaterial}
            focusLinkedCount={focusLinkedCount}
            view={canvasView}
            onView={onCanvasView}
            showCanvasChrome={showCanvasChrome}
            topActions={topActions}
            leadingActions={
              !isWide ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-dir-toggle
                  aria-expanded={dirOpen}
                  onClick={() => onDirOpenChange(!dirOpen)}
                >
                  {RESEARCH_COPY.knowledge.dirToggle}
                </Button>
              ) : null
            }
            statusFilter={statusFilter}
            statusCounts={statusCounts}
            onStatusFilter={onStatusFilter}
            changeFilter={changeFilter}
            changeCounts={changeCounts}
            onChangeFilter={onChangeFilter}
            diffEnabled={diffEnabled}
            changedCount={changedCount}
            hasMaterials={hasEntries}
            middle={
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <KnowledgeViewSwitch
                  view={view}
                  onSwitchView={onSwitchView}
                  pendingCount={pendingCount}
                  conflictCount={conflictCount}
                />
                {typeof currentExtractionCount === "number" ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-knowledge-extraction-hint
                    aria-pressed={view === "review"}
                    onClick={onOpenCurrentExtraction}
                  >
                    {RESEARCH_COPY.review.knowledgeExtractionHint(currentExtractionCount)}
                  </Button>
                ) : null}
              </div>
            }
          />
        </header>
        {refinementNotice}
        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 gap-3 min-[1440px]:grid-cols-[232px_minmax(0,1fr)]">
          {isWide ? (
            <div
              data-knowledge-directory-col
              className="hidden min-h-0 min-w-0 overflow-y-auto pr-0.5 min-[1440px]:block"
            >
              {directory}
            </div>
          ) : null}
          <div data-knowledge-content className="min-h-0 min-w-0 overflow-hidden">
            {children}
          </div>
        </div>
      </div>
      {!isWide ? (
        <Sheet open={dirOpen} onOpenChange={onDirOpenChange}>
          <SheetContent
            side="left"
            data-dir-drawer
            className="w-[264px] sm:max-w-[264px]"
          >
            <SheetHeader>
              <SheetTitle>{RESEARCH_COPY.knowledge.dirDrawerTitle}</SheetTitle>
            </SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{directory}</div>
          </SheetContent>
        </Sheet>
      ) : null}
    </div>
  );
}
