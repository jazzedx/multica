"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { DOCS_COPY } from "./copy";
import type { RequirementSplitNode } from "./split-tree-model";

/**
 * Sidebar Epic selector + full picker for the docs workbench. The sidebar only
 * lists the most recent Epics (L0 roots) so it never renders every requirement
 * at once; the full list lives behind the searchable picker dialog. Feature /
 * Story children appear only after an Epic is selected.
 */

const COPY = DOCS_COPY.epicSelector;

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function matchesEpic(node: RequirementSplitNode, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return `${node.requirement.id} ${node.requirement.title}`.toLowerCase().includes(needle);
}

function EpicMeta({ node }: { node: RequirementSplitNode }) {
  const id = node.requirement.id;
  const { presentation } = node;
  return (
    <span
      data-epic-meta={id}
      className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground"
    >
      <Badge variant="outline" data-epic-status={id}>
        {presentation.stageLabel}
      </Badge>
      {presentation.gate ? (
        <span data-epic-gate={id}>{COPY.gate(presentation.gate.title, presentation.gate.kind)}</span>
      ) : null}
      {presentation.nextActionLabel ? (
        <span data-epic-next-action={id}>{COPY.nextAction(presentation.nextActionLabel)}</span>
      ) : null}
      {node.children.length > 0 ? (
        <span data-epic-children={id}>{COPY.childCount(node.children.length)}</span>
      ) : null}
    </span>
  );
}

export interface EpicSelectorProps {
  trees: readonly RequirementSplitNode[];
  selectedId: string | null;
  onSelect: (requirementId: string) => void;
  onOpenAll: () => void;
}

/** Recent Epics with search; the full list opens in EpicPickerDialog. */
export function EpicSelector({ trees, selectedId, onSelect, onOpenAll }: EpicSelectorProps) {
  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;
  const matches = useMemo(
    () => trees.filter((node) => matchesEpic(node, query)),
    [trees, query],
  );
  const visible = searching ? matches : matches.slice(0, 3);
  const itemClass = cn(
    "grid w-full min-w-0 gap-1 rounded-lg border bg-background px-2 py-1.5 text-left transition-colors duration-150",
    "hover:bg-muted/40",
    focusRing(),
    "motion-reduce:transition-none",
  );

  return (
    <section
      data-epic-selector
      aria-label={COPY.title}
      className="grid min-w-0 gap-2 border-t pt-3"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 className="text-label font-semibold">{COPY.title}</h3>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-epic-open-all
          onClick={onOpenAll}
        >
          {COPY.allLabel(trees.length)}
        </Button>
      </div>
      <label className="relative flex min-w-0 items-center">
        <span className="sr-only">{COPY.searchLabel}</span>
        <Search
          className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground"
          aria-hidden="true"
        />
        <input
          type="search"
          data-epic-search
          aria-label={COPY.searchLabel}
          placeholder={COPY.searchPlaceholder}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className={cn(
            "h-8 w-full min-w-0 rounded-md border bg-background pl-7 pr-2 text-label text-foreground placeholder:text-muted-foreground",
            focusRing(),
          )}
        />
      </label>
      {visible.length === 0 ? (
        <p data-epic-selector-empty className="text-caption text-muted-foreground">
          {trees.length === 0 ? COPY.empty : COPY.noMatch}
        </p>
      ) : (
        <ul className="grid min-w-0 gap-1.5">
          {visible.map((node) => {
            const id = node.requirement.id;
            const active = selectedId === id;
            return (
              <li key={id}>
                <button
                  type="button"
                  data-epic-pick={id}
                  aria-pressed={active}
                  onClick={() => onSelect(id)}
                  className={cn(itemClass, active && "border-primary/40 bg-primary/5")}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Badge variant="outline" className="shrink-0">
                      {COPY.badge}
                    </Badge>
                    <span className="truncate font-mono text-caption text-muted-foreground">
                      {id}
                    </span>
                  </span>
                  <span className="break-words text-label font-medium leading-snug">
                    {node.requirement.title}
                  </span>
                  <EpicMeta node={node} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export interface EpicPickerDialogProps {
  open: boolean;
  trees: readonly RequirementSplitNode[];
  selectedId: string | null;
  onSelect: (requirementId: string) => void;
  onClose: () => void;
}

/** Searchable dialog listing every Epic (L0) of the project. */
export function EpicPickerDialog({
  open,
  trees,
  selectedId,
  onSelect,
  onClose,
}: EpicPickerDialogProps) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  const matches = useMemo(
    () => trees.filter((node) => matchesEpic(node, query)),
    [trees, query],
  );

  if (!open) return null;

  return (
    <div
      data-epic-picker
      className="fixed inset-0 z-50 flex items-start justify-center bg-foreground/30 p-4 sm:p-8"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={COPY.pickerTitle}
        className="flex max-h-full w-full max-w-2xl min-w-0 flex-col overflow-hidden rounded-xl border bg-card shadow-xl"
      >
        <header className="flex min-w-0 flex-wrap items-start justify-between gap-2 border-b px-4 py-3">
          <div className="min-w-0">
            <h2 className="font-heading text-title-sm font-semibold">{COPY.pickerTitle}</h2>
            <p className="mt-0.5 break-words text-caption text-muted-foreground">
              {COPY.pickerHint}
            </p>
          </div>
          <Button type="button" size="sm" variant="outline" data-epic-picker-close onClick={onClose}>
            {COPY.pickerClose}
          </Button>
        </header>
        <div className="border-b bg-muted/20 px-4 py-2.5">
          <input
            ref={inputRef}
            type="search"
            data-epic-picker-search
            aria-label={COPY.pickerSearchLabel}
            placeholder={COPY.pickerSearchPlaceholder}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className={cn(
              "h-9 w-full min-w-0 rounded-md border bg-background px-3 text-label text-foreground placeholder:text-muted-foreground",
              focusRing(),
            )}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {matches.length === 0 ? (
            <p data-epic-picker-empty className="px-2 py-6 text-center text-caption text-muted-foreground">
              {COPY.pickerEmpty}
            </p>
          ) : (
            <ul className="grid min-w-0 gap-1">
              {matches.map((node) => {
                const id = node.requirement.id;
                const active = selectedId === id;
                return (
                  <li key={id}>
                    <button
                      type="button"
                      data-epic-picker-row={id}
                      aria-pressed={active}
                      onClick={() => {
                        onSelect(id);
                        onClose();
                      }}
                      className={cn(
                        "grid w-full min-w-0 gap-1 rounded-lg border px-3 py-2 text-left transition-colors duration-150",
                        "hover:bg-muted/40",
                        focusRing(),
                        "motion-reduce:transition-none",
                        active ? "border-primary/40 bg-primary/5" : "border-transparent bg-background",
                      )}
                    >
                      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="shrink-0">
                          {COPY.badge}
                        </Badge>
                        <span className="font-mono text-caption text-muted-foreground">{id}</span>
                        <span className="min-w-0 break-words text-label font-medium">
                          {node.requirement.title}
                        </span>
                      </span>
                      <EpicMeta node={node} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <footer className="border-t bg-muted/20 px-4 py-2 text-caption text-muted-foreground">
          {COPY.pickerCount(trees.length)}
        </footer>
      </div>
    </div>
  );
}
