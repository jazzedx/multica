"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useCreateIssue } from "@multica/core/issues";
import { workflowMiddleKeys } from "@multica/core/issue-workflows";
import { labelListOptions } from "@multica/core/labels/queries";
import { propertyListOptions } from "@multica/core/properties";
import type { IssuePriority, IssueWorkflow, Project } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import {
  REQUIREMENT_SOURCES,
  requirementPropertyValues,
  resolveRequirementLabels,
  resolveRequirementProperties,
  withSourceTrace,
  type RequirementSource,
} from "../model";
import { PRIORITY_OPTIONS, candidateInitialStatus } from "../cockpit/research/model";
import { MANAGEMENT_COPY as COPY } from "./copy";

const inputClass =
  "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

export interface ManualRequirementDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  wsId: string;
  projects: readonly Project[];
  workflows: readonly IssueWorkflow[];
  /** Project preselected when the dialog opens; defaults to the first project. */
  defaultProjectId?: string;
  onCreated: (identifier: string) => void;
}

/**
 * Manual Epic entry from the requirement management page: writes the same
 * requirement label, L0 level, project and source trace as the research
 * workbench create form without leaving the ledger.
 */
export function ManualRequirementDialog({
  open,
  onOpenChange,
  wsId,
  projects,
  workflows,
  defaultProjectId,
  onCreated,
}: ManualRequirementDialogProps) {
  const labels = useQuery(labelListOptions(wsId));
  const properties = useQuery(propertyListOptions(wsId));
  const createIssue = useCreateIssue();
  const preferredProjectId =
    defaultProjectId && projects.some((project) => project.id === defaultProjectId)
      ? defaultProjectId
      : projects.length === 1
        ? projects[0]!.id
        : "";
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [projectId, setProjectId] = useState("");
  const [source, setSource] = useState<RequirementSource>("客户");
  const [priority, setPriority] = useState<IssuePriority>("medium");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setProjectId(preferredProjectId);
    setError(null);
  }, [open, preferredProjectId]);

  const handleOpenChange = (next: boolean) => {
    if (submitting) return;
    onOpenChange(next);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || labels.isLoading) return;
    if (!title.trim()) {
      setError(COPY.manualTitleRequired);
      return;
    }
    const project = projectId ? projects.find((item) => item.id === projectId) : undefined;
    if (!project) {
      setError(COPY.manualProjectRequired);
      return;
    }
    const labelIds = resolveRequirementLabels(labels.data ?? [], source);
    if (!labelIds.requirement) {
      setError(COPY.manualLabelMissing);
      return;
    }
    const workflow =
      workflows.find((item) => item.id === project?.workflow_id) ??
      workflows.find((item) => item.is_default) ??
      null;
    const status = candidateInitialStatus(
      workflow ? workflowMiddleKeys(workflow) : [],
      workflow ? workflow.steps.some((step) => step.status_key === "backlog") : false,
    );
    const body = withSourceTrace(description, { source });
    const propertyIds = resolveRequirementProperties(properties.data ?? [], source);
    setSubmitting(true);
    setError(null);
    try {
      const created = await createIssue.mutateAsync({
        title: title.trim(),
        description: body,
        status,
        priority,
        project_id: project.id,
        label_ids: [labelIds.requirement, labelIds.source].filter(
          (id): id is string => typeof id === "string",
        ),
        properties: requirementPropertyValues(propertyIds, "", {
          requirementType: "标准",
          startPhase: "调研",
          level: "L0",
        }),
      });
      const createdId = created.identifier || created.id;
      setTitle("");
      setDescription("");
      setProjectId(preferredProjectId);
      setSource("客户");
      setPriority("medium");
      onCreated(createdId);
      onOpenChange(false);
    } catch (caught) {
      setError(`${COPY.manualCreateFailed}${errorText(caught)}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="min-w-0 gap-3 sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{COPY.manualTitle}</DialogTitle>
          <DialogDescription>{COPY.manualHint}</DialogDescription>
        </DialogHeader>
        <form aria-label={COPY.manualTitle} onSubmit={(event) => void submit(event)} className="grid min-w-0 gap-3">
          <div className="grid gap-1">
            <label htmlFor="manual-epic-title" className="text-label font-medium">
              {COPY.manualTitleLabel}
            </label>
            <input
              id="manual-epic-title"
              value={title}
              disabled={submitting}
              placeholder={COPY.manualTitlePlaceholder}
              onChange={(event) => setTitle(event.target.value)}
              className={inputClass}
            />
          </div>
          <div className="grid gap-1">
            <label htmlFor="manual-epic-description" className="text-label font-medium">
              {COPY.manualDescriptionLabel}
            </label>
            <textarea
              id="manual-epic-description"
              value={description}
              disabled={submitting}
              rows={3}
              placeholder={COPY.manualDescriptionPlaceholder}
              onChange={(event) => setDescription(event.target.value)}
              className={inputClass}
            />
          </div>
          <div className="grid gap-1 sm:grid-cols-2 sm:gap-3">
            <div className="grid gap-1">
              <label htmlFor="manual-epic-project" className="text-label font-medium">
                {COPY.manualProjectLabel}
              </label>
              <select
                id="manual-epic-project"
                value={projectId}
                disabled={submitting}
                onChange={(event) => setProjectId(event.target.value)}
                className={inputClass}
              >
                <option value="" disabled>
                  {COPY.manualProjectPlaceholder}
                </option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1">
              <label htmlFor="manual-epic-source" className="text-label font-medium">
                {COPY.manualSourceLabel}
              </label>
              <select
                id="manual-epic-source"
                value={source}
                disabled={submitting}
                onChange={(event) => setSource(event.target.value as RequirementSource)}
                className={inputClass}
              >
                {REQUIREMENT_SOURCES.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid gap-1">
            <label htmlFor="manual-epic-priority" className="text-label font-medium">
              {COPY.manualPriorityLabel}
            </label>
            <select
              id="manual-epic-priority"
              value={priority}
              disabled={submitting}
              onChange={(event) => setPriority(event.target.value as IssuePriority)}
              className={inputClass}
            >
              {PRIORITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          {error ? (
            <p role="alert" className="text-caption text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              {COPY.manualCancel}
            </Button>
            <Button type="submit" size="sm" disabled={submitting || labels.isLoading}>
              {submitting ? COPY.manualCreating : COPY.manualCreate}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
