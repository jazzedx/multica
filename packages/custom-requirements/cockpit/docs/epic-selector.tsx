"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { DOCS_COPY } from "./copy";
import type { RequirementSplitNode } from "./split-tree-model";

/**
 * Full Epic picker for the docs workbench. The sidebar shows only the current
 * Epic; the full searchable list of project Epics lives in this dialog.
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

export interface EpicMetaSummaryProps {
  id: string;
  stageLabel: string;
  gate: { title: string; kind: "next" | "current" } | null;
  nextActionLabel: string | null;
  childCount: number;
}

/** Shared Epic stage / gate / next-action / child-count summary. */
export function EpicMetaSummary({
  id,
  stageLabel,
  gate,
  nextActionLabel,
  childCount,
}: EpicMetaSummaryProps) {
  return (
    <span
      data-epic-meta={id}
      className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground"
    >
      <Badge variant="outline" data-epic-status={id}>
        {stageLabel}
      </Badge>
      {gate ? <span data-epic-gate={id}>{COPY.gate(gate.title, gate.kind)}</span> : null}
      {nextActionLabel ? (
        <span data-epic-next-action={id}>{COPY.nextAction(nextActionLabel)}</span>
      ) : null}
      {childCount > 0 ? (
        <span data-epic-children={id}>{COPY.childCount(childCount)}</span>
      ) : null}
    </span>
  );
}

function EpicMeta({ node }: { node: RequirementSplitNode }) {
  const id = node.requirement.id;
  const { presentation } = node;
  return (
    <EpicMetaSummary
      id={id}
      stageLabel={presentation.stageLabel}
      gate={presentation.gate}
      nextActionLabel={presentation.nextActionLabel}
      childCount={node.children.length}
    />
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
