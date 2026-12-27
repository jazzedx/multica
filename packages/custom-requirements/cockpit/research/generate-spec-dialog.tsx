"use client";

import { useEffect, useMemo, useState } from "react";
import type { IssueProperty } from "@multica/core/types";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@multica/ui/components/ui/dialog";
import { cn } from "@multica/ui/lib/utils";
import type { WorkbenchRequirement } from "../workbench-model";
import { RESEARCH_COPY } from "./copy";
import {
  buildSpecScopeOptions,
  SPEC_TEMPLATES,
  type SpecSelection,
  type SpecTemplateKey,
} from "./spec-handoff-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

const selectClass =
  "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

export interface GenerateSpecDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectName: string;
  requirements: readonly WorkbenchRequirement[];
  definitions: readonly IssueProperty[];
  presetRequirementIds?: readonly string[];
  /** 「更新文档」/卡片入口：preselect the doc's linked requirements. */
  initialSelection?: readonly string[];
  confirmLabel?: string;
  onConfirm: (selection: SpecSelection) => void;
}

export function GenerateSpecDialog({
  open,
  onOpenChange,
  projectName,
  requirements,
  definitions,
  presetRequirementIds,
  initialSelection,
  confirmLabel,
  onConfirm,
}: GenerateSpecDialogProps) {
  const presetKey = useMemo(() => {
    const ids = [...(presetRequirementIds ?? []), ...(initialSelection ?? [])]
      .map((id) => id.trim().toUpperCase())
      .filter(Boolean);
    return Array.from(new Set(ids)).join(",");
  }, [presetRequirementIds, initialSelection]);

  const { options, propertiesReady } = useMemo(
    () =>
      buildSpecScopeOptions({
        requirements,
        definitions,
        presetIds: presetKey ? presetKey.split(",") : [],
      }),
    [requirements, definitions, presetKey],
  );
  const optionsKey = useMemo(() => options.map((option) => option.id).join(","), [options]);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [templateKey, setTemplateKey] = useState<SpecTemplateKey>("standard");

  useEffect(() => {
    if (!open) return;
    const presetSet = new Set(presetKey ? presetKey.split(",") : []);
    setSelectedIds(
      options
        .filter((option) => option.defaultSelected || presetSet.has(option.id))
        .map((option) => option.id),
    );
    setTemplateKey("standard");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, optionsKey, presetKey]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedCount = options.filter((option) => selectedSet.has(option.id)).length;

  const toggle = (id: string, checked: boolean) => {
    setSelectedIds((current) => {
      if (checked) return current.includes(id) ? current : [...current, id];
      return current.filter((item) => item !== id);
    });
  };

  const confirm = () => {
    const picked = options.filter((option) => selectedSet.has(option.id));
    if (picked.length === 0) return;
    onConfirm({
      requirementIds: picked.map((option) => option.id),
      pendingRequirementIds: picked
        .filter((option) => option.pendingConfirm)
        .map((option) => option.id),
      templateKey,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-spec-gen-dialog
        showCloseButton={false}
        className="min-w-0 grid-cols-1 gap-3 sm:max-w-[560px]"
      >
        <DialogHeader className="min-w-0 gap-0">
          <DialogTitle className="min-w-0 break-words text-caption font-semibold">
            {RESEARCH_COPY.generateSpecDialog.title}
            {projectName ? (
              <span className="ml-1 text-muted-foreground">· {projectName}</span>
            ) : null}
          </DialogTitle>
        </DialogHeader>

        <section className="grid min-w-0 gap-1.5">
          <p className="text-caption font-medium text-muted-foreground">
            {RESEARCH_COPY.generateSpecDialog.scopeLabel}
          </p>
          {!propertiesReady || options.length === 0 ? (
            <p role="status" data-spec-scope-empty className="rounded-md border border-dashed px-2.5 py-2 text-caption text-muted-foreground">
              {RESEARCH_COPY.generateSpecDialog.scopeEmpty}
            </p>
          ) : (
            <ul className="grid max-h-64 min-w-0 gap-1 overflow-y-auto pr-0.5">
              {options.map((option) => {
                const checked = selectedSet.has(option.id);
                return (
                  <li
                    key={option.id}
                    data-spec-scope-item={option.id}
                    data-spec-scope-pending={option.pendingConfirm ? "true" : undefined}
                    className="flex min-w-0 items-start gap-2 rounded-md border bg-background px-2.5 py-1.5 text-caption"
                  >
                    <Checkbox
                      className="mt-0.5 shrink-0"
                      checked={checked}
                      onCheckedChange={(next) => toggle(option.id, next === true)}
                      aria-label={`${option.id} ${option.title}`}
                    />
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                      <span className="font-mono text-muted-foreground">{option.id}</span>
                      <span className="min-w-0 flex-1 break-words text-label text-foreground">
                        {option.title}
                      </span>
                      <Badge variant="outline">{option.state}</Badge>
                      {option.pendingConfirm ? (
                        <Badge variant="secondary" data-spec-scope-pending-badge>
                          {RESEARCH_COPY.generateSpecDialog.pendingBadge}
                        </Badge>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="grid min-w-0 gap-1.5">
          <label
            htmlFor="research-spec-template"
            className="text-caption font-medium text-muted-foreground"
          >
            {RESEARCH_COPY.generateSpecDialog.templateLabel}
          </label>
          <select
            id="research-spec-template"
            data-spec-template-select
            value={templateKey}
            onChange={(event) => setTemplateKey(event.target.value as SpecTemplateKey)}
            className={selectClass}
          >
            {SPEC_TEMPLATES.map((template) => (
              <option key={template.key} value={template.key}>
                {template.label}
              </option>
            ))}
          </select>
        </section>

        <p className="min-w-0 break-words text-caption text-muted-foreground">
          {RESEARCH_COPY.generateSpecDialog.hint}
        </p>

        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-spec-gen-cancel
            onClick={() => onOpenChange(false)}
            className={cn(focusRing)}
          >
            {RESEARCH_COPY.generateSpecDialog.cancel}
          </Button>
          <Button
            type="button"
            size="xs"
            data-spec-gen-confirm
            disabled={selectedCount === 0}
            title={
              selectedCount === 0 ? RESEARCH_COPY.generateSpecDialog.confirmDisabled : undefined
            }
            onClick={confirm}
            className={cn(focusRing)}
          >
            {confirmLabel ?? RESEARCH_COPY.generateSpecDialog.confirm}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
