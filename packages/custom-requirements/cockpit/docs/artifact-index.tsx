"use client";

import { AlertCircle, FileText, LoaderCircle, Search } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { DOCS_COPY } from "./copy";
import {
  DOCS_CATEGORY_ENTRIES,
  DOCS_CATEGORY_LABELS,
  type DocsCategoryId,
} from "./shell-model";
import type { ArtifactIndexEntry, MixedListThread } from "./search-model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function updatedLabel(entry: ArtifactIndexEntry): string {
  switch (entry.updateState) {
    case "ready":
      return DOCS_COPY.shell.indexUpdatedReady(entry.updatedAt ?? "");
    case "loading":
      return DOCS_COPY.shell.indexUpdatedLoading;
    case "error":
      return DOCS_COPY.shell.indexUpdatedError;
    default:
      return DOCS_COPY.shell.indexUpdatedMissing;
  }
}

function artifactLine(entry: ArtifactIndexEntry): string {
  return [
    DOCS_COPY.shell.indexStatusLabel(entry.status),
    DOCS_COPY.shell.indexVersionLabel(entry.versionLabel),
    entry.relatedRequirements.length > 0
      ? DOCS_COPY.shell.indexRelatedLabel(entry.relatedRequirements.join("、"))
      : null,
    updatedLabel(entry),
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
}

export interface ArtifactIndexChipProps {
  entry: ArtifactIndexEntry;
  onOpen: (entry: ArtifactIndexEntry) => void;
  onOpenLibrary?: (entry: ArtifactIndexEntry) => void;
}

/** One artifact chip in the mixed list: real type/status/version/updated data. */
export function ArtifactIndexChip({
  entry,
  onOpen,
  onOpenLibrary,
}: ArtifactIndexChipProps) {
  return (
    <li
      data-mixed-artifact={entry.key}
      data-mixed-artifact-kind={entry.kind}
      className="flex min-w-0 flex-col gap-1 rounded-lg border bg-card px-2.5 py-2"
    >
      <button
        type="button"
        data-mixed-artifact-open={entry.key}
        aria-label={DOCS_COPY.shell.indexArtifactChipLabel(entry.ref.title)}
        onClick={() => onOpen(entry)}
        className={cn("flex w-full min-w-0 items-start gap-1.5 rounded-md text-left", focusRing())}
      >
        <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="shrink-0">
              {entry.kindLabel}
            </Badge>
            <span className="break-words text-label font-medium text-foreground">
              {entry.ref.title}
            </span>
          </span>
          <span className="mt-0.5 block break-words text-caption text-muted-foreground">
            {artifactLine(entry)}
          </span>
        </span>
      </button>
      {onOpenLibrary ? (
        <div>
          <button
            type="button"
            data-index-open-library={entry.key}
            onClick={() => onOpenLibrary(entry)}
            className={cn(
              "rounded-md px-1 py-0.5 text-caption text-muted-foreground underline-offset-2 hover:underline",
              focusRing(),
            )}
          >
            {DOCS_COPY.shell.indexOpenLibrary}
          </button>
        </div>
      ) : null}
    </li>
  );
}

export interface CategoryIndexViewProps {
  category: DocsCategoryId;
  threads: readonly MixedListThread[];
  counts: Readonly<Record<DocsCategoryId, number>>;
  loading: boolean;
  error: boolean;
  errorText: string;
  onRetry: () => void;
  onSelectFilter: (category: DocsCategoryId) => void;
  onOpenArtifact: (entry: ArtifactIndexEntry) => void;
  onOpenThread: (thread: MixedListThread) => void;
  onOpenArtifactInLibrary: (entry: ArtifactIndexEntry) => void;
  onEnterLibrary: () => void;
  onOpenSearch: () => void;
}

export function CategoryIndexView({
  category,
  threads,
  counts,
  loading,
  error,
  errorText,
  onRetry,
  onSelectFilter,
  onOpenArtifact,
  onOpenThread,
  onOpenArtifactInLibrary,
  onEnterLibrary,
  onOpenSearch,
}: CategoryIndexViewProps) {
  const label = DOCS_CATEGORY_LABELS[category];
  const count = counts[category];
  const emptyTitle =
    category === "all" ? DOCS_COPY.shell.allArtifactsEmpty : DOCS_COPY.shell.indexEmpty;
  const emptyHint =
    category === "all" ? DOCS_COPY.shell.allArtifactsEmptyHint : DOCS_COPY.shell.indexEmptyHint;
  const enterLibraryLabel =
    category === "knowledge"
      ? DOCS_COPY.shell.indexEnterKnowledgeLibrary
      : category === "all" || category === "stage-docs" || category === "prd" || category === "ued" || category === "contract"
        ? DOCS_COPY.shell.indexEnterStageLibrary
        : DOCS_COPY.shell.indexEnterLibrary;

  return (
    <section
      aria-label={label}
      data-artifact-index-view
      data-index-category={category}
      {...(category === "all" ? { "data-all-artifacts-view": true } : {})}
      className="mx-auto grid w-full max-w-4xl gap-4"
    >
      <div className="grid gap-1">
        <h2 className="font-heading text-title-sm font-semibold">
          {label}
          <span className="ml-2 text-caption text-muted-foreground">
            {DOCS_COPY.shell.allArtifactsCountLabel(count)}
          </span>
        </h2>
        <p className="text-caption text-muted-foreground">{DOCS_COPY.shell.indexHint}</p>
      </div>

      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label={DOCS_COPY.shell.indexFilterLabel}
          className="flex min-w-0 flex-wrap items-center gap-1.5"
        >
          {DOCS_CATEGORY_ENTRIES.map((entry) => {
            const active = entry.id === category;
            return (
              <button
                key={entry.id}
                type="button"
                data-index-filter={entry.id}
                aria-pressed={active}
                onClick={() => onSelectFilter(entry.id)}
                className={cn(
                  "flex min-w-0 items-center gap-1 rounded-md border px-2 py-1 text-caption transition-colors duration-150",
                  "hover:bg-muted/40",
                  focusRing(),
                  "motion-reduce:transition-none",
                  active
                    ? "border-primary/40 bg-primary/5 font-medium text-foreground"
                    : "border-transparent bg-background text-muted-foreground",
                )}
              >
                <span className="min-w-0 break-words">{entry.label}</span>
                <span data-index-filter-count={entry.id} className="tabular-nums">
                  {counts[entry.id]}
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-open-search
            onClick={onOpenSearch}
          >
            <Search aria-hidden="true" />
            {DOCS_COPY.shell.quickSearch}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-index-open-library={category}
            onClick={onEnterLibrary}
          >
            {enterLibraryLabel}
          </Button>
        </div>
      </div>

      {loading ? (
        <p
          role="status"
          data-index-state="loading"
          className="flex items-center gap-1.5 rounded-xl border border-dashed px-3 py-4 text-caption text-muted-foreground"
        >
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {DOCS_COPY.loadingKnowledgeBase}
        </p>
      ) : error ? (
        <div
          role="alert"
          data-index-state="error"
          className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-caption text-destructive"
        >
          <p className="flex min-w-0 flex-1 items-start gap-1.5">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">
              {`${DOCS_COPY.loadKnowledgeBaseFailed}：${errorText}`}
            </span>
          </p>
          <Button type="button" size="xs" variant="outline" data-index-retry onClick={onRetry}>
            {DOCS_COPY.retry}
          </Button>
        </div>
      ) : threads.length === 0 ? (
        <div
          data-index-empty
          className="grid justify-items-center gap-2 rounded-xl border border-dashed p-6 text-center"
        >
          <p className="text-label font-medium text-foreground">{emptyTitle}</p>
          <p className="text-caption text-muted-foreground">{emptyHint}</p>
        </div>
      ) : (
        <div data-mixed-list={category} className="grid gap-3">
          {threads.map((thread) => (
            <section
              key={thread.key}
              aria-label={`${DOCS_COPY.shell.indexThreadLabel} ${thread.title}`}
              data-mixed-thread={thread.key}
              className="grid gap-2 rounded-xl border bg-background p-3"
            >
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="break-words text-label font-semibold text-foreground">
                    {thread.title}
                  </p>
                  <p className="text-caption text-muted-foreground">
                    {DOCS_COPY.shell.indexThreadCount(thread.artifacts.length)}
                  </p>
                </div>
                {thread.requirementId ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-mixed-thread-open={thread.key}
                    onClick={() => onOpenThread(thread)}
                  >
                    {DOCS_COPY.shell.indexOpenThread}
                  </Button>
                ) : null}
              </div>
              <ul data-mixed-thread-artifacts className="grid gap-1.5 sm:grid-cols-2">
                {thread.artifacts.map((entry) => (
                  <ArtifactIndexChip
                    key={entry.key}
                    entry={entry}
                    onOpen={onOpenArtifact}
                    onOpenLibrary={onOpenArtifactInLibrary}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}
