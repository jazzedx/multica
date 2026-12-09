"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCreateIssue } from "@multica/core/issues";
import { docTreeOptions, useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import { labelListOptions } from "@multica/core/labels/queries";
import { propertyListOptions } from "@multica/core/properties/queries";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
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
import { AppLink } from "@multica/views/navigation";
import { useT } from "@multica/views/i18n";
import {
  POOL_FOLDER_TITLE,
  POOL_STATUS,
  PRD_FOLDER_TITLE,
  RESEARCH_FOLDER_TITLE,
  REQUIREMENT_SOURCES,
  prdDocContent,
  prdDocTitle,
  requirementDescription,
  requirementPropertyValues,
  researchDocContent,
  researchDocTitle,
  resolveRequirementLabels,
  resolveRequirementProperties,
  type RequirementDraft,
  type RequirementSource,
} from "./model";

const PRIORITIES: IssuePriority[] = ["urgent", "high", "medium", "low", "none"];

interface CreatedRequirement {
  issueId: string;
  identifier: string;
  prdDocId: string;
  researchDocId: string;
}

/**
 * Creates a requirement in one pass: the research doc, the PRD that cites it,
 * and the requirement issue that links the PRD — then links the docs back to
 * the issue. Every step awaits the server, so a failure names the step that
 * broke and leaves what was already created reachable.
 */
export function RequirementWizardPage() {
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const { t } = useT("requirements");
  const { data: tree } = useQuery(docTreeOptions(wsId));
  const { data: labels } = useQuery(labelListOptions(wsId));
  const { data: properties } = useQuery(propertyListOptions(wsId));
  const createDoc = useCreateDoc();
  const updateDoc = useUpdateDoc();
  const createIssue = useCreateIssue();

  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<IssuePriority>("medium");
  const [source, setSource] = useState<RequirementSource>("客户");
  const [targetVersion, setTargetVersion] = useState("");
  const [researchTitle, setResearchTitle] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedRequirement | null>(null);

  const folders = useMemo(() => {
    const pool = tree?.folders.find((f) => f.title === POOL_FOLDER_TITLE && !f.parentId);
    return {
      prd: tree?.folders.find((f) => f.title === PRD_FOLDER_TITLE && f.parentId === pool?.id),
      research: tree?.folders.find(
        (f) => f.title === RESEARCH_FOLDER_TITLE && f.parentId === pool?.id,
      ),
    };
  }, [tree]);

  const priorityItems = PRIORITIES.map((value) => ({
    value,
    label: t(($) => $.priority[value]),
  }));
  const sourceItems = REQUIREMENT_SOURCES.map((value) => ({ value, label: value }));

  const ready = Boolean(folders.prd && folders.research);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const draft: RequirementDraft = {
      title: title.trim(),
      priority,
      source,
      targetVersion: targetVersion.trim(),
      researchTitle: researchTitle.trim(),
    };
    if (!draft.title || !folders.prd || !folders.research) return;

    setPending(true);
    setError(null);
    setCreated(null);
    try {
      const prdTitle = prdDocTitle(draft);
      const research = await createDoc.mutateAsync({
        title: researchDocTitle(draft),
        content: researchDocContent(draft, prdTitle, null),
        folderId: folders.research.id,
      });
      const prd = await createDoc.mutateAsync({
        title: prdTitle,
        content: prdDocContent(draft, research.id, null),
        folderId: folders.prd.id,
      });
      const labelIds = resolveRequirementLabels(labels ?? [], draft.source);
      const issue = await createIssue.mutateAsync({
        title: draft.title,
        description: requirementDescription(draft, prdTitle, prd.id),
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
        id: prd.id,
        baseRevision: prd.revision,
        content: prdDocContent(draft, research.id, issue.identifier),
      });
      await updateDoc.mutateAsync({
        id: research.id,
        baseRevision: research.revision,
        content: researchDocContent(draft, prdTitle, prd.id),
      });
      setCreated({
        issueId: issue.id,
        identifier: issue.identifier,
        prdDocId: prd.id,
        researchDocId: research.id,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-6">
      <Card className="shadow-none">
        <CardHeader>
          <CardTitle>{t(($) => $.wizard.title)}</CardTitle>
        </CardHeader>
        <CardContent>
          {ready ? (
            <form className="flex flex-col gap-4" onSubmit={submit}>
              <Field>
                <FieldLabel htmlFor="requirement-title">{t(($) => $.wizard.name)}</FieldLabel>
                <Input
                  id="requirement-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  required
                />
              </Field>

              <Field>
                <FieldLabel>{t(($) => $.wizard.priority)}</FieldLabel>
                <Select
                  items={priorityItems}
                  value={priority}
                  onValueChange={(next) => {
                    if (next) setPriority(next as IssuePriority);
                  }}
                >
                  <SelectTrigger className="w-48" aria-label={t(($) => $.wizard.priority)}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PRIORITIES.map((value) => (
                      <SelectItem key={value} value={value}>
                        {t(($) => $.priority[value])}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <FieldLabel>{t(($) => $.wizard.source)}</FieldLabel>
                <Select
                  items={sourceItems}
                  value={source}
                  onValueChange={(next) => {
                    if (next) setSource(next as RequirementSource);
                  }}
                >
                  <SelectTrigger className="w-48" aria-label={t(($) => $.wizard.source)}>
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
                <FieldLabel htmlFor="requirement-version">
                  {t(($) => $.wizard.target_version)}
                </FieldLabel>
                <Input
                  id="requirement-version"
                  value={targetVersion}
                  onChange={(event) => setTargetVersion(event.target.value)}
                />
              </Field>

              <Field>
                <FieldLabel htmlFor="requirement-research">
                  {t(($) => $.wizard.research_title)}
                </FieldLabel>
                <Input
                  id="requirement-research"
                  value={researchTitle}
                  onChange={(event) => setResearchTitle(event.target.value)}
                />
              </Field>

              <Button type="submit" disabled={pending || !title.trim()}>
                {pending ? t(($) => $.wizard.submitting) : t(($) => $.wizard.submit)}
              </Button>
            </form>
          ) : (
            <p className="text-body text-muted-foreground">{t(($) => $.wizard.not_seeded)}</p>
          )}

          {error ? (
            <p className="mt-4 text-body text-destructive">
              {t(($) => $.wizard.failed, { message: error })}
            </p>
          ) : null}

          {created ? (
            <div className="mt-4 flex flex-col gap-2">
              <p className="text-body font-medium">{t(($) => $.wizard.created)}</p>
              <div className="flex flex-wrap gap-3">
                <AppLink
                  href={paths.issueDetail(issueRouteRef({ id: created.issueId, identifier: created.identifier }))}
                  className="text-body text-primary hover:underline"
                >
                  {t(($) => $.wizard.open_issue, { identifier: created.identifier })}
                </AppLink>
                <AppLink
                  href={paths.docDetail(created.prdDocId)}
                  className="text-body text-primary hover:underline"
                >
                  {t(($) => $.wizard.open_prd)}
                </AppLink>
                <AppLink
                  href={paths.docDetail(created.researchDocId)}
                  className="text-body text-primary hover:underline"
                >
                  {t(($) => $.wizard.open_research)}
                </AppLink>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
