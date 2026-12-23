"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCreateIssue } from "@multica/core/issues";
import { docTreeOptions, useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows";
import { labelListOptions } from "@multica/core/labels/queries";
import { projectListOptions } from "@multica/core/projects/queries";
import { propertyListOptions } from "@multica/core/properties/queries";
import { paths, useWorkspaceSlug } from "@multica/core/paths";
import type { IssuePriority } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Field, FieldLabel } from "@multica/ui/components/ui/field";
import { Input } from "@multica/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useNavigation } from "@multica/views/navigation";
import {
  REQUIREMENT_SOURCES,
  requirementPropertyValues,
  resolveRequirementLabels,
  resolveRequirementProperties,
  type RequirementSource,
} from "../model";
import { PIPELINE_COPY } from "./copy";
import { PipelineScrollArea } from "./scroll-shell";
import {
  briefDocContent,
  pipelineIssueDescription,
  resolvePipelineFolders,
  stationTarget,
  type PipelineDraft,
} from "./model";

const PRIORITIES: IssuePriority[] = ["urgent", "high", "medium", "low", "none"];

/**
 * Starts a requirement: a research brief doc, the requirement issue that
 * carries it, and the workbench that runs it. The issue is filed under a
 * project bound to the unified workflow and starts in that workflow's
 * first column, so the flow a person lands on is the flow the platform seeded.
 */
