"use client";

import { useState } from "react";
import { Button } from "@multica/ui/components/ui/button";
import { RESEARCH_COPY } from "./copy";
import {
  REQUIREMENT_SECTION_FIELD_LABELS,
  type RequirementSectionField,
} from "./requirement-model";

const inputClass =
  "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

/**
 * Editor for one requirement-layer section (AS-IS / TO-BE / acceptance).
 * Acceptance criteria are edited one per line.
 */
export function RequirementSectionEditor({
  field,
  value,
  busy,
  onSave,
  onCancel,
}: {
  field: RequirementSectionField;
  value: string | string[];
  busy?: boolean;
  onSave: (value: string | string[]) => void;
  onCancel: () => void;
}) {
  const label = REQUIREMENT_SECTION_FIELD_LABELS[field];
  const [draft, setDraft] = useState(() =>
    Array.isArray(value) ? value.join("\n") : value,
  );
  const fieldId = `requirement-section-${field}`;
  return (
    <form
      aria-label={RESEARCH_COPY.requirementEditLabel(label)}
      className="grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        onSave(
          field === "acceptance"
            ? draft.split("\n").map((line) => line.trim()).filter(Boolean)
            : draft.trim(),
        );
      }}
    >
      <label htmlFor={fieldId} className="text-caption font-medium text-foreground">
        {label}
      </label>
      <textarea
        id={fieldId}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        rows={field === "acceptance" ? 4 : 3}
        className={inputClass}
        placeholder={
          field === "acceptance"
            ? RESEARCH_COPY.requirementAcceptancePlaceholder
            : RESEARCH_COPY.requirementSectionPlaceholder
        }
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="submit" size="xs" disabled={busy}>
          {RESEARCH_COPY.requirementSaveSection}
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onCancel}>
          {RESEARCH_COPY.requirementCancel}
        </Button>
      </div>
    </form>
  );
}
