"use client";

import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { docDetailOptions, useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import { issueTimelineOptions } from "@multica/core/issues";
import type { Project } from "@multica/core/types";
import { AlertCircle, FileText, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import type { WorkbenchRequirement } from "../workbench-model";
import { useAssistantAgent } from "../assistant-picker";
import { askArchitectureAssistant } from "./api";
import { DOCS_COPY } from "./copy";
import {
  ARCHITECTURE_CHAPTERS,
  ARCHITECTURE_DETAILS,
  ARCHITECTURE_SECTIONS,
  applyArchitectureWriteback,
  architectureBaselineDocsFromCatalog,
  assembleArchitectureContext,
  buildArchitectureAssistantMessage,
  buildArchitectureDocContent,
  buildArchitectureUpdateContent,
  buildArchitectureUpstreamRevision,
  buildArchitectureWritebackSuggestions,
  buildLocalArchitectureBody,
  buildLocalArchitectureOutline,
  checkArchitectureDocument,
  defaultArchitectureParams,
  detectArchitectureChanges,
  parseArchitectureChapters,
  parseArchitectureDocMeta,
  setArchitectureDocStatus,
  validateArchitectureParams,
  type ArchitectureChapterKey,
  type ArchitectureContext,
  type ArchitectureDetail,
  type ArchitectureImpactConclusion,
  type ArchitectureParams,
  type ArchitectureSource,
} from "./architecture-model";
import { parseArchitectureImpact } from "./g5-model";
import type { DocsCatalog } from "./model";
import { StageDocEditor, inputClass } from "./stage-doc-editor";
import { useDocsKnowledgeChanges } from "./use-knowledge-base";
import { workshopDiffLines, type WorkshopDiffLine } from "./workshop-model";

export interface ArchitectureBaselinePanelProps {
  wsId: string;
  project: Project;
  catalog: DocsCatalog;
  requirements: readonly WorkbenchRequirement[];
  onRefreshCatalog: () => void;
  onChanged: () => void;
  onOpenStageDoc: (docId: string) => void;
}

type GenerateStep = "params" | "outline" | "body";

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function chapterLabel(key: ArchitectureChapterKey): string {
  return ARCHITECTURE_CHAPTERS.find((chapter) => chapter.key === key)?.label ?? key;
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-label font-medium text-foreground">
        {label}
      </label>
      {children}
      {hint ? <p className="text-caption text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

function sourceKindLabel(kind: ArchitectureSource["kind"]): string {
  switch (kind) {
    case "knowledge":
      return DOCS_COPY.architecture.sourceKindKnowledge;
    case "open_question":
      return DOCS_COPY.architecture.sourceKindOq;
    case "requirement":
      return DOCS_COPY.architecture.sourceKindRequirement;
    case "stage_doc":
      return DOCS_COPY.architecture.sourceKindStageDoc;
    default:
      return DOCS_COPY.architecture.sourceKindMaterial;
  }
}

function SourceGroup({
  label,
  sources,
  onOpenDoc,
}: {
  label: string;
  sources: readonly ArchitectureSource[];
  onOpenDoc?: (docId: string) => void;
}) {
  if (sources.length === 0) return null;
  return (
    <div className="grid gap-1">
      <h4 className="text-caption font-medium text-muted-foreground">{label}</h4>
      <ul className="grid gap-1">
        {sources.map((source) => (
          <li
            key={`${source.kind}-${source.id}`}
            data-architecture-source={source.id}
            data-pending={source.confirmed ? undefined : "true"}
            className={cn(
              "flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border px-2 py-1 text-caption",
              source.confirmed ? "bg-background" : "border-primary/30 bg-primary/5",
            )}
          >
            {source.kind === "stage_doc" && source.docId && onOpenDoc ? (
              <button
                type="button"
                data-architecture-source-open={source.docId}
                title={DOCS_COPY.architecture.sourceOpenHint(source.ref)}
                onClick={() => onOpenDoc(source.docId!)}
                className={cn("rounded-sm font-mono text-primary hover:underline", focusRing())}
              >
                {source.ref}
              </button>
            ) : (
              <span className="font-mono text-muted-foreground">{source.ref}</span>
            )}
            <span className="min-w-0 flex-1 break-words text-label">{source.title}</span>
            <Badge variant={source.confirmed ? "outline" : "secondary"}>
              {source.confirmed
                ? DOCS_COPY.architecture.sourceConfirmed
                : DOCS_COPY.architecture.sourcePending}
            </Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ContextSources({
  context,
  onOpenStageDoc,
}: {
  context: ArchitectureContext;
  onOpenStageDoc?: (docId: string) => void;
}) {
  const total =
    context.knowledge.length +
    context.openQuestions.length +
    context.requirements.length +
    context.stageDocs.length +
    context.materials.length;
  return (
    <section
      aria-label={DOCS_COPY.architecture.sourcesTitle}
      className="grid gap-2 rounded-xl border bg-muted/20 p-3"
    >
      <h3 className="text-label font-semibold">{DOCS_COPY.architecture.sourcesTitle}</h3>
      {total === 0 ? (
        <p className="text-caption text-muted-foreground">{DOCS_COPY.architecture.sourcesEmpty}</p>
      ) : (
        <>
          <SourceGroup label={sourceKindLabel("knowledge")} sources={context.knowledge} />
          <SourceGroup label={sourceKindLabel("open_question")} sources={context.openQuestions} />
          <SourceGroup label={sourceKindLabel("requirement")} sources={context.requirements} />
          <SourceGroup label={sourceKindLabel("stage_doc")} sources={context.stageDocs} onOpenDoc={onOpenStageDoc} />
          <SourceGroup label={sourceKindLabel("material")} sources={context.materials} />
        </>
      )}
      {context.gaps.length > 0 ? (
        <div className="grid gap-1 rounded-lg border border-primary/30 bg-primary/5 p-2">
          <h4 className="text-caption font-medium">{DOCS_COPY.architecture.sourceGapsTitle}</h4>
          <ul className="grid gap-0.5">
            {context.gaps.map((gap) => (
              <li
                key={gap}
                data-architecture-gap={gap}
                className="break-words text-caption text-muted-foreground"
              >
                {gap}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

export function ArchitectureBaselinePanel({
  wsId,
  project,
  catalog,
  requirements,
  onRefreshCatalog,
  onChanged,
  onOpenStageDoc,
}: ArchitectureBaselinePanelProps) {
  const createDoc = useCreateDoc();
  const projectName = catalog.projectName || project.title;
  const assistant = useAssistantAgent({
    wsId,
    requirementKey: project.id,
    kind: "architecture_assistant",
  });
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [params, setParams] = useState<ArchitectureParams>(() => defaultArchitectureParams());
  const [step, setStep] = useState<GenerateStep>("params");
  const [outline, setOutline] = useState("");
  const [body, setBody] = useState("");
  const [title, setTitle] = useState(() => `4A 架构基线 - ${projectName}`.trim());
  const [busy, setBusy] = useState<"outline" | "body" | null>(null);
  const [assistantNotice, setAssistantNotice] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const context = useMemo(
    () =>
      assembleArchitectureContext({
        projectName,
        catalog,
        requirements,
        params,
      }),
    [projectName, catalog, requirements, params],
  );
  const existingDocs = useMemo(() => architectureBaselineDocsFromCatalog(catalog), [catalog]);

  const toggleLayer = (key: ArchitectureChapterKey) => {
    setParams((current) => ({
      ...current,
      layers: { ...current.layers, [key]: !current.layers[key] },
    }));
  };

  const toggleRelated = (id: string) => {
    setParams((current) => ({
      ...current,
      relatedRequirements: current.relatedRequirements.includes(id)
        ? current.relatedRequirements.filter((entry) => entry !== id)
        : [...current.relatedRequirements, id],
    }));
  };

  const generateOutline = async (targetContext: ArchitectureContext) => {
    setError(null);
    setAssistantNotice(null);
    setBusy("outline");
    try {
      const reply = await askArchitectureAssistant({
        projectId: project.id,
        message: buildArchitectureAssistantMessage({ mode: "outline", context: targetContext }),
        agentId: assistant.agentId ?? undefined,
      });
      if (!reply.available) {
        setAssistantNotice(
          `${DOCS_COPY.architecture.assistantUnavailable(reply.reason)}；${DOCS_COPY.architecture.assistantManualHint}`,
        );
        setOutline(buildLocalArchitectureOutline(params));
        return;
      }
      setOutline(reply.reply);
    } catch (sendError) {
      setAssistantNotice(
        `${DOCS_COPY.architecture.assistantFailed}${errorText(sendError)}；${DOCS_COPY.architecture.assistantManualHint}`,
      );
      setOutline(buildLocalArchitectureOutline(params));
    } finally {
      setBusy(null);
    }
  };

  const generateBody = async () => {
    setError(null);
    setAssistantNotice(null);
    setBusy("body");
    try {
      const reply = await askArchitectureAssistant({
        projectId: project.id,
        message: buildArchitectureAssistantMessage({
          mode: "body",
          context,
          outline,
        }),
        agentId: assistant.agentId ?? undefined,
      });
      if (!reply.available) {
        setAssistantNotice(
          `${DOCS_COPY.architecture.assistantUnavailable(reply.reason)}；${DOCS_COPY.architecture.assistantManualHint}`,
        );
        setBody(buildLocalArchitectureBody(context, outline));
        return;
      }
      setBody(reply.reply);
    } catch (sendError) {
      setAssistantNotice(
        `${DOCS_COPY.architecture.assistantFailed}${errorText(sendError)}；${DOCS_COPY.architecture.assistantManualHint}`,
      );
      setBody(buildLocalArchitectureBody(context, outline));
    } finally {
      setBusy(null);
    }
  };

  const submitParams = async (event: FormEvent) => {
    event.preventDefault();
    const problems = validateArchitectureParams(params);
    if (problems.length > 0) {
      setError(problems.join(" "));
      return;
    }
    setError(null);
    setNotice(null);
    setStep("outline");
    await generateOutline(context);
  };

  const confirmOutline = async () => {
    setError(null);
    setNotice(null);
    setStep("body");
    await generateBody();
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    if (!title.trim()) {
      setError(DOCS_COPY.architecture.titleRequired);
      return;
    }
    if (!body.trim()) {
      setError(DOCS_COPY.architecture.bodyRequired);
      return;
    }
    const folderId = catalog.tree.folders.stages.id;
    if (!folderId) {
      setError(DOCS_COPY.noStagesFolder);
      return;
    }
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const content = buildArchitectureDocContent({
        projectName,
        params,
        context,
        body,
        status: "AI 草稿",
      });
      const created = await createDoc.mutateAsync({
        title: title.trim(),
        content,
        folderId,
        message: "4A 架构基线创建",
      });
      setSelectedDocId(created.id);
      setNotice(DOCS_COPY.architecture.createdNotice(title.trim()));
      onRefreshCatalog();
      onChanged();
    } catch (createError) {
      setError(`${DOCS_COPY.architecture.createFailed}${errorText(createError)}`);
    } finally {
      setCreating(false);
    }
  };

  const startNew = () => {
    setSelectedDocId(null);
    setStep("params");
    setOutline("");
    setBody("");
    setAssistantNotice(null);
    setError(null);
    setNotice(null);
    setParams(defaultArchitectureParams());
    setTitle(`4A 架构基线 - ${projectName}`.trim());
  };

  if (selectedDocId) {
    return (
      <div data-architecture-baseline className="grid min-h-0 gap-4">
        <ReviewPanel
          key={selectedDocId}
          wsId={wsId}
          projectId={project.id}
          catalog={catalog}
          requirements={requirements}
          docId={selectedDocId}
          onRefreshCatalog={onRefreshCatalog}
          onChanged={onChanged}
          onOpenStageDoc={onOpenStageDoc}
          onBack={startNew}
        />
      </div>
    );
  }

  return (
    <div data-architecture-baseline className="grid min-h-0 gap-4">
      <div>
        <h2 className="font-heading text-title-sm font-semibold">
          {DOCS_COPY.architecture.title}
        </h2>
        <p className="mt-1 text-caption text-muted-foreground">{DOCS_COPY.architecture.hint}</p>
      </div>

      {notice ? (
        <p
          role="status"
          className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground"
        >
          {notice}
        </p>
      ) : null}

      <section
        aria-label={DOCS_COPY.architecture.existingTitle}
        className="grid gap-2 rounded-xl border bg-card p-3"
      >
        <h3 className="text-label font-semibold">{DOCS_COPY.architecture.existingTitle}</h3>
        {existingDocs.length === 0 ? (
          <p className="text-caption text-muted-foreground">
            {DOCS_COPY.architecture.existingEmpty}
          </p>
        ) : (
          <ul className="grid gap-1.5 sm:grid-cols-2">
            {existingDocs.map((doc) => (
              <li key={doc.docId ?? doc.docTitle}>
                <button
                  type="button"
                  data-architecture-doc-item={doc.docId ?? doc.docTitle}
                  disabled={!doc.docId}
                  onClick={() => doc.docId && setSelectedDocId(doc.docId)}
                  className={cn(
                    "flex w-full min-w-0 items-center justify-between gap-2 rounded-lg border bg-background px-3 py-2 text-left text-label transition-colors duration-150",
                    "hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-60",
                    focusRing(),
                    "motion-reduce:transition-none",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 break-words">{doc.docTitle}</span>
                  </span>
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {DOCS_COPY.docRevision(doc.revision ?? 0)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {step === "params" ? (
        <form
          aria-label={DOCS_COPY.architecture.paramsTitle}
          onSubmit={submitParams}
          className="grid gap-4 rounded-xl border bg-card p-4"
        >
          <div>
            <h3 className="text-label font-semibold">{DOCS_COPY.architecture.paramsTitle}</h3>
            <p className="mt-0.5 text-caption text-muted-foreground">
              {DOCS_COPY.architecture.paramsHint}
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="architecture-audience" label={DOCS_COPY.architecture.audienceLabel}>
              <input
                id="architecture-audience"
                value={params.audience}
                onChange={(event) =>
                  setParams((current) => ({ ...current, audience: event.target.value }))
                }
                className={inputClass}
              />
            </Field>
            <Field id="architecture-detail" label={DOCS_COPY.architecture.detailLabel}>
              <select
                id="architecture-detail"
                value={params.detail}
                onChange={(event) =>
                  setParams((current) => ({
                    ...current,
                    detail: event.target.value as ArchitectureDetail,
                  }))
                }
                className={inputClass}
              >
                {ARCHITECTURE_DETAILS.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <fieldset className="grid gap-1.5 rounded-lg border p-3">
            <legend className="px-1 text-label font-medium">
              {DOCS_COPY.architecture.layersLabel}
            </legend>
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.architecture.layersHint}
            </p>
            <div className="grid gap-1 sm:grid-cols-2">
              {ARCHITECTURE_CHAPTERS.map((chapter) => (
                <label key={chapter.key} className="flex min-w-0 items-center gap-2 text-label">
                  <input
                    type="checkbox"
                    data-architecture-layer={chapter.key}
                    checked={params.layers[chapter.key]}
                    onChange={() => toggleLayer(chapter.key)}
                  />
                  <span>{chapter.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          {assistant.picker}
          <Field id="architecture-instruction" label={DOCS_COPY.architecture.instructionLabel}>
            <Textarea
              id="architecture-instruction"
              value={params.instruction}
              onChange={(event) =>
                setParams((current) => ({ ...current, instruction: event.target.value }))
              }
              rows={2}
              placeholder={DOCS_COPY.architecture.instructionPlaceholder}
              className="text-caption"
            />
          </Field>
          <fieldset className="grid gap-1.5 rounded-lg border p-3">
            <legend className="px-1 text-label font-medium">
              {DOCS_COPY.architecture.relatedLabel}
            </legend>
            {requirements.length === 0 ? (
              <p className="text-caption text-muted-foreground">
                {DOCS_COPY.architecture.relatedEmpty}
              </p>
            ) : (
              <div className="grid max-h-36 gap-1 overflow-y-auto sm:grid-cols-2">
                {requirements.map((row) => (
                  <label key={row.id} className="flex min-w-0 items-center gap-2 text-label">
                    <input
                      type="checkbox"
                      data-architecture-requirement={row.id}
                      checked={params.relatedRequirements.includes(row.id)}
                      onChange={() => toggleRelated(row.id)}
                    />
                    <span className="min-w-0 break-words">
                      <span className="mr-1 font-mono text-caption text-muted-foreground">
                        {row.id}
                      </span>
                      {row.title}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <ContextSources context={context} onOpenStageDoc={onOpenStageDoc} />
          {error ? <ErrorLine>{error}</ErrorLine> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={busy !== null}>
              {DOCS_COPY.architecture.confirmParams}
            </Button>
          </div>
        </form>
      ) : null}

      {step === "outline" ? (
        <section
          aria-label={DOCS_COPY.architecture.outlineTitle}
          className="grid gap-3 rounded-xl border bg-card p-4"
        >
          <div>
            <h3 className="text-label font-semibold">{DOCS_COPY.architecture.outlineTitle}</h3>
            <p className="mt-0.5 text-caption text-muted-foreground">
              {DOCS_COPY.architecture.outlineHint}
            </p>
          </div>
          {assistantNotice ? (
            <p
              role="status"
              data-assistant-notice
              className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-caption"
            >
              {assistantNotice}
            </p>
          ) : null}
          <Field id="architecture-outline" label={DOCS_COPY.architecture.outlineLabel}>
            <Textarea
              id="architecture-outline"
              aria-label={DOCS_COPY.architecture.outlineLabel}
              value={outline}
              onChange={(event) => setOutline(event.target.value)}
              rows={10}
              className="font-mono text-caption"
            />
          </Field>
          <ContextSources context={context} onOpenStageDoc={onOpenStageDoc} />
          {error ? <ErrorLine>{error}</ErrorLine> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void generateOutline(context)}
            >
              {busy === "outline" ? (
                <LoaderCircle
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
              {busy === "outline"
                ? DOCS_COPY.architecture.generatingOutline
                : DOCS_COPY.architecture.generateOutline}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy !== null}
              onClick={() => void confirmOutline()}
            >
              {DOCS_COPY.architecture.confirmOutline}
            </Button>
          </div>
        </section>
      ) : null}

      {step === "body" ? (
        <form
          aria-label={DOCS_COPY.architecture.bodyTitle}
          onSubmit={submitCreate}
          className="grid gap-3 rounded-xl border bg-card p-4"
        >
          <div>
            <h3 className="text-label font-semibold">{DOCS_COPY.architecture.bodyTitle}</h3>
            <p className="mt-0.5 text-caption text-muted-foreground">
              {DOCS_COPY.architecture.bodyHint}
            </p>
          </div>
          {assistantNotice ? (
            <p
              role="status"
              data-assistant-notice
              className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-caption"
            >
              {assistantNotice}
            </p>
          ) : null}
          <Field id="architecture-doc-title" label={DOCS_COPY.architecture.docTitleLabel}>
            <input
              id="architecture-doc-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className={inputClass}
            />
          </Field>
          <Field id="architecture-body" label={DOCS_COPY.architecture.bodyLabel}>
            <Textarea
              id="architecture-body"
              aria-label={DOCS_COPY.architecture.bodyLabel}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={16}
              className="min-h-64 font-mono text-caption"
            />
          </Field>
          {error ? <ErrorLine>{error}</ErrorLine> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy !== null || creating}
              onClick={() => void generateBody()}
            >
              {busy === "body" ? (
                <LoaderCircle
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
              {busy === "body"
                ? DOCS_COPY.architecture.generatingBody
                : DOCS_COPY.architecture.generateBody}
            </Button>
            <Button type="submit" size="sm" disabled={busy !== null || creating}>
              {creating ? (
                <LoaderCircle
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
              {creating
                ? DOCS_COPY.architecture.creatingDoc
                : DOCS_COPY.architecture.createDoc}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

function ReviewPanel({
  wsId,
  projectId,
  catalog,
  requirements,
  docId,
  onRefreshCatalog,
  onChanged,
  onOpenStageDoc,
  onBack,
}: {
  wsId: string;
  projectId: string;
  catalog: DocsCatalog;
  requirements: readonly WorkbenchRequirement[];
  docId: string;
  onRefreshCatalog: () => void;
  onChanged: () => void;
  onOpenStageDoc: (docId: string) => void;
  onBack: () => void;
}) {
  const detail = useQuery({
    ...docDetailOptions(wsId, docId),
    enabled: Boolean(docId),
  });
  const updateDoc = useUpdateDoc();
  const knowledgeChanges = useDocsKnowledgeChanges(wsId, projectId, true);
  const assistant = useAssistantAgent({
    wsId,
    requirementKey: projectId,
    kind: "architecture_assistant",
  });
  const [statusBusy, setStatusBusy] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateInstruction, setUpdateInstruction] = useState("");
  const [pendingUpdate, setPendingUpdate] = useState<{
    baseRevision: number;
    nextContent: string;
    diff: WorkshopDiffLine[];
    affectedChapters: ArchitectureChapterKey[];
  } | null>(null);
  const [assistantText, setAssistantText] = useState<string | null>(null);
  const [assistantNotice, setAssistantNotice] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [writebackBusy, setWritebackBusy] = useState(false);
  const [writebackSelected, setWritebackSelected] = useState<string[]>([]);

  const meta = detail.data ? parseArchitectureDocMeta(detail.data.content) : null;
  const relatedSet = new Set((meta?.relatedRequirements ?? []).map((id) => id.toUpperCase()));
  const timelineRows = requirements
    .filter((row) => relatedSet.size === 0 || relatedSet.has(row.id.toUpperCase()))
    .slice(0, 8);
  const timelines = useQueries({
    queries: timelineRows.map((row) => ({
      ...issueTimelineOptions(row.issueId ?? row.id),
      staleTime: 0,
    })),
  });
  const impacts: ArchitectureImpactConclusion[] = [];
  timelineRows.forEach((row, index) => {
    const data = (timelines[index]?.data ?? []) as unknown as {
      type?: string;
      content?: string | null;
      created_at: string;
    }[];
    const comments = data
      .filter((entry) => entry.type === "comment")
      .map((entry) => ({ content: entry.content ?? "", created_at: entry.created_at }));
    const marker = parseArchitectureImpact(comments, row.id);
    if (!marker || !marker.changed) return;
    impacts.push({
      requirementId: row.id,
      changed: true,
      conclusion: marker.conclusion,
      prdRef:
        marker.prdDocId && marker.prdRevision !== null
          ? `${marker.prdDocId}@${marker.prdRevision}`
          : undefined,
      uedRef:
        marker.uedDocId && marker.uedRevision !== null
          ? `${marker.uedDocId}@${marker.uedRevision}`
          : undefined,
    });
  });

  if (detail.isLoading) {
    return (
      <div
        role="status"
        className="flex items-center gap-2 rounded-xl border border-dashed p-4 text-caption text-muted-foreground"
      >
        <LoaderCircle
          className="size-3.5 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
        {DOCS_COPY.loadingKnowledgeBase}
      </div>
    );
  }
  if (detail.isError) {
    return (
      <ErrorLine>
        {`${DOCS_COPY.loadKnowledgeBaseFailed}：${errorText(detail.error)}`}
      </ErrorLine>
    );
  }
  if (!detail.data || !meta) {
    return <p className="text-caption text-muted-foreground">{DOCS_COPY.docNoContent}</p>;
  }

  const layers = {
    business: meta.layers.includes("business"),
    application: meta.layers.includes("application"),
    data: meta.layers.includes("data"),
    technology: meta.layers.includes("technology"),
  };
  const detailValue = (ARCHITECTURE_DETAILS as readonly string[]).includes(meta.detail)
    ? (meta.detail as ArchitectureDetail)
    : "中等";
  const params = defaultArchitectureParams({
    audience: meta.audience || "项目组 / 研发与业务负责人",
    detail: detailValue,
    layers,
    relatedRequirements: meta.relatedRequirements,
    instruction: "",
  });
  const baseline = {
    docId,
    title: detail.data.title,
    revision: detail.data.revision,
    content: detail.data.content,
  };
  const context: ArchitectureContext = {
    ...assembleArchitectureContext({
      projectName: meta.project || catalog.projectName,
      catalog,
      requirements,
      params,
    }),
    baseline,
  };
  const changes = detectArchitectureChanges({
    baseline,
    catalog,
    requirements,
    knowledgeChanges,
    impacts,
  });
  const chapters = parseArchitectureChapters(detail.data.content);
  const check = checkArchitectureDocument({
    meta,
    content: detail.data.content,
    catalog,
    context,
  });
  const suggestions = buildArchitectureWritebackSuggestions({
    changes,
    context,
    catalog,
    baselineDocId: docId,
    assistantText: assistantText ?? undefined,
  });

  const changeStatus = async (status: "待审" | "已定稿") => {
    if (statusBusy) return;
    setStatusBusy(true);
    setError(null);
    setNotice(null);
    try {
      const latest = await api.getDoc(docId);
      const nextContent = setArchitectureDocStatus(latest.content, status);
      await updateDoc.mutateAsync({
        id: docId,
        baseRevision: latest.revision,
        content: nextContent,
        message: `4A 架构基线状态更新为 ${status}`,
      });
      setNotice(DOCS_COPY.architecture.statusUpdated(status));
      await detail.refetch();
      onRefreshCatalog();
      onChanged();
    } catch (statusError) {
      setError(`${DOCS_COPY.architecture.statusUpdateFailed}${errorText(statusError)}`);
    } finally {
      setStatusBusy(false);
    }
  };

  const generateUpdate = async () => {
    if (updateBusy) return;
    if (!changes.changed) {
      setNotice(DOCS_COPY.architecture.updateNoChanges);
      return;
    }
    setUpdateBusy(true);
    setError(null);
    setNotice(null);
    setAssistantNotice(null);
    let assistantReply: string | undefined;
    let replyText: string | null = null;
    try {
      const latest = await api.getDoc(docId);
      const latestMeta = parseArchitectureDocMeta(latest.content);
      const latestContext: ArchitectureContext = {
        ...context,
        baseline: {
          docId,
          title: detail.data!.title,
          revision: latest.revision,
          content: latest.content,
        },
      };
      try {
        const reply = await askArchitectureAssistant({
          projectId,
          message: buildArchitectureAssistantMessage({
            mode: "update",
            context: latestContext,
            body: latestMeta.body,
            changes: changes.items,
            instruction: updateInstruction.trim(),
          }),
          agentId: assistant.agentId ?? undefined,
        });
        if (reply.available) {
          assistantReply = reply.reply;
          replyText = reply.reply;
        } else {
          setAssistantNotice(
            `${DOCS_COPY.architecture.assistantUnavailable(reply.reason)}；${DOCS_COPY.architecture.assistantManualHint}`,
          );
        }
      } catch (sendError) {
        setAssistantNotice(
          `${DOCS_COPY.architecture.assistantFailed}${errorText(sendError)}；${DOCS_COPY.architecture.assistantManualHint}`,
        );
      }
      const next = buildArchitectureUpdateContent({
        existingContent: latest.content,
        context: latestContext,
        changes: changes.items,
        upstreamRevision: buildArchitectureUpstreamRevision(latestContext),
        assistantReply,
        addRequirements: changes.items
          .filter((item) => item.kind === "requirement")
          .map((item) => item.id),
        addKnowledgeIds: [
          ...latestContext.knowledge.map((source) => source.id),
          ...latestContext.openQuestions.map((source) => source.id),
        ],
      });
      setAssistantText(replyText);
      if (!next.changed) {
        setPendingUpdate(null);
        setNotice(DOCS_COPY.architecture.updateNoChanges);
        return;
      }
      setPendingUpdate({
        baseRevision: latest.revision,
        nextContent: next.content,
        diff: workshopDiffLines(latest.content, next.content),
        affectedChapters: next.affectedChapters,
      });
    } catch (updateError) {
      setError(`${DOCS_COPY.architecture.updateFailed}${errorText(updateError)}`);
    } finally {
      setUpdateBusy(false);
    }
  };

  const applyUpdate = async () => {
    if (!pendingUpdate || updateBusy) return;
    setUpdateBusy(true);
    setError(null);
    setNotice(null);
    try {
      await updateDoc.mutateAsync({
        id: docId,
        baseRevision: pendingUpdate.baseRevision,
        content: pendingUpdate.nextContent,
        message: "4A 架构基线增量更新",
      });
      setPendingUpdate(null);
      setUpdateInstruction("");
      setNotice(DOCS_COPY.architecture.updateApplied);
      await detail.refetch();
      onRefreshCatalog();
      onChanged();
    } catch {
      setPendingUpdate(null);
      try {
        const latest = await api.getDoc(docId);
        setNotice(DOCS_COPY.architecture.updateConflict(latest.revision));
        await detail.refetch();
      } catch (conflictError) {
        setError(`${DOCS_COPY.architecture.updateApplyFailed}${errorText(conflictError)}`);
      }
    } finally {
      setUpdateBusy(false);
    }
  };

  const toggleWriteback = (key: string) => {
    setWritebackSelected((current) =>
      current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key],
    );
  };

  const applyWritebacks = async () => {
    if (writebackBusy) return;
    const picked = suggestions.filter((item) => writebackSelected.includes(item.key));
    if (picked.length === 0) {
      setError(DOCS_COPY.architecture.writebackRequired);
      return;
    }
    setWritebackBusy(true);
    setError(null);
    setNotice(null);
    try {
      const byDoc = new Map<string, typeof picked>();
      for (const suggestion of picked) {
        const list = byDoc.get(suggestion.docId) ?? [];
        list.push(suggestion);
        byDoc.set(suggestion.docId, list);
      }
      for (const [targetDocId, group] of byDoc) {
        const latest = await api.getDoc(targetDocId);
        let content = latest.content;
        for (const suggestion of group) {
          content = applyArchitectureWriteback({ suggestion, currentContent: content });
        }
        await updateDoc.mutateAsync({
          id: targetDocId,
          baseRevision: latest.revision,
          content,
          message: `4A 架构基线知识回写 ${group.map((item) => item.entryId).join("、")}`,
        });
      }
      setWritebackSelected([]);
      setNotice(DOCS_COPY.architecture.writebackApplied(picked.length));
      onRefreshCatalog();
      onChanged();
    } catch (writebackError) {
      setError(`${DOCS_COPY.architecture.writebackFailed}${errorText(writebackError)}`);
    } finally {
      setWritebackBusy(false);
    }
  };

  return (
    <section
      aria-label={DOCS_COPY.architecture.reviewTitle}
      data-architecture-review={docId}
      data-architecture-status={meta.status}
      className="grid gap-4 rounded-xl border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words font-heading text-title-sm font-semibold">
            {detail.data.title}
          </h3>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Badge variant={meta.status === "已定稿" ? "secondary" : "outline"}>{meta.status}</Badge>
            <span className="text-caption text-muted-foreground">
              {DOCS_COPY.docRevision(detail.data.revision)}
            </span>
            <Badge variant="outline">{meta.docType}</Badge>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={onBack}>
            {DOCS_COPY.architecture.backToList}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenStageDoc(docId)}
          >
            {DOCS_COPY.architecture.openStageDocs}
          </Button>
        </div>
      </div>

      {notice ? (
        <p
          role="status"
          className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground"
        >
          {notice}
        </p>
      ) : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}

      <section
        aria-label={DOCS_COPY.architecture.metaTitle}
        className="grid gap-2 rounded-lg border bg-muted/20 p-3"
      >
        <h4 className="text-label font-semibold">{DOCS_COPY.architecture.metaTitle}</h4>
        <dl className="grid gap-1 text-caption sm:grid-cols-2">
          <MetaRow label={DOCS_COPY.architecture.metaProject} value={meta.project} />
          <MetaRow label={DOCS_COPY.architecture.metaType} value={meta.docType} />
          <MetaRow label={DOCS_COPY.architecture.metaStatus} value={meta.status} />
          <MetaRow label={DOCS_COPY.architecture.metaAudience} value={meta.audience} />
          <MetaRow
            label={DOCS_COPY.architecture.metaLayers}
            value={meta.layers.map(chapterLabel).join("、")}
          />
          <MetaRow
            label={DOCS_COPY.architecture.metaRelated}
            value={meta.relatedRequirements.join("、")}
          />
          <MetaRow
            label={DOCS_COPY.architecture.metaKnowledge}
            value={meta.sourceKnowledgeIds.join("、")}
          />
          <MetaRow label={DOCS_COPY.architecture.metaUpstream} value={meta.upstreamRevision} />
          <MetaRow label={DOCS_COPY.architecture.metaGeneration} value={meta.generationMethod} />
        </dl>
      </section>

      <section
        aria-label={DOCS_COPY.architecture.chaptersTitle}
        className="grid gap-2 rounded-lg border bg-muted/20 p-3"
      >
        <div>
          <h4 className="text-label font-semibold">{DOCS_COPY.architecture.chaptersTitle}</h4>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {DOCS_COPY.architecture.chaptersHint}
          </p>
        </div>
        <ul className="grid gap-1.5 sm:grid-cols-2">
          {chapters.map((chapter) => (
            <li
              key={chapter.key}
              data-architecture-chapter={chapter.key}
              data-chapter-present={chapter.present ? "true" : "false"}
              className="grid gap-0.5 rounded-lg border bg-background px-2.5 py-2 text-caption"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">{chapter.label}</span>
                {chapter.present ? (
                  <Badge variant="outline">
                    {`${Object.keys(chapter.sections).length}/${ARCHITECTURE_SECTIONS.length}`}
                  </Badge>
                ) : (
                  <Badge variant="secondary">{DOCS_COPY.architecture.chapterMissing}</Badge>
                )}
              </span>
              {chapter.present && chapter.missingSections.length > 0 ? (
                <span className="text-destructive">
                  {DOCS_COPY.architecture.sectionsMissing(chapter.missingSections.join("、"))}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section
        aria-label={DOCS_COPY.architecture.checkTitle}
        className="grid gap-2 rounded-lg border bg-muted/20 p-3"
      >
        <h4 className="text-label font-semibold">{DOCS_COPY.architecture.checkTitle}</h4>
        {check.issues.length === 0 ? (
          <p role="status" className="text-caption text-muted-foreground">
            {DOCS_COPY.architecture.checkOk}
          </p>
        ) : (
          <ul className="grid gap-1">
            {check.issues.map((issue) => (
              <li
                key={`${issue.kind}-${issue.message}`}
                data-architecture-check-kind={issue.kind}
                data-check-severity={issue.severity}
                className={cn(
                  "break-words text-caption",
                  issue.severity === "warning" ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {DOCS_COPY.architecture.checkIssuePrefix}
                {issue.message}
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-2">
        {meta.status === "AI 草稿" ? (
          <Button
            type="button"
            size="sm"
            disabled={statusBusy}
            onClick={() => void changeStatus("待审")}
          >
            {DOCS_COPY.architecture.submitReview}
          </Button>
        ) : null}
        {meta.status === "待审" ? (
          <Button
            type="button"
            size="sm"
            disabled={statusBusy}
            onClick={() => void changeStatus("已定稿")}
          >
            {DOCS_COPY.architecture.finalize}
          </Button>
        ) : null}
        {meta.status === "已定稿" ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={statusBusy}
            onClick={() => void changeStatus("待审")}
          >
            {DOCS_COPY.architecture.reopenReview}
          </Button>
        ) : null}
      </div>

      <section
        aria-label={DOCS_COPY.architecture.changesTitle}
        className="grid gap-2 rounded-lg border bg-muted/20 p-3"
      >
        <div>
          <h4 className="text-label font-semibold">{DOCS_COPY.architecture.changesTitle}</h4>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {DOCS_COPY.architecture.changesHint}
          </p>
        </div>
        <p
          role="status"
          data-architecture-change-summary
          className="text-caption text-muted-foreground"
        >
          {changes.changed ? changes.summary : DOCS_COPY.architecture.changesEmpty}
        </p>
        {changes.items.length > 0 ? (
          <ul className="grid gap-1" data-architecture-change-list>
            {changes.items.map((item) => (
              <li
                key={`${item.kind}-${item.id}-${item.operation}`}
                data-architecture-change={item.id}
                data-change-operation={item.operation}
                className="grid gap-0.5 rounded-lg border bg-background px-2.5 py-2 text-caption"
              >
                <span className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline">
                    {DOCS_COPY.architecture.changeOperation[item.operation]}
                  </Badge>
                  <span className="font-medium text-foreground">{item.title}</span>
                  <span className="font-mono text-muted-foreground">
                    {DOCS_COPY.architecture.changeRange(item.fromRevision, item.toRevision)}
                  </span>
                </span>
                <span className="break-words text-muted-foreground">{item.reason}</span>
                <span className="break-words text-muted-foreground">
                  {`${item.basisRef} · ${DOCS_COPY.architecture.changeAffected(
                    item.affectedChapters.map(chapterLabel).join("、"),
                  )}`}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {assistant.picker}
        <Field
          id={`architecture-update-instruction-${docId}`}
          label={DOCS_COPY.architecture.updateInstructionLabel}
        >
          <Textarea
            id={`architecture-update-instruction-${docId}`}
            aria-label={DOCS_COPY.architecture.updateInstructionLabel}
            value={updateInstruction}
            onChange={(event) => setUpdateInstruction(event.target.value)}
            rows={2}
            placeholder={DOCS_COPY.architecture.updateInstructionPlaceholder}
            className="text-caption"
          />
        </Field>
        {assistantNotice ? (
          <p
            role="status"
            data-assistant-notice
            className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-caption"
          >
            {assistantNotice}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={updateBusy || !changes.changed}
            onClick={() => void generateUpdate()}
          >
            {updateBusy ? (
              <LoaderCircle
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : null}
            {updateBusy
              ? DOCS_COPY.architecture.generatingUpdate
              : DOCS_COPY.architecture.generateUpdate}
          </Button>
        </div>
        {pendingUpdate ? (
          <div className="grid gap-2 rounded-lg border bg-background p-2">
            <h5 className="text-caption font-medium">
              {DOCS_COPY.architecture.updateDraftTitle}
            </h5>
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.architecture.updateDraftHint}
            </p>
            <p
              data-architecture-affected-chapters
              className="text-caption text-muted-foreground"
            >
              {DOCS_COPY.architecture.affectedChapters(
                pendingUpdate.affectedChapters.map(chapterLabel).join("、"),
              )}
            </p>
            <div
              role="group"
              aria-label={DOCS_COPY.architecture.updateDraftTitle}
              className="grid max-h-56 gap-0.5 overflow-auto rounded-md border bg-muted/20 p-2 font-mono text-caption"
            >
              {pendingUpdate.diff.map((line, index) => (
                <span
                  key={`${line.kind}-${index}`}
                  data-diff-kind={line.kind}
                  className={cn(
                    "whitespace-pre-wrap break-words",
                    line.kind === "add"
                      ? "text-foreground"
                      : line.kind === "remove"
                        ? "text-destructive line-through"
                        : "text-muted-foreground",
                  )}
                >
                  {line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  "}
                  {line.text}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={updateBusy}
                onClick={() => void applyUpdate()}
              >
                {updateBusy
                  ? DOCS_COPY.architecture.applyingUpdate
                  : DOCS_COPY.architecture.applyUpdate}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={updateBusy}
                onClick={() => setPendingUpdate(null)}
              >
                {DOCS_COPY.architecture.discardUpdate}
              </Button>
            </div>
          </div>
        ) : null}
      </section>

      <section
        aria-label={DOCS_COPY.architecture.writebackTitle}
        data-architecture-writeback
        className="grid gap-2 rounded-lg border bg-muted/20 p-3"
      >
        <div>
          <h4 className="text-label font-semibold">{DOCS_COPY.architecture.writebackTitle}</h4>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {DOCS_COPY.architecture.writebackHint}
          </p>
        </div>
        {suggestions.length === 0 ? (
          <p className="text-caption text-muted-foreground">
            {DOCS_COPY.architecture.writebackEmpty}
          </p>
        ) : (
          <>
            <ul className="grid gap-1.5">
              {suggestions.map((suggestion) => {
                const checked = writebackSelected.includes(suggestion.key);
                return (
                  <li
                    key={suggestion.key}
                    data-writeback-suggestion={suggestion.entryId}
                    data-writeback-conflict={suggestion.conflict ? "true" : undefined}
                    className={cn(
                      "grid gap-1 rounded-lg border bg-background px-2.5 py-2 text-caption",
                      suggestion.conflict ? "border-destructive/40" : "",
                    )}
                  >
                    <label className="flex min-w-0 items-start gap-2">
                      <input
                        type="checkbox"
                        aria-label={DOCS_COPY.architecture.writebackSelect(suggestion.entryId)}
                        checked={checked}
                        onChange={() => toggleWriteback(suggestion.key)}
                      />
                      <span className="min-w-0 grid gap-0.5">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-muted-foreground">
                            {suggestion.entryId}
                          </span>
                          <span className="font-medium text-foreground">{suggestion.title}</span>
                          <Badge variant="outline">
                            {suggestion.kind === "oq"
                              ? DOCS_COPY.architecture.writebackKindOq
                              : suggestion.kind === "update"
                                ? DOCS_COPY.architecture.writebackKindUpdate
                                : DOCS_COPY.architecture.writebackKindNew}
                          </Badge>
                          <Badge variant="outline">{suggestion.categoryTitle}</Badge>
                        </span>
                        <span className="break-words text-muted-foreground">
                          {suggestion.content}
                        </span>
                        <span className="break-words text-muted-foreground">
                          {`来源：${suggestion.source}`}
                        </span>
                        {suggestion.existingStatus ? (
                          <span className="text-muted-foreground">
                            {DOCS_COPY.architecture.writebackExisting(suggestion.existingStatus)}
                          </span>
                        ) : null}
                        {suggestion.conflict && suggestion.conflictReason ? (
                          <span className="text-destructive">
                            {DOCS_COPY.architecture.writebackConflict(suggestion.conflictReason)}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={writebackBusy || writebackSelected.length === 0}
                onClick={() => void applyWritebacks()}
              >
                {writebackBusy ? (
                  <LoaderCircle
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : null}
                {writebackBusy
                  ? DOCS_COPY.architecture.writebackApplying
                  : DOCS_COPY.architecture.writebackApply(writebackSelected.length)}
              </Button>
            </div>
          </>
        )}
      </section>

      <section
        aria-label={DOCS_COPY.docEditorLabel}
        className="grid gap-2 rounded-lg border bg-muted/20 p-3"
      >
        <StageDocEditor
          key={`${docId}-${detail.data.revision}`}
          wsId={wsId}
          docId={docId}
          onSaved={() => {
            setNotice(DOCS_COPY.architecture.saveNotice);
            void detail.refetch();
            onRefreshCatalog();
            onChanged();
          }}
        />
      </section>
    </section>
  );
}

function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-1.5">
      <dt className="shrink-0 text-muted-foreground">{`${label}：`}</dt>
      <dd className="min-w-0 break-words">{value || DOCS_COPY.architecture.metaEmpty}</dd>
    </div>
  );
}
