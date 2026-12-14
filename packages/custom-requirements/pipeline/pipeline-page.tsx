"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCreateIssue } from "@multica/core/issues";
import {
  docTreeOptions,
  useCreateDoc,
  useCreateDocFolder,
  useUpdateDoc,
} from "@multica/core/docs";
import { labelListOptions } from "@multica/core/labels/queries";
import { propertyListOptions } from "@multica/core/properties/queries";
import { agentListOptions } from "@multica/core/workspace/queries";
import { issueRouteRef, useWorkspacePaths, useWorkspaceSlug } from "@multica/core/paths";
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
import { AppLink } from "@multica/views/navigation";
import {
  POOL_STATUS,
  REQUIREMENT_SOURCES,
  requirementPropertyValues,
  resolveRequirementLabels,
  resolveRequirementProperties,
  type RequirementSource,
} from "../model";
import { FlowDiagram } from "./flow-diagram";
import { PIPELINE_COPY } from "./copy";
import { PipelineScrollArea } from "./scroll-shell";
import {
  DESIGN_FOLDER_TITLE,
  briefDocContent,
  dispatchComment,
  parsePipelineState,
  pipelineIssueDescription,
  pipelinePath,
  resolvePipelineAgents,
  resolvePipelineFolders,
  type PipelineDraft,
} from "./model";

const PRIORITIES: IssuePriority[] = ["urgent", "high", "medium", "low", "none"];

interface StartedPipeline {
  issueId: string;
  identifier: string;
  briefDocId: string;
  researcherDispatched: boolean;
}

/**
 * Starts a pipeline: a research brief doc, the requirement issue that carries
 * it, and the comment that hands the research stage to Researcher. The flow
 * diagram above the form shows what the pipeline will do, so the form is
 * filling in the first stage rather than a blank page.
 */
export function RequirementPipelinePage() {
  const wsId = useWorkspaceId();
  const slug = useWorkspaceSlug();
  const paths = useWorkspacePaths();
  const { data: tree } = useQuery(docTreeOptions(wsId));
  const { data: labels } = useQuery(labelListOptions(wsId));
  const { data: properties } = useQuery(propertyListOptions(wsId));
  const { data: agentList } = useQuery(agentListOptions(wsId));
  const createDoc = useCreateDoc();
  const updateDoc = useUpdateDoc();
  const createFolder = useCreateDocFolder();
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
  const [started, setStarted] = useState<StartedPipeline | null>(null);

  const folders = useMemo(() => resolvePipelineFolders(tree), [tree]);
  const agents = useMemo(() => resolvePipelineAgents(agentList ?? []), [agentList]);
  const emptyState = useMemo(() => parsePipelineState([]), []);
  const ready = Boolean(folders.pool && folders.research && folders.prd);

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
    if (!draft.title || !folders.pool || !folders.research || !folders.prd) return;

    setPending(true);
    setError(null);
    setStarted(null);
    try {
      const briefTitle = `${draft.title} 调研简报`;
      const brief = await createDoc.mutateAsync({
        title: briefTitle,
        content: briefDocContent(draft, null),
        folderId: folders.research.id,
      });

      const labelIds = resolveRequirementLabels(labels ?? [], draft.source);
      const issue = await createIssue.mutateAsync({
        title: draft.title,
        description: pipelineIssueDescription(draft, { id: brief.id, title: briefTitle }),
        status: POOL_STATUS,
        priority: draft.priority,
        label_ids: [labelIds.requirement, labelIds.source].filter(
          (id): id is string => typeof id === "string",
        ),
        properties: requirementPropertyValues(
          resolveRequirementProperties(properties ?? [], draft.source),
          draft.targetVersion,
        ),
      });

      await updateDoc.mutateAsync({
        id: brief.id,
        baseRevision: brief.revision,
        content: briefDocContent(draft, issue.identifier),
      });

      // The design folder is not part of the seeded defaults; the pipeline
      // needs it before the designer can file an interaction draft.
      if (!folders.design) {
        await createFolder.mutateAsync({ title: DESIGN_FOLDER_TITLE, parentId: folders.pool.id });
      }

      let researcherDispatched = false;
      if (agents.researcher) {
        const dispatch = dispatchComment("research", {
          issueIdentifier: issue.identifier,
          topic: draft.title,
          agents,
          brief: { id: brief.id, title: briefTitle },
          artifacts: {},
        });
        await api.createComment(issue.id, dispatch);
        researcherDispatched = true;
      }

      setStarted({
        issueId: issue.id,
        identifier: issue.identifier,
        briefDocId: brief.id,
        researcherDispatched,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <PipelineScrollArea>
      <FlowDiagram state={emptyState} />

      <Card className="shadow-none">
        <CardHeader>
          <CardTitle>{PIPELINE_COPY.start.title}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-body text-muted-foreground">
            {PIPELINE_COPY.start.description}
          </p>

          {ready ? (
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
            <p className="text-body text-muted-foreground">{PIPELINE_COPY.start.notSeeded}</p>
          )}

          {error ? (
            <p className="mt-4 text-body text-destructive">
              {PIPELINE_COPY.action.failed}
              {error}
            </p>
          ) : null}

          {started ? (
            <div className="mt-4 flex flex-col gap-2">
              <p className="text-body font-medium">{PIPELINE_COPY.start.created}</p>
              <p className="text-caption text-muted-foreground">
                {started.researcherDispatched
                  ? PIPELINE_COPY.start.createdHint
                  : PIPELINE_COPY.start.missingResearcher}
              </p>
              <div className="flex flex-wrap gap-3">
                {slug ? (
                  <AppLink
                    href={pipelinePath(slug, started.issueId)}
                    className="text-body text-primary hover:underline"
                  >
                    {PIPELINE_COPY.start.openPipeline}
                  </AppLink>
                ) : null}
                <AppLink
                  href={paths.issueDetail(
                    issueRouteRef({ id: started.issueId, identifier: started.identifier }),
                  )}
                  className="text-body text-primary hover:underline"
                >
                  {PIPELINE_COPY.start.openIssue}
                  {PIPELINE_COPY.separator}
                  {started.identifier}
                </AppLink>
                <AppLink
                  href={paths.docDetail(started.briefDocId)}
                  className="text-body text-primary hover:underline"
                >
                  {PIPELINE_COPY.start.openBrief}
                </AppLink>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </PipelineScrollArea>
  );
}
