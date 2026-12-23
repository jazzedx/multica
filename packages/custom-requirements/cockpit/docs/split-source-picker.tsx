"use client";

import { Button } from "@multica/ui/components/ui/button";
import type { SplitSourceOption } from "./analysis-model";
import { DOCS_COPY } from "./copy";

export interface SplitSourcePickerProps {
  index: number;
  sources: readonly string[];
  options: readonly SplitSourceOption[];
  onChange: (sources: string[]) => void;
}

function optionLabel(option: SplitSourceOption): string {
  return option.label.startsWith(option.id) ? option.label : `${option.id} ${option.label}`;
}

/**
 * MULT-239: per-L1 source picker backed by real materials / knowledge entries
 * so manual split items can be traced without relying on AI suggestions.
 */
export function SplitSourcePicker({ index, sources, options, onChange }: SplitSourcePickerProps) {
  const position = index + 1;
  const selected = sources.map((source) => source.trim()).filter(Boolean);
  const optionIds = new Set(options.map((option) => option.id.toUpperCase()));
  const legacy = selected.filter((source) => !optionIds.has(source.toUpperCase()));
  const materials = options.filter((option) => option.kind === "material");
  const knowledge = options.filter((option) => option.kind === "knowledge");
  const toggle = (id: string, checked: boolean) => {
    const next = checked
      ? [...selected.filter((source) => source.toUpperCase() !== id.toUpperCase()), id]
      : selected.filter((source) => source.toUpperCase() !== id.toUpperCase());
    onChange(next);
  };
  const remove = (id: string) => {
    onChange(selected.filter((source) => source.toUpperCase() !== id.toUpperCase()));
  };
  const renderGroup = (title: string, group: readonly SplitSourceOption[]) => {
    if (group.length === 0) return null;
    return (
      <div className="grid gap-1">
        <span className="text-muted-foreground">{title}</span>
        <div className="flex flex-wrap gap-1.5">
          {group.map((option) => {
            const checked = selected.some((source) => source.toUpperCase() === option.id.toUpperCase());
            return (
              <label
                key={option.id}
                className="flex items-center gap-1 rounded-md border bg-card px-1.5 py-1 text-caption"
              >
                <input
                  type="checkbox"
                  aria-label={`L1 拆分项 ${position} 来源 ${optionLabel(option)}`}
                  checked={checked}
                  onChange={(event) => toggle(option.id, event.target.checked)}
                />
                <span className="font-mono">{option.id}</span>
                <span className="min-w-0 break-words">{option.label.replace(option.id, "").trim()}</span>
              </label>
            );
          })}
        </div>
      </div>
    );
  };
  return (
    <div
      data-g2-control={`split-sources-${index}`}
      className="grid gap-1.5 rounded-md border bg-muted/20 p-2"
    >
      <span className="font-medium text-foreground">{DOCS_COPY.splitSourceTitle}</span>
      {options.length === 0 ? (
        <p className="text-caption text-muted-foreground">{DOCS_COPY.splitSourceEmptyOptions}</p>
      ) : (
        <>
          {renderGroup("素材", materials)}
          {renderGroup("知识条目", knowledge)}
        </>
      )}
      {legacy.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 text-caption">
          <span className="text-muted-foreground">{DOCS_COPY.splitSourceLegacyPrefix}</span>
          {legacy.map((source) => (
            <Button
              key={source}
              type="button"
              size="xs"
              variant="outline"
              aria-label={`移除历史来源 ${source}`}
              onClick={() => remove(source)}
            >
              {source} ×
            </Button>
          ))}
        </div>
      ) : null}
      {selected.length === 0 ? (
        <p data-split-sources-empty className="text-caption text-destructive">
          {DOCS_COPY.splitSourceEmptyHint}
        </p>
      ) : (
        <p className="text-caption text-muted-foreground">
          {DOCS_COPY.splitSourceSelected(selected.join("、"))}
        </p>
      )}
    </div>
  );
}