export function RequirementPipelinePage() {
  const wsId = useWorkspaceId();
  const slug = useWorkspaceSlug();
  const router = useNavigation();
  const tree = useQuery(docTreeOptions(wsId));
  const labels = useQuery(labelListOptions(wsId));
  const properties = useQuery(propertyListOptions(wsId));
  const workflows = useQuery(issueWorkflowListOptions(wsId));
  const projects = useQuery(projectListOptions(wsId));
  const createDoc = useCreateDoc();
  const updateDoc = useUpdateDoc();
  const createIssue = useCreateIssue();

  const [title, setTitle] = useState("");
  const [targetUsers, setTargetUsers] = useState("");
  const [scenario, setScenario] = useState("");
  const [source, setSource] = useState<RequirementSource>("客户");
  const [priority, setPriority] = useState<IssuePriority>("medium");
  const [targetVersion, setTargetVersion] = useState("");
  const [materials, setMaterials] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const folders = useMemo(() => resolvePipelineFolders(tree.data), [tree.data]);
  const target = useMemo(
    () => stationTarget(workflows.data ?? [], projects.data ?? []),
    [workflows.data, projects.data],
  );
  const foldersReady = Boolean(folders.pool && folders.research && folders.prd);
  const reading =
    tree.isLoading ||
    labels.isLoading ||
    properties.isLoading ||
    workflows.isLoading ||
    projects.isLoading;

  const priorityItems = PRIORITIES.map((value) => ({
    value,
    label: PIPELINE_COPY.priority[value],
  }));
  const sourceItems = REQUIREMENT_SOURCES.map((value) => ({ value, label: value }));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const draft: PipelineDraft = {
      title: title.trim(),
      targetUsers: targetUsers.trim(),
      scenario: scenario.trim(),
      source,
      priority,
      targetVersion: targetVersion.trim(),
      materials: materials.trim(),
    };
    if (!draft.title || !folders.pool || !folders.research || !folders.prd || !target || !slug) {
      return;
    }

    setPending(true);
    setError(null);
    try {
      const briefTitle = `${draft.title} 调研简报`;
      const brief = await createDoc.mutateAsync({
        title: briefTitle,
        content: briefDocContent(draft, null),
        folderId: folders.research.id,
      });

      const labelIds = resolveRequirementLabels(labels.data ?? [], draft.source);
      const issue = await createIssue.mutateAsync({
        title: draft.title,
        description: pipelineIssueDescription(draft, { id: brief.id, title: briefTitle }),
        status: target.initialStatus,
        priority: draft.priority,
        project_id: target.projectId,
        label_ids: [labelIds.requirement, labelIds.source].filter(
          (id): id is string => typeof id === "string",
        ),
        properties: requirementPropertyValues(
          resolveRequirementProperties(properties.data ?? [], draft.source),
          draft.targetVersion,
        ),
      });

      await updateDoc.mutateAsync({
        id: brief.id,
        baseRevision: brief.revision,
        content: briefDocContent(draft, issue.identifier),
      });

      router.push(paths.workspace(slug).requirementWorkbench(issue.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <PipelineScrollArea>
      <Card className="shadow-none">
        <CardHeader>
          <CardTitle>{PIPELINE_COPY.start.title}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-body text-muted-foreground">
            {PIPELINE_COPY.start.description}
          </p>

          {reading ? null : foldersReady && target ? (
            <form className="flex flex-col gap-4" onSubmit={submit}>
              <Field>
                <FieldLabel htmlFor="pipeline-title">
                  {PIPELINE_COPY.start.fields.title}
                  <span aria-hidden="true" className="ml-0.5 text-destructive">
                    *
                  </span>
                </FieldLabel>
                <Input
                  id="pipeline-title"
                  value={title}
                  placeholder={PIPELINE_COPY.start.placeholders.title}
                  onChange={(event) => setTitle(event.target.value)}
                  required
                />
              </Field>

              <Field>
                <FieldLabel htmlFor="pipeline-users">
                  {PIPELINE_COPY.start.fields.targetUsers}
                </FieldLabel>
                <Input
                  id="pipeline-users"
                  value={targetUsers}
                  placeholder={PIPELINE_COPY.start.placeholders.targetUsers}
                  onChange={(event) => setTargetUsers(event.target.value)}
                />
              </Field>

              <Field>
                <FieldLabel htmlFor="pipeline-scenario">
                  {PIPELINE_COPY.start.fields.scenario}
                </FieldLabel>
                <Input
                  id="pipeline-scenario"
                  value={scenario}
                  placeholder={PIPELINE_COPY.start.placeholders.scenario}
                  onChange={(event) => setScenario(event.target.value)}
                />
              </Field>

              <div className="grid gap-4 sm:grid-cols-3">
                <Field>
                  <FieldLabel>{PIPELINE_COPY.start.fields.source}</FieldLabel>
                  <Select
                    items={sourceItems}
                    value={source}
                    onValueChange={(next) => {
                      if (next) setSource(next as RequirementSource);
                    }}
                  >
                    <SelectTrigger aria-label={PIPELINE_COPY.start.fields.source}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {REQUIREMENT_SOURCES.map((value) => (
                        <SelectItem key={value} value={value}>
                          {value}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                <Field>
                  <FieldLabel>{PIPELINE_COPY.start.fields.priority}</FieldLabel>
                  <Select
                    items={priorityItems}
                    value={priority}
                    onValueChange={(next) => {
                      if (next) setPriority(next as IssuePriority);
                    }}
                  >
                    <SelectTrigger aria-label={PIPELINE_COPY.start.fields.priority}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PRIORITIES.map((value) => (
                        <SelectItem key={value} value={value}>
                          {PIPELINE_COPY.priority[value]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                <Field>
                  <FieldLabel htmlFor="pipeline-version">
                    {PIPELINE_COPY.start.fields.targetVersion}
                  </FieldLabel>
                  <Input
                    id="pipeline-version"
                    value={targetVersion}
                    placeholder={PIPELINE_COPY.start.placeholders.targetVersion}
                    onChange={(event) => setTargetVersion(event.target.value)}
                  />
                </Field>
              </div>

              <Field>
                <FieldLabel htmlFor="pipeline-materials">
                  {PIPELINE_COPY.start.fields.materials}
                </FieldLabel>
                <Textarea
                  id="pipeline-materials"
                  value={materials}
                  placeholder={PIPELINE_COPY.start.placeholders.materials}
                  onChange={(event) => setMaterials(event.target.value)}
                />
              </Field>

              <Button type="submit" disabled={pending || !title.trim()} className="self-start">
                {pending ? PIPELINE_COPY.start.submitting : PIPELINE_COPY.start.submit}
              </Button>
            </form>
          ) : (
            <p className="text-body text-muted-foreground">
              {foldersReady ? PIPELINE_COPY.start.noPipeline : PIPELINE_COPY.start.notSeeded}
            </p>
          )}

          {error ? (
            <p className="mt-4 text-body text-destructive">
              {PIPELINE_COPY.start.failed}
              {error}
            </p>
          ) : null}
        </CardContent>
      </Card>
    </PipelineScrollArea>
  );
}
