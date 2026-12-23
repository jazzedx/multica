"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AlertCircle, LoaderCircle, Search, X } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { DOCS_COPY } from "./copy";
import {
  groupSearchResults,
  searchDocsIndex,
  type DocsSearchIndex,
  type DocsSearchResult,
  type DocsSearchTypeFilter,
} from "./search-model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

export interface GlobalSearchDialogProps {
  open: boolean;
  index: DocsSearchIndex | null;
  catalogLoading: boolean;
  catalogError: boolean;
  catalogErrorText: string;
  onRetryCatalog: () => void;
  detailsLoading: boolean;
  detailsFailedCount: number;
  onRetryDetails: () => void;
  onClose: () => void;
  onOpenResult: (result: DocsSearchResult) => void;
}

const TYPE_FILTERS: readonly DocsSearchTypeFilter[] = ["all", "artifact", "section", "rule"];

export function GlobalSearchDialog({
  open,
  index,
  catalogLoading,
  catalogError,
  catalogErrorText,
  onRetryCatalog,
  detailsLoading,
  detailsFailedCount,
  onRetryDetails,
  onClose,
  onOpenResult,
}: GlobalSearchDialogProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<DocsSearchTypeFilter>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    triggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    setFilter("all");
    setActiveIndex(0);
    inputRef.current?.focus();
    return () => {
      const trigger = triggerRef.current;
      triggerRef.current = null;
      if (!trigger) return;
      queueMicrotask(() => {
        if (trigger.isConnected) trigger.focus();
      });
    };
  }, [open]);

  const results = useMemo(
    () => (index ? searchDocsIndex(index, query, filter) : []),
    [index, query, filter],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query, filter]);

  if (!open) return null;

  const loading = catalogLoading || (!index && !catalogError);
  const trimmedQuery = query.trim();
  const grouped = groupSearchResults(results);
  const partial = Boolean(index?.partial) || detailsFailedCount > 0;

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      const dialog = event.currentTarget;
      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => !element.hasAttribute("hidden") && !element.closest("[hidden]"));
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (results.length > 0) {
        setActiveIndex((current) => (current + 1) % results.length);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length > 0) {
        setActiveIndex((current) => (current - 1 + results.length) % results.length);
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const selected = results[activeIndex];
      if (selected) {
        onOpenResult(selected);
        onClose();
      }
    }
  };

  return (
    <div
      data-global-search-backdrop
      className="fixed inset-0 z-50 flex items-start justify-center bg-foreground/25 px-3 pt-[10vh]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={DOCS_COPY.shell.searchDialogLabel}
        data-global-search-dialog
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[75vh] w-full max-w-2xl min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-foreground shadow-xl"
      >
        <div className="flex min-w-0 items-center gap-2 border-b px-3 py-2.5">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            data-global-search-input
            aria-label={DOCS_COPY.shell.searchInputLabel}
            value={query}
            placeholder={DOCS_COPY.shell.searchPlaceholder}
            onChange={(event) => setQuery(event.target.value)}
            className={cn(
              "min-w-0 flex-1 bg-transparent text-label text-foreground placeholder:text-muted-foreground",
              focusRing(),
            )}
          />
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-global-search-close
            aria-label={DOCS_COPY.shell.searchClose}
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </Button>
        </div>

        <div
          role="group"
          aria-label={DOCS_COPY.shell.searchTypeFilterLabel}
          className="flex min-w-0 flex-wrap items-center gap-1.5 border-b px-3 py-2"
        >
          {TYPE_FILTERS.map((entry) => {
            const active = filter === entry;
            return (
              <button
                key={entry}
                type="button"
                data-search-filter={entry}
                aria-pressed={active}
                onClick={() => setFilter(entry)}
                className={cn(
                  "rounded-md border px-2 py-0.5 text-caption transition-colors duration-150",
                  "hover:bg-muted/40",
                  focusRing(),
                  "motion-reduce:transition-none",
                  active
                    ? "border-primary/40 bg-primary/5 font-medium text-foreground"
                    : "border-transparent bg-background text-muted-foreground",
                )}
              >
                {DOCS_COPY.shell.searchFilters[entry]}
              </button>
            );
          })}
          {trimmedQuery && index && !loading && !catalogError ? (
            <span data-search-count className="ml-auto text-caption text-muted-foreground">
              {DOCS_COPY.shell.searchResultCount(results.length)}
            </span>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {loading ? (
            <p
              role="status"
              data-search-state="loading"
              className="flex items-center gap-1.5 px-1 py-3 text-caption text-muted-foreground"
            >
              <LoaderCircle
                className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              {DOCS_COPY.shell.searchLoading}
            </p>
          ) : catalogError ? (
            <div
              role="alert"
              data-search-state="error"
              className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive"
            >
              <p className="flex min-w-0 flex-1 items-start gap-1.5">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">
                  {`${DOCS_COPY.shell.searchFailed}${catalogErrorText}`}
                </span>
              </p>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-search-retry-catalog
                onClick={onRetryCatalog}
              >
                {DOCS_COPY.shell.searchRetry}
              </Button>
            </div>
          ) : !trimmedQuery ? (
            <div
              data-search-empty="empty-query"
              className="grid justify-items-center gap-1 rounded-lg border border-dashed px-4 py-6 text-center"
            >
              <p className="text-label font-medium text-foreground">
                {DOCS_COPY.shell.searchEmptyQueryTitle}
              </p>
              <p className="text-caption text-muted-foreground">
                {DOCS_COPY.shell.searchEmptyQueryHint}
              </p>
            </div>
          ) : (
            <div className="grid gap-2">
              {partial ? (
                <div
                  data-search-partial
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-caption text-foreground"
                >
                  <span className="min-w-0 break-words">{DOCS_COPY.shell.searchPartial}</span>
                  {detailsFailedCount > 0 ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-search-retry-details
                      onClick={onRetryDetails}
                    >
                      {DOCS_COPY.shell.searchRetry}
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {detailsLoading && results.length === 0 ? (
                <p
                  role="status"
                  data-search-state="loading"
                  className="flex items-center gap-1.5 px-1 py-3 text-caption text-muted-foreground"
                >
                  <LoaderCircle
                    className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  {DOCS_COPY.shell.searchLoading}
                </p>
              ) : results.length === 0 ? (
                <div
                  data-search-empty="no-results"
                  className="grid justify-items-center gap-1 rounded-lg border border-dashed px-4 py-6 text-center"
                >
                  <p className="text-label font-medium text-foreground">
                    {DOCS_COPY.shell.searchNoResultsTitle(trimmedQuery)}
                  </p>
                  <p className="text-caption text-muted-foreground">
                    {DOCS_COPY.shell.searchNoResultsHint}
                  </p>
                </div>
              ) : (
                <div role="listbox" aria-label={DOCS_COPY.shell.searchResultsLabel} className="grid gap-2">
                  {grouped.map((group) => (
                    <section key={group.type} data-search-group={group.type} className="grid gap-1">
                      <h3 className="px-1 text-caption font-medium text-muted-foreground">
                        {DOCS_COPY.shell.searchGroups[group.type]}
                      </h3>
                      <ul className="grid gap-1">
                        {group.results.map((result) => {
                          const flatIndex = results.indexOf(result);
                          const selected = flatIndex === activeIndex;
                          return (
                            <li key={result.id}>
                              <button
                                type="button"
                                role="option"
                                aria-selected={selected}
                                data-search-result={result.id}
                                data-search-result-type={result.type}
                                data-search-selected={selected ? "true" : undefined}
                                onMouseEnter={() => setActiveIndex(flatIndex)}
                                onClick={() => {
                                  onOpenResult(result);
                                  onClose();
                                }}
                                className={cn(
                                  "flex w-full min-w-0 flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left text-label transition-colors duration-150",
                                  "hover:bg-muted/40",
                                  focusRing(),
                                  "motion-reduce:transition-none",
                                  selected
                                    ? "border-primary/50 bg-primary/5"
                                    : "border-transparent bg-background",
                                )}
                              >
                                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                                  <span className="min-w-0 break-words font-medium text-foreground">
                                    {result.title}
                                  </span>
                                  {result.locateId && result.locateId !== result.title ? (
                                    <span className="rounded-md border px-1.5 py-0.5 font-mono text-caption text-muted-foreground">
                                      {result.locateId}
                                    </span>
                                  ) : null}
                                </span>
                                {result.snippet ? (
                                  <span className="break-words text-caption text-muted-foreground">
                                    {result.snippet}
                                  </span>
                                ) : null}
                                <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-caption text-muted-foreground">
                                  <span className="min-w-0 break-words">{result.artifactTitle}</span>
                                  <span className="min-w-0 break-words">{result.threadTitle}</span>
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-3 border-t bg-muted/20 px-3 py-2 text-caption text-muted-foreground">
          <span>{DOCS_COPY.shell.searchHintArrows}</span>
          <span>{DOCS_COPY.shell.searchHintEnter}</span>
          <span>{DOCS_COPY.shell.searchHintEsc}</span>
        </div>
      </div>
    </div>
  );
}
