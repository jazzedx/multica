"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { docDetailOptions, docVersionOptions, useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import { issueDetailOptions, issueTimelineOptions, useCreateComment, useUpdateIssue } from "@multica/core/issues";
import type { IssueStatus, Project } from "@multica/core/types";
import { AlertCircle, FileText, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { isWorkbenchTransportError } from "../../workbench-async";
import { parseSpecItems } from "../../collab/analysis-brief";
import { readRootMarkers } from "../../dispatch/markers";
import {
  ANALYSIS_GATE_TITLES,
  analysisArtifacts,
  nextAnalysisGate,
  type AnalysisGateId,
} from "../../lifecycle";
import type { ResearchWorkbenchTarget, WorkbenchRequirement } from "../workbench-model";
import {
  analysisChatComment,
  analysisSessionTurns,
  analysisSplitComment,
  analysisSplitDraftComment,
  buildAnalysisMaterialOptions,
  buildAnalysisPackage,
  buildSplitSourceOptions,
  hasAnalysisSplitConfirmation,
  parseLatestAnalysisSplitDraft,
  type AnalysisAssistantSuggestion,
  type AnalysisSplitDraftSnapshot,
} from "./analysis-model";
import { describeDocsActionError } from "./actionable-error";
import type { DocumentCitation, MaterialUsage } from "./material-model";
import { AnalysisSessionPanel, G2ConfirmationCard } from "./analysis-session";
import { CountCapsule, CountGlossary } from "./count-capsule";
import { summarizeAnalysisCounts } from "./count-model";
import { EpicGateStrip, EpicNextStrip } from "./epic-workspace";
import { chainStageOfRequirement } from "../../stage-chain/model";
import { RequirementStageBadge, RequirementStageTrail } from "../../stage-chain/stage-badge";
import { useAssistantAgent } from "../assistant-picker";
import {
  askAnalysisAssistant,
  createSplitChildren,
  gateProblemsFromError,
  generatePrdDraftWithFallback,
  generateUedDraftWithFallback,
  submitRequirementGate,
} from "./api";
import {
  type SplitChildrenCreateResult,
  type SplitDraftChild,
} from "./split-model";
import { DOCS_COPY } from "./copy";
import { SinglePrimaryAction } from "./guidance";
import {
  G3ConfirmationCard,
  type PrdPendingRevision,
} from "./prd-confirmation";
import {
  diffPrdDocuments,
  g3Precheck,
  generatePrdDraftForRequirement,
  repairPrdContent,
  revisePrdFromFeedback,
  type PrdDraftBundle,
} from "./prd-model";
import { G5ConfirmationCard, type G5PendingRevision } from "./g5-confirmation";
import {
  analyzeArchitectureImpact,
  architectureImpactComment,
  architectureUpstreamText,
  buildArchitectureUpdate,
  buildHandoffManifest,
  diffArchitectureDocuments,
  diffContractDocuments,
  g5Precheck,
  generateArchitectureBaselineDraft,
  generateContractDraftForRequirement,
  parseArchitectureImpact,
  reviseContractFromFeedback,
  type ArchitectureBaseline,
  type G5DocRef,
} from "./g5-model";
import { G4ConfirmationCard, type UedPendingRevision } from "./ued-confirmation";
import {
  diffUedDocuments,
  g4Precheck,
  generateUedDraftForRequirement,
  reviseUedFromFeedback,
  type UedDraftBundle,
} from "./ued-model";
import {
  ANALYSIS_ARTIFACT_CONFIGS,
  allKnowledgeEntries,
  artifactConfig,
  artifactRegistrationComment,
  buildStageDocContent,
  categoryForEntry,
  knowledgeLinkedToRequirement,
  stageDocForRequirement,
  stageDocsForCategory,
  uedSlotsFromContent,
  type AnalysisArtifactKind,
  type DocsCatalog,
  type StageDocCategory,
} from "./model";
import { StageDocEditor, inputClass } from "./stage-doc-editor";
import { formatG3RiskNote, readG3RiskRecord } from "./spec-workspace-model";
import { useDocsKnowledgeChanges } from "./use-knowledge-base";
import {
  buildAnalysisReview,
  buildStaleRevisionDraft,
  analysisReturnComment,
  staleReviewMessage,
  planOverallApproval,
  type ReviewMode,
  type ReviewDocSnapshot,
  type StaleRevisionDraft,
} from "./review-model";
import { AnalysisReviewPanel } from "./analysis-review";
import { GatePrecheckPanel, precheckLocateTarget } from "../p3";
import type { RequirementPrdSource } from "../requirement-context";

const REVIEW_MODE_COPY = {
  label: "评审模式",
  consolidated: "集中评审单",
  strict: "严格模式（逐阶段确认卡）",
} as const;

export interface RequirementAnalysisProps {
  wsId: string;
  project: Project;
  requirement: WorkbenchRequirement;
  /** Parent L0 identifier when this requirement is an L1 split item. */
  parentRequirementId?: string | null;
  /** Explicit artifact generation request issued from the split tree. */
  artifactRequest?: {
    requirementId: string;
    kind: "prd" | "ued";
    nonce: number;
  } | null;
  catalog: DocsCatalog;
  prd: RequirementPrdSource | null;
  onChanged: () => void;
  onRefreshCatalog: () => void;
  onOpenResearchWorkbench: (target: ResearchWorkbenchTarget) => void;
  onOpenStageDoc?: (docId: string) => void;
  onOpenKnowledge?: (categoryKey?: string | null) => void;
  onOpenEvidenceTab?: () => void;
  agentPrompt?: { text: string; nonce: number } | null;
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function isRevisionConflict(error: unknown): boolean {
  const record = error as { status?: unknown; body?: { code?: unknown } } | null;
  if (record?.status === 409) return true;
  const code = record?.body?.code;
  return code === "revision_conflict" || code === "doc_merge_conflict";
}

function ReqMatrix({ content }: { content: string }) {
  const items = useMemo(() => parseSpecItems(content), [content]);
  if (items.length === 0) {
    return (
      <p className="rounded-lg border border-dashed px-3 py-2 text-caption text-muted-foreground">
        {DOCS_COPY.prdMatrixEmpty}
      </p>
    );
  }
  return (
    <section aria-label={DOCS_COPY.prdMatrixTitle} className="grid gap-2">
      <h4 className="text-caption font-medium text-foreground">{DOCS_COPY.prdMatrixTitle}</h4>
      <div className="min-w-0 overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[560px] border-collapse text-caption">
          <thead className="bg-muted/40 text-left text-muted-foreground">
            <tr>
              <th className="px-2 py-1.5 font-medium">{DOCS_COPY.matrixColId}</th>
              <th className="px-2 py-1.5 font-medium">{DOCS_COPY.matrixColTitle}</th>
              <th className="px-2 py-1.5 font-medium">{DOCS_COPY.matrixColPriority}</th>
              <th className="px-2 py-1.5 font-medium">{DOCS_COPY.matrixColStatus}</th>
              <th className="px-2 py-1.5 font-medium">{DOCS_COPY.matrixColRules}</th>
              <th className="px-2 py-1.5 font-medium">{DOCS_COPY.matrixColAcceptance}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} className="border-t">
                <td className="px-2 py-1.5 font-mono text-muted-foreground">{item.id}</td>
                <td className="px-2 py-1.5 font-medium">{item.title}</td>
                <td className="px-2 py-1.5">{item.priority ?? "—"}</td>
                <td className="px-2 py-1.5">
                  <Badge variant="outline">
                    {DOCS_COPY.specStatusLabels[item.status] ?? item.status}
                  </Badge>
                </td>
                <td className="px-2 py-1.5 tabular-nums">{item.businessRules.length}</td>
                <td className="px-2 py-1.5 tabular-nums">{item.acceptanceCriteria.length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function UedSlotsPreview({ content }: { content: string }) {
  const slots = useMemo(() => uedSlotsFromContent(content), [content]);
  return (
    <section aria-label={DOCS_COPY.uedSlotsTitle} className="grid gap-2">
      <h4 className="text-caption font-medium text-foreground">{DOCS_COPY.uedSlotsTitle}</h4>
      {slots.length === 0 ? (
        <p className="rounded-lg border border-dashed px-3 py-2 text-caption text-muted-foreground">
          {DOCS_COPY.uedSlotsEmpty}
        </p>
      ) : (
        <ul className="grid gap-1.5 sm:grid-cols-2">
          {slots.map((slot) => (
            <li key={slot.heading} className="rounded-lg border bg-muted/20 px-3 py-2">
              <p className="text-caption font-medium text-foreground">{slot.heading}</p>
              {slot.items.length === 0 ? (
                <p className="mt-1 text-caption text-muted-foreground">{DOCS_COPY.uedSlotPending}</p>
              ) : (
                <ul className="mt-1 list-disc pl-4 text-caption text-muted-foreground">
                  {slot.items.map((item, index) => (
                    <li key={`${slot.heading}-${index}`} className="break-words">
                      {item}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface CreateStageDocFormProps {
  project: Project;
  requirement: WorkbenchRequirement;
  parentRequirementId?: string | null;
  category: StageDocCategory;
  catalog: DocsCatalog;
  onCreated: (docId: string) => void;
  onCancel: () => void;
  onRefreshCatalog: () => void;
}

function CreateStageDocForm({
  project,
  requirement,
  parentRequirementId = null,
  category,
  catalog,
  onCreated,
  onCancel,
  onRefreshCatalog,
}: CreateStageDocFormProps) {
  const createDoc = useCreateDoc();
  const [title, setTitle] = useState(`${requirement.id} ${category} - ${requirement.title}`);
  const [versionNote, setVersionNote] = useState("v1");
  const [body, setBody] = useState("");
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folderId = catalog.tree.folders.stages.id;
  const entries = useMemo(() => allKnowledgeEntries(catalog), [catalog]);

  const toggle = (id: string) => {
    setSourceIds((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!title.trim()) {
      setError(DOCS_COPY.artifactTitleRequired);
      return;
    }
    if (!folderId) {
      setError(DOCS_COPY.artifactNoStagesFolder);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const content = buildStageDocContent({
        title: title.trim(),
        project: catalog.projectName || project.title,
        relatedRequirements: [requirement.id],
        ...(parentRequirementId
          ? { parentRequirement: parentRequirementId, splitItem: requirement.id }
          : {}),
        category,
        versionNote,
        sourceKnowledgeIds: sourceIds,
        body,
      });
      const created = await createDoc.mutateAsync({
        title: title.trim(),
        content,
        folderId,
        message: `创建阶段文档 ${category}`,
      });
      onRefreshCatalog();
      onCreated(created.id);
    } catch (createError) {
      setError(`${DOCS_COPY.artifactCreateFailed}${errorText(createError)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      aria-label={DOCS_COPY.artifactCreateTitle(category)}
      onSubmit={submit}
      className="grid gap-2 rounded-lg border bg-muted/20 p-3"
    >
      <div className="grid gap-1">
        <label htmlFor="analysis-stage-doc-title" className="text-caption font-medium">
          {DOCS_COPY.artifactTitleLabel}
        </label>
        <input
          id="analysis-stage-doc-title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          className={inputClass}
        />
      </div>
      <div className="grid gap-1">
        <label htmlFor="analysis-stage-doc-version" className="text-caption font-medium">
          {DOCS_COPY.artifactVersionLabel}
        </label>
        <input
          id="analysis-stage-doc-version"
          value={versionNote}
          onChange={(event) => setVersionNote(event.target.value)}
          className={inputClass}
        />
      </div>
      <div className="grid gap-1">
        <label htmlFor="analysis-stage-doc-body" className="text-caption font-medium">
          {DOCS_COPY.artifactBodyLabel}
        </label>
        <Textarea
          id="analysis-stage-doc-body"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={4}
          className="font-mono text-caption"
        />
      </div>
      {entries.length > 0 ? (
        <fieldset className="grid gap-1">
          <legend className="text-caption font-medium">{DOCS_COPY.artifactKnowledgeLabel}</legend>
          <div className="flex max-h-28 flex-wrap gap-2 overflow-y-auto">
            {entries.map((entry) => (
              <label key={entry.id} className="flex items-center gap-1 text-caption">
                <input
                  type="checkbox"
                  checked={sourceIds.includes(entry.id)}
                  onChange={() => toggle(entry.id)}
                />
                <span className="font-mono">{entry.id}</span>
                <span className="min-w-0 break-words">{entry.title}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : null}
          {saving ? DOCS_COPY.artifactCreating : DOCS_COPY.artifactCreateSubmit}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          {DOCS_COPY.cancel}
        </Button>
      </div>
    </form>
  );
}

function ArtifactCard({
  kind,
  wsId,
  project,
  requirement,
  parentRequirementId = null,
  catalog,
  prd,
  markers,
  timelineRefetch,
  onChanged,
  onRefreshCatalog,
}: {
  kind: AnalysisArtifactKind;
  wsId: string;
  project: Project;
  requirement: WorkbenchRequirement;
  parentRequirementId?: string | null;
  catalog: DocsCatalog;
  prd: RequirementPrdSource | null;
  markers: ReturnType<typeof readRootMarkers>;
  timelineRefetch: () => Promise<unknown>;
  onChanged: () => void;
  onRefreshCatalog: () => void;
}) {
  const config = artifactConfig(kind);
  const report = useMemo(() => analysisArtifacts(markers.artifacts), [markers.artifacts]);
  const markerArtifact = report.current[kind];
  const registeredDocId = markerArtifact?.docId ?? null;
  const stageMatch = stageDocForRequirement(catalog.stageDocs, requirement.id, config.category);
  const legacyPrd = kind === "prd" && prd?.id ? { id: prd.id, title: prd.title } : null;
  const initialDocId = registeredDocId ?? stageMatch?.docId ?? legacyPrd?.id ?? "";
  const [docChoice, setDocChoice] = useState<string>("");
  const [creating, setCreating] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const createComment = useCreateComment(requirement.issueId ?? requirement.id);

  useEffect(() => {
    setDocChoice("");
    setCreating(false);
    setNotice(null);
    setError(null);
  }, [requirement.id]);

  const categoryDocs = stageDocsForCategory(catalog.stageDocs, config.category);
  const effectiveDocId = docChoice || initialDocId;
  const stageDoc = catalog.stageDocs.find((doc) => doc.docId === effectiveDocId) ?? null;
  const effectiveTitle =
    stageDoc?.docTitle ??
    (registeredDocId === effectiveDocId && markerArtifact?.title
      ? markerArtifact.title
      : legacyPrd && legacyPrd.id === effectiveDocId
        ? legacyPrd.title
        : "") ??
    "";
  const options = [...categoryDocs];
  if (effectiveDocId && !options.some((doc) => doc.docId === effectiveDocId)) {
    options.unshift({
      docId: effectiveDocId,
      docTitle: effectiveTitle || DOCS_COPY.artifactRegistered,
      revision: null,
      category: config.category,
      project: catalog.projectName,
      relatedRequirements: [requirement.id],
      versionNote: "",
      sourceKnowledgeIds: [],
      issues: [],
    });
  }
  const registered = Boolean(registeredDocId) && registeredDocId === effectiveDocId;

  const register = async () => {
    if (!effectiveDocId || registering) return;
    setRegistering(true);
    setNotice(null);
    setError(null);
    try {
      await createComment.mutateAsync({
        content: artifactRegistrationComment(kind, { id: effectiveDocId, title: effectiveTitle }),
      });
      await timelineRefetch();
      setNotice(DOCS_COPY.artifactRegisteredNotice);
      onChanged();
    } catch (registerError) {
      setError(`${DOCS_COPY.artifactRegisterFailed}${errorText(registerError)}`);
    } finally {
      setRegistering(false);
    }
  };

  const renderPreview = (content: string): ReactNode => {
    if (kind === "prd") return <ReqMatrix content={content} />;
    if (kind === "ued") return <UedSlotsPreview content={content} />;
    return null;
  };

  return (
    <article
      aria-label={config.label}
      className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-3"
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-label font-semibold">{config.label}</h4>
          <p className="mt-0.5 text-caption text-muted-foreground">{config.hint}</p>
        </div>
        <Badge variant={registered ? "secondary" : "outline"} className="shrink-0">
          {registered ? DOCS_COPY.artifactRegistered : DOCS_COPY.artifactMissing}
        </Badge>
      </header>

      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-caption text-muted-foreground">
            {DOCS_COPY.artifactSelectLabel(config.label)}
          </span>
          <select
            aria-label={DOCS_COPY.artifactSelectLabel(config.label)}
            value={effectiveDocId}
            onChange={(event) => {
              setDocChoice(event.target.value);
              setNotice(null);
              setError(null);
            }}
            className={inputClass}
          >
            {options.length === 0 ? (
              <option value="">{DOCS_COPY.artifactNoOptions}</option>
            ) : null}
            {options.length > 0 && !effectiveDocId ? (
              <option value="">{DOCS_COPY.artifactEmptyOption}</option>
            ) : null}
            {options.map((doc) => (
              <option key={doc.docId ?? doc.docTitle} value={doc.docId ?? ""}>
                {doc.docTitle}
              </option>
            ))}
          </select>
        </label>
        <div data-artifact-card-primary>
          <SinglePrimaryAction
            action={{
              label: registering
                ? DOCS_COPY.artifactRegistering
                : DOCS_COPY.artifactRegister,
              enabled: Boolean(effectiveDocId) && !registering && !registered,
              prerequisite: null,
            }}
            onAction={() => void register()}
            secondary={{
              label: DOCS_COPY.artifactNew(config.label),
              onClick: () => setCreating((value) => !value),
            }}
          />
        </div>
      </div>

      {creating ? (
        <CreateStageDocForm
          project={project}
          requirement={requirement}
          parentRequirementId={parentRequirementId}
          category={config.category}
          catalog={catalog}
          onCancel={() => setCreating(false)}
          onRefreshCatalog={onRefreshCatalog}
          onCreated={(docId) => {
            setCreating(false);
            setDocChoice(docId);
            setNotice(DOCS_COPY.artifactRegisteredNotice);
          }}
        />
      ) : null}

      {notice ? (
        <p role="status" className="text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      ) : null}

      {effectiveDocId ? (
        <StageDocEditor
          key={effectiveDocId}
          wsId={wsId}
          docId={effectiveDocId}
          onSaved={() => {
            onRefreshCatalog();
            onChanged();
          }}
          renderPreview={renderPreview}
        />
      ) : (
        <p className="flex items-start gap-2 rounded-lg border border-dashed p-3 text-caption text-muted-foreground">
          <FileText className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {DOCS_COPY.stageDocsSelectHint}
        </p>
      )}
    </article>
  );
}

interface KnowledgeReferenceProps {
  requirement: WorkbenchRequirement;
  catalog: DocsCatalog;
  onOpenResearchWorkbench: (target: ResearchWorkbenchTarget) => void;
}

function KnowledgeReference({
  requirement,
  catalog,
  onOpenResearchWorkbench,
}: KnowledgeReferenceProps) {
  const linked = useMemo(
    () => knowledgeLinkedToRequirement(catalog, requirement.id),
    [catalog, requirement.id],
  );

  return (
    <section
      aria-label={DOCS_COPY.analysisKnowledgeTitle}
      className="grid gap-3 rounded-xl border bg-card p-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-label font-semibold">{DOCS_COPY.analysisKnowledgeTitle}</h4>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {DOCS_COPY.analysisKnowledgeHint}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-knowledge-research-category
          onClick={() => onOpenResearchWorkbench({ categoryKey: null })}
        >
          {DOCS_COPY.analysisKnowledgeOpenResearch}
        </Button>
      </div>

      <div className="grid gap-1.5">
        <p className="text-caption font-medium text-foreground">{DOCS_COPY.linkedEntriesTitle}</p>
        {linked.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.linkedEntriesEmpty}</p>
        ) : (
          <ul className="grid gap-1">
            {linked.map((entry) => (
              <li key={entry.id} className="flex items-center justify-between gap-2 rounded-lg border bg-muted/20 px-2.5 py-1.5">
                <span className="min-w-0 break-words text-caption">
                  <span className="mr-1.5 font-mono text-muted-foreground">{entry.id}</span>
                  {entry.title}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-knowledge-research={entry.id}
                  onClick={() =>
                    onOpenResearchWorkbench({
                      entryId: entry.id,
                      categoryKey: categoryForEntry(catalog, entry.id)?.key ?? null,
                    })
                  }
                >
                  {DOCS_COPY.analysisKnowledgeOpenResearch}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function RequirementAnalysis({
  wsId,
  project,
  requirement,
  parentRequirementId = null,
  artifactRequest = null,
  catalog,
  prd,
  onChanged,
  onRefreshCatalog,
  onOpenResearchWorkbench,
  onOpenStageDoc,
  onOpenKnowledge,
  onOpenEvidenceTab,
  agentPrompt,
}: RequirementAnalysisProps) {
  const issueId = requirement.issueId ?? requirement.id;
  const assistant = useAssistantAgent({
    wsId,
    requirementKey: issueId,
    kind: "requirement_analysis",
  });
  const timeline = useQuery(issueTimelineOptions(issueId));
  const refetchTimeline = timeline.refetch;
  const issueDetail = useQuery({
    ...issueDetailOptions(wsId, issueId),
    enabled: Boolean(wsId && issueId),
  });
  const createComment = useCreateComment(issueId);
  const updateIssue = useUpdateIssue();
  const createDoc = useCreateDoc();
  const updateDoc = useUpdateDoc();
  const description = issueDetail.data?.description ?? "";
  const comments = useMemo(
    () =>
      (timeline.data ?? []).flatMap((entry) =>
        entry.type === "comment"
          ? [{
              content: entry.content,
              created_at: entry.created_at,
              author_type: entry.actor_type,
              author_id: entry.actor_id,
            }]
          : [],
      ),
    [timeline.data],
  );
  const markers = useMemo(() => readRootMarkers(comments), [comments]);
  const approvedGates = markers.approvedGates;
  const nextGate = nextAnalysisGate(approvedGates);
  const chainStage = chainStageOfRequirement({
    statusKey: requirement.statusKey,
    status: requirement.status,
    requirementType: requirement.requirementType,
    specStatus: requirement.specStatus,
    approvedGates,
    artifacts: markers.artifacts,
    sourceTrace: requirement.sourceTrace,
  });
  const analysisPackage = useMemo(
    () =>
      buildAnalysisPackage({
        requirementId: requirement.id,
        requirementTitle: requirement.title,
        issueId,
        description,
        catalog,
        comments,
      }),
    [catalog, comments, description, issueId, requirement.id, requirement.title],
  );
  const analysisTurns = useMemo(
    () => analysisSessionTurns(comments, requirement.id),
    [comments, requirement.id],
  );
  const [selectedExtraMaterialIds, setSelectedExtraMaterialIds] = useState<string[]>([]);
  const [analysisCitations, setAnalysisCitations] = useState<DocumentCitation[]>([]);
  const [analysisMaterialUsage, setAnalysisMaterialUsage] = useState<MaterialUsage | null>(null);
  useEffect(() => {
    setSelectedExtraMaterialIds([]);
    setAnalysisCitations([]);
    setAnalysisMaterialUsage(null);
  }, [requirement.id]);
  const analysisMaterialOptions = useMemo(
    () =>
      buildAnalysisMaterialOptions(catalog).filter(
        (option) =>
          !analysisPackage.materials.some(
            (material) =>
              material.found &&
              material.id.trim().toUpperCase() === option.id.trim().toUpperCase(),
          ),
      ),
    [catalog, analysisPackage.materials],
  );
  const toggleExtraMaterial = (materialId: string) => {
    setSelectedExtraMaterialIds((current) =>
      current.includes(materialId)
        ? current.filter((entry) => entry !== materialId)
        : [...current, materialId],
    );
  };
  const artifactReport = useMemo(() => analysisArtifacts(markers.artifacts), [markers.artifacts]);
  const registeredPrd = artifactReport.current.prd;
  const stagePrd = useMemo(
    () => stageDocForRequirement(catalog.stageDocs, requirement.id, "PRD"),
    [catalog.stageDocs, requirement.id],
  );
  const [autoPrdDoc, setAutoPrdDoc] = useState<{
    docId: string;
    title: string;
    revision: number | null;
  } | null>(null);
  const prdDocId = registeredPrd?.docId ?? stagePrd?.docId ?? autoPrdDoc?.docId ?? "";
  const prdDetail = useQuery({
    ...docDetailOptions(wsId, prdDocId),
    enabled: Boolean(wsId && prdDocId),
  });
  const prdRevision =
    prdDetail.data?.revision ?? stagePrd?.revision ?? autoPrdDoc?.revision ?? null;
  const previousPrdVersion = useQuery({
    ...docVersionOptions(wsId, prdDocId, Math.max(0, (prdRevision ?? 0) - 1)),
    enabled: Boolean(wsId && prdDocId) && (prdRevision ?? 0) > 1,
  });
  const prdContent = prdDetail.data?.content ?? "";
  const prdPrecheck = useMemo(
    () => g3Precheck({ content: prdContent, catalog, pkg: analysisPackage }),
    [analysisPackage, catalog, prdContent],
  );
  const previousPrdDiff = useMemo(
    () =>
      previousPrdVersion.data?.content
        ? diffPrdDocuments(previousPrdVersion.data.content, prdContent)
        : null,
    [previousPrdVersion.data?.content, prdContent],
  );
  const registeredUed = artifactReport.current.ued;
  const stageUed = useMemo(
    () => stageDocForRequirement(catalog.stageDocs, requirement.id, "UED"),
    [catalog.stageDocs, requirement.id],
  );
  const [autoUedDoc, setAutoUedDoc] = useState<{
    docId: string;
    title: string;
    revision: number | null;
  } | null>(null);
  const uedDocId = registeredUed?.docId ?? stageUed?.docId ?? autoUedDoc?.docId ?? "";
  const uedDetail = useQuery({
    ...docDetailOptions(wsId, uedDocId),
    enabled: Boolean(wsId && uedDocId),
  });
  const uedRevision =
    uedDetail.data?.revision ?? stageUed?.revision ?? autoUedDoc?.revision ?? null;
  const previousUedVersion = useQuery({
    ...docVersionOptions(wsId, uedDocId, Math.max(0, (uedRevision ?? 0) - 1)),
    enabled: Boolean(wsId && uedDocId) && (uedRevision ?? 0) > 1,
  });
  const uedContent = uedDetail.data?.content ?? "";
  const g4PrecheckResult = useMemo(
    () => g4Precheck({ uedContent, prdContent, prdDocId, prdRevision }),
    [prdContent, prdDocId, prdRevision, uedContent],
  );
  const previousUedDiff = useMemo(
    () =>
      previousUedVersion.data?.content
        ? diffUedDocuments(previousUedVersion.data.content, uedContent)
        : null,
    [previousUedVersion.data?.content, uedContent],
  );

  const registeredContract = artifactReport.current.contract;
  const stageContract = useMemo(
    () => stageDocForRequirement(catalog.stageDocs, requirement.id, "契约与决策"),
    [catalog.stageDocs, requirement.id],
  );
  const [autoContractDoc, setAutoContractDoc] = useState<{
    docId: string;
    title: string;
    revision: number | null;
  } | null>(null);
  const contractDocId =
    registeredContract?.docId ?? stageContract?.docId ?? autoContractDoc?.docId ?? "";
  const contractDetail = useQuery({
    ...docDetailOptions(wsId, contractDocId),
    enabled: Boolean(wsId && contractDocId),
  });
  const contractRevision =
    contractDetail.data?.revision ?? stageContract?.revision ?? autoContractDoc?.revision ?? null;
  const previousContractVersion = useQuery({
    ...docVersionOptions(wsId, contractDocId, Math.max(0, (contractRevision ?? 0) - 1)),
    enabled: Boolean(wsId && contractDocId) && (contractRevision ?? 0) > 1,
  });
  const contractContent = contractDetail.data?.content ?? "";
  const previousContractDiff = useMemo(
    () =>
      previousContractVersion.data?.content
        ? diffContractDocuments(previousContractVersion.data.content, contractContent)
        : null,
    [previousContractVersion.data?.content, contractContent],
  );

  const registeredArch = artifactReport.current.architecture;
  const stageArch = useMemo(
    () => stageDocForRequirement(catalog.stageDocs, requirement.id, "4A 架构"),
    [catalog.stageDocs, requirement.id],
  );
  const projectArchDoc = useMemo(() => {
    if (registeredArch?.docId) {
      const registered = catalog.stageDocs.find((doc) => doc.docId === registeredArch.docId);
      if (registered) return registered;
    }
    const docs = stageDocsForCategory(catalog.stageDocs, "4A 架构").filter(
      (doc) => Boolean(doc.docId),
    );
    if (docs.length === 0) return null;
    return [...docs].sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0))[0]!;
  }, [catalog.stageDocs, registeredArch?.docId]);
  const [autoArchDoc, setAutoArchDoc] = useState<{
    docId: string;
    title: string;
    revision: number | null;
  } | null>(null);
  const archDocId = registeredArch?.docId ?? projectArchDoc?.docId ?? autoArchDoc?.docId ?? "";
  const archDetail = useQuery({
    ...docDetailOptions(wsId, archDocId),
    enabled: Boolean(wsId && archDocId),
  });
  const knowledgeChanges = useDocsKnowledgeChanges(wsId, project.id, catalog.exists);
  const docsSnapshots = useMemo(() => {
    const snapshots: Partial<Record<"prd" | "ued" | "contract" | "architecture", ReviewDocSnapshot>> =
      {};
    if (prdDocId) {
      snapshots.prd = {
        docId: prdDocId,
        title: prdDetail.data?.title ?? stagePrd?.docTitle ?? autoPrdDoc?.title ?? "PRD",
        revision: prdRevision,
        content: prdContent,
      };
    }
    if (uedDocId) {
      snapshots.ued = {
        docId: uedDocId,
        title: uedDetail.data?.title ?? stageUed?.docTitle ?? autoUedDoc?.title ?? "UED",
        revision: uedRevision,
        content: uedContent,
      };
    }
    if (contractDocId) {
      snapshots.contract = {
        docId: contractDocId,
        title:
          contractDetail.data?.title ??
          registeredContract?.title ??
          stageContract?.docTitle ??
          "契约与决策",
        revision: contractDetail.data?.revision ?? stageContract?.revision ?? null,
        content: contractDetail.data?.content ?? "",
      };
    }
    if (archDocId) {
      snapshots.architecture = {
        docId: archDocId,
        title:
          archDetail.data?.title ?? registeredArch?.title ?? stageArch?.docTitle ?? "4A 架构",
        revision: archDetail.data?.revision ?? stageArch?.revision ?? null,
        content: archDetail.data?.content ?? "",
      };
    }
    return snapshots;
  }, [
    archDetail.data?.content,
    archDetail.data?.revision,
    archDetail.data?.title,
    archDocId,
    autoPrdDoc?.title,
    autoUedDoc?.title,
    contractDetail.data?.content,
    contractDetail.data?.revision,
    contractDetail.data?.title,
    contractDocId,
    prdContent,
    prdDetail.data?.title,
    prdDocId,
    prdRevision,
    registeredArch?.title,
    registeredContract?.title,
    stageArch?.docTitle,
    stageArch?.revision,
    stageContract?.docTitle,
    stageContract?.revision,
    stagePrd?.docTitle,
    stageUed?.docTitle,
    uedContent,
    uedDetail.data?.title,
    uedDocId,
    uedRevision,
  ]);
  const review = useMemo(
    () =>
      buildAnalysisReview({        requirementId: requirement.id,
        requirementTitle: requirement.title,
        issueId,
        description,
        catalog,
        comments,
        approvedGates,
        docs: docsSnapshots,
        changes: knowledgeChanges,
      }),
    [
      approvedGates,
      catalog,
      comments,
      description,
      docsSnapshots,
      issueId,
      knowledgeChanges,
      requirement.id,
      requirement.title,
    ],
  );
  const [reviewMode, setReviewMode] = useState<ReviewMode>("review");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewProblems, setReviewProblems] = useState<string[]>([]);
  const [staleDraft, setStaleDraft] = useState<StaleRevisionDraft | null>(null);
  const [staleBusy, setStaleBusy] = useState(false);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const [staleError, setStaleError] = useState<string | null>(null);
  const [staleConflict, setStaleConflict] = useState(false);
  const archRevision =
    archDetail.data?.revision ?? autoArchDoc?.revision ?? projectArchDoc?.revision ?? null;
  const archTitle =
    archDetail.data?.title ??
    autoArchDoc?.title ??
    registeredArch?.title ??
    projectArchDoc?.docTitle ??
    "";
  const archContent = archDetail.data?.content ?? "";
  const architectureBaseline = useMemo<ArchitectureBaseline | null>(() => {
    if (!archDocId) return null;
    if (!archDetail.data) return null;
    return {
      docId: archDocId,
      title: archTitle,
      revision: archRevision,
      content: archContent,
    };
  }, [archContent, archDocId, archRevision, archDetail.data, archTitle]);

  const g5DocsReady = Boolean(
    prdDocId &&
      prdDetail.data !== undefined &&
      uedDocId &&
      uedDetail.data !== undefined,
  );
  const prdDocRef = useMemo<G5DocRef | null>(
    () =>
      prdDocId
        ? {
            docId: prdDocId,
            title: prdDetail.data?.title ?? stagePrd?.docTitle ?? autoPrdDoc?.title ?? "PRD",
            revision: prdRevision,
            content: prdContent,
          }
        : null,
    [autoPrdDoc?.title, prdContent, prdDetail.data?.title, prdDocId, prdRevision, stagePrd?.docTitle],
  );
  const uedDocRef = useMemo<G5DocRef | null>(
    () =>
      uedDocId
        ? {
            docId: uedDocId,
            title: uedDetail.data?.title ?? stageUed?.docTitle ?? autoUedDoc?.title ?? "UED",
            revision: uedRevision,
            content: uedContent,
          }
        : null,
    [autoUedDoc?.title, stageUed?.docTitle, uedContent, uedDetail.data?.title, uedDocId, uedRevision],
  );
  const contractDocRef = useMemo<G5DocRef | null>(
    () =>
      contractDocId
        ? {
            docId: contractDocId,
            title:
              contractDetail.data?.title ??
              stageContract?.docTitle ??
              autoContractDoc?.title ??
              "契约与决策",
            revision: contractRevision,
            content: contractContent,
          }
        : null,
    [
      autoContractDoc?.title,
      contractContent,
      contractDetail.data?.title,
      contractDocId,
      contractRevision,
      stageContract?.docTitle,
    ],
  );
  const architectureDocRef = useMemo<G5DocRef | null>(
    () =>
      archDocId
        ? {
            docId: archDocId,
            title: archTitle || "4A 架构",
            revision: archRevision,
            content: archContent,
          }
        : null,
    [archContent, archDocId, archRevision, archTitle],
  );
  const architectureAnalysis = useMemo(
    () =>
      g5DocsReady
        ? analyzeArchitectureImpact({
            requirementId: requirement.id,
            requirementTitle: requirement.title,
            prdContent,
            uedContent,
            baseline: architectureBaseline,
          })
        : null,
    [architectureBaseline, g5DocsReady, prdContent, requirement.id, requirement.title, uedContent],
  );
  const [assistantSuggestions, setAssistantSuggestions] =
    useState<AnalysisAssistantSuggestion | null>(null);
  const [chatBusy, setChatBusy] = useState(false);
  const [chatUnavailable, setChatUnavailable] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatNotice, setChatNotice] = useState<string | null>(null);
  const [chatRetryTurn, setChatRetryTurn] = useState<{ turnId: string; message: string } | null>(null);
  const [gateNote, setGateNote] = useState("");
  const [architectureOverride, setArchitectureOverride] = useState<boolean | null>(null);
  const [gateBusy, setGateBusy] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const [gateProblems, setGateProblems] = useState<string[]>([]);
  const [g2FocusRequest, setG2FocusRequest] = useState<{ target: string; nonce: number } | null>(null);
  const [g2DraftValues, setG2DraftValues] = useState({ scope: "", exclusions: "" });
  const [g2ClarifyRequest, setG2ClarifyRequest] = useState<{
    field: string;
    value: string;
    nonce: number;
  } | null>(null);
  const [gateNotice, setGateNotice] = useState<string | null>(null);
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [autoGenBusy, setAutoGenBusy] = useState(false);
  const [autoGenError, setAutoGenError] = useState<string | null>(null);
  const [prdBusy, setPrdBusy] = useState(false);
  const [prdNotice, setPrdNotice] = useState<string | null>(null);
  const [prdError, setPrdError] = useState<string | null>(null);
  const [pendingRevision, setPendingRevision] = useState<PrdPendingRevision | null>(null);
  const [autoRepairUsed, setAutoRepairUsed] = useState(false);
  const autoGenRef = useRef<string | null>(null);
  const [autoUedBusy, setAutoUedBusy] = useState(false);
  const [autoUedError, setAutoUedError] = useState<string | null>(null);
  const [uedBusy, setUedBusy] = useState(false);
  const [uedNotice, setUedNotice] = useState<string | null>(null);
  const [uedError, setUedError] = useState<string | null>(null);
  const [pendingUedRevision, setPendingUedRevision] = useState<UedPendingRevision | null>(null);
  const [uedRegenerating, setUedRegenerating] = useState(false);
  const autoUedGenRef = useRef<string | null>(null);
  const [autoContractBusy, setAutoContractBusy] = useState(false);
  const [autoContractError, setAutoContractError] = useState<string | null>(null);
  const [contractBusy, setContractBusy] = useState(false);
  const [contractNotice, setContractNotice] = useState<string | null>(null);
  const [contractError, setContractError] = useState<string | null>(null);
  const [pendingContractRevision, setPendingContractRevision] =
    useState<G5PendingRevision | null>(null);
  const [contractRegenerating, setContractRegenerating] = useState(false);
  const autoContractGenRef = useRef<string | null>(null);
  const [autoArchBusy, setAutoArchBusy] = useState(false);
  const [autoArchError, setAutoArchError] = useState<string | null>(null);
  const [archBusy, setArchBusy] = useState(false);
  const [archNotice, setArchNotice] = useState<string | null>(null);
  const [archError, setArchError] = useState<string | null>(null);
  const [archConflictRevision, setArchConflictRevision] = useState<number | null>(null);
  const autoArchGenRef = useRef<string | null>(null);
  const impactMarkerRef = useRef<string | null>(null);
  const handledArtifactRequestRef = useRef<number | null>(null);

  const architectureChanged = architectureOverride ?? architectureAnalysis?.changed ?? false;
  const g5Registered = useMemo(
    () => ({
      prd: Boolean(registeredPrd?.docId),
      ued: Boolean(registeredUed?.docId),
      contract: Boolean(registeredContract?.docId),
      architecture: Boolean(registeredArch?.docId),
    }),
    [registeredArch?.docId, registeredContract?.docId, registeredPrd?.docId, registeredUed?.docId],
  );
  const g5PrecheckResult = useMemo(
    () =>
      g5Precheck({
        prd: prdDocRef,
        ued: uedDocRef,
        contract: contractDocRef,
        architecture: architectureDocRef,
        registered: g5Registered,
        architectureChanged,
        pkg: analysisPackage,
      }),
    [
      analysisPackage,
      architectureChanged,
      architectureDocRef,
      contractDocRef,
      g5Registered,
      prdDocRef,
      uedDocRef,
    ],
  );
  const architectureUpstream = useMemo(
    () =>
      prdDocId && uedDocId && prdRevision !== null && uedRevision !== null
        ? architectureUpstreamText({
            requirementId: requirement.id,
            prd: { docId: prdDocId, revision: prdRevision },
            ued: { docId: uedDocId, revision: uedRevision },
          })
        : "",
    [prdDocId, prdRevision, requirement.id, uedDocId, uedRevision],
  );
  const architectureUpdate = useMemo(() => {
    if (!g5DocsReady || !architectureAnalysis || !architectureAnalysis.changed) return null;
    if (!architectureBaseline || !architectureUpstream) return null;
    const updated = buildArchitectureUpdate({
      existingContent: architectureBaseline.content,
      analysis: architectureAnalysis,
      upstreamRevision: architectureUpstream,
    });
    if (!updated.changed) return null;
    return {
      content: updated.content,
      diff: diffArchitectureDocuments(architectureBaseline.content, updated.content),
    };
  }, [architectureAnalysis, architectureBaseline, architectureUpstream, g5DocsReady]);
  const architecturePending =
    architectureChanged && architectureUpdate && archRevision !== null
      ? {
          baseRevision: archRevision,
          content: architectureUpdate.content,
          diff: architectureUpdate.diff,
          conflict: archConflictRevision === archRevision,
        }
      : null;

  useEffect(() => {
    setAssistantSuggestions(null);
    setChatBusy(false);
    setChatUnavailable(null);
    setChatError(null);
    setChatNotice(null);
    setChatRetryTurn(null);
    setGateNote("");
    setArchitectureOverride(null);
    setGateError(null);
    setGateProblems([]);
    setGateNotice(null);
    setHandoffNotice(null);
    setHandoffError(null);
    setAutoPrdDoc(null);
    setAutoGenBusy(false);
    setAutoGenError(null);
    setPrdBusy(false);
    setPrdNotice(null);
    setPrdError(null);
    setPendingRevision(null);
    setAutoRepairUsed(false);
    autoGenRef.current = null;
    setAutoUedDoc(null);
    setAutoUedBusy(false);
    setAutoUedError(null);
    setUedBusy(false);
    setUedNotice(null);
    setUedError(null);
    setPendingUedRevision(null);
    setUedRegenerating(false);
    autoUedGenRef.current = null;
    setReviewMode("review");
    setReviewBusy(false);
    setReviewNotice(null);
    setReviewError(null);
    setReviewProblems([]);
    setStaleDraft(null);
    setStaleBusy(false);
    setStaleNotice(null);
    setStaleError(null);
    setStaleConflict(false);
    setAutoContractDoc(null);
    setAutoContractBusy(false);
    setAutoContractError(null);
    setContractBusy(false);
    setContractNotice(null);
    setContractError(null);
    setPendingContractRevision(null);
    setContractRegenerating(false);
    autoContractGenRef.current = null;
    setAutoArchDoc(null);
    setAutoArchBusy(false);
    setAutoArchError(null);
    setArchBusy(false);
    setArchNotice(null);
    setArchError(null);
    setArchConflictRevision(null);
    autoArchGenRef.current = null;
    impactMarkerRef.current = null;
  }, [requirement.id]);

  useEffect(() => {
    if (nextGate !== "gate_3") return;
    if (prdDocId) return;
    if (timeline.data === undefined) return;
    if (autoGenRef.current === requirement.id) return;
    const folderId = catalog.tree.folders.stages.id;
    if (!folderId) {
      setAutoGenError(DOCS_COPY.artifactNoStagesFolder);
      return;
    }
    autoGenRef.current = requirement.id;
    setAutoGenBusy(true);
    setAutoGenError(null);
    const projectName = catalog.projectName || project.title;
    void (async () => {
      try {
        const draft = await generatePrdDraftWithFallback({
          projectId: project.id,
          issueId,
          requirementId: requirement.id,
          requirementTitle: requirement.title,
          projectName,
          catalog,
          pkg: analysisPackage,
          parentRequirement: parentRequirementId,
        });
        const bundle = draft.bundle;
        const created = await createDoc.mutateAsync({
          title: bundle.title,
          content: bundle.content,
          folderId,
          message: "AI 生成 PRD 草稿",
        });
        setAutoPrdDoc({
          docId: created.id,
          title: created.title || bundle.title,
          revision: created.revision ?? 1,
        });
        await createComment.mutateAsync({
          content: artifactRegistrationComment("prd", {
            id: created.id,
            title: created.title || bundle.title,
          }),
        });
        await refetchTimeline();
        onRefreshCatalog();
        onChanged();
        setPrdNotice(
          draft.source === "ai"
            ? DOCS_COPY.prdGeneratedNoticeAi
            : DOCS_COPY.prdGeneratedNoticeTemplate(draft.fallbackReason || "未知原因"),
        );
      } catch (error) {
        setAutoGenError(`${DOCS_COPY.prdGenerateFailed}${errorText(error)}`);
      } finally {
        setAutoGenBusy(false);
      }
    })();
  }, [
    analysisPackage,
    catalog,
    createComment,
    createDoc,
    issueId,
    nextGate,
    onChanged,
    onRefreshCatalog,
    parentRequirementId,
    prdDocId,
    project.id,
    project.title,
    refetchTimeline,
    requirement.id,
    requirement.title,
    timeline.data,
  ]);

  useEffect(() => {
    if (nextGate !== "gate_4") return;
    if (uedDocId) return;
    if (timeline.data === undefined) return;
    if (!prdDocId || prdDetail.data === undefined) return;
    if (prdRevision === null) return;
    if (autoUedGenRef.current === requirement.id) return;
    const folderId = catalog.tree.folders.stages.id;
    if (!folderId) {
      setAutoUedError(DOCS_COPY.artifactNoStagesFolder);
      return;
    }
    autoUedGenRef.current = requirement.id;
    setAutoUedBusy(true);
    setAutoUedError(null);
    const projectName = catalog.projectName || project.title;
    const prdSource = {
      docId: prdDocId,
      title: prdDetail.data.title ?? stagePrd?.docTitle ?? "PRD",
      revision: prdRevision,
      content: prdContent,
    };
    void (async () => {
      try {
        const draft = await generateUedDraftWithFallback({
          projectId: project.id,
          issueId,
          requirementId: requirement.id,
          requirementTitle: requirement.title,
          projectName,
          catalog,
          prd: prdSource,
          parentRequirement: parentRequirementId,
        });
        const bundle = draft.bundle;
        const created = await createDoc.mutateAsync({
          title: bundle.title,
          content: bundle.content,
          folderId,
          message: "AI 生成 UED 草稿",
        });
        setAutoUedDoc({
          docId: created.id,
          title: created.title || bundle.title,
          revision: created.revision ?? 1,
        });
        await createComment.mutateAsync({
          content: artifactRegistrationComment("ued", {
            id: created.id,
            title: created.title || bundle.title,
          }),
        });
        await refetchTimeline();
        onRefreshCatalog();
        onChanged();
        setUedNotice(
          draft.source === "ai"
            ? DOCS_COPY.uedGeneratedNoticeAi
            : DOCS_COPY.uedGeneratedNoticeTemplate(draft.fallbackReason || "未知原因"),
        );
      } catch (error) {
        setAutoUedError(`${DOCS_COPY.uedGenerateFailed}${errorText(error)}`);
      } finally {
        setAutoUedBusy(false);
      }
    })();
  }, [
    catalog,
    createComment,
    createDoc,
    issueId,
    nextGate,
    onChanged,
    onRefreshCatalog,
    parentRequirementId,
    prdContent,
    prdDetail.data,
    prdDocId,
    prdRevision,
    project.title,
    refetchTimeline,
    requirement.id,
    requirement.title,
    stagePrd?.docTitle,
    timeline.data,
    uedDocId,
  ]);

  useEffect(() => {
    const request = artifactRequest;
    if (!request || request.requirementId !== requirement.id) return;
    if (handledArtifactRequestRef.current === request.nonce) return;
    if (timeline.data === undefined) return;
    if (request.kind === "prd") {
      if (prdDocId || autoGenBusy || autoGenRef.current === requirement.id) return;
      handledArtifactRequestRef.current = request.nonce;
      const folderId = catalog.tree.folders.stages.id;
      if (!folderId) {
        setAutoGenError(DOCS_COPY.artifactNoStagesFolder);
        return;
      }
      autoGenRef.current = requirement.id;
      setAutoGenBusy(true);
      setAutoGenError(null);
      const bundle = generatePrdDraftForRequirement({
        requirementId: requirement.id,
        requirementTitle: requirement.title,
        projectName: catalog.projectName || project.title,
        catalog,
        pkg: analysisPackage,
        parentRequirement: parentRequirementId,
      });
      void (async () => {
        try {
          const created = await createDoc.mutateAsync({
            title: bundle.title,
            content: bundle.content,
            folderId,
            message: "AI 生成 PRD 草稿",
          });
          setAutoPrdDoc({
            docId: created.id,
            title: created.title || bundle.title,
            revision: created.revision ?? 1,
          });
          await createComment.mutateAsync({
            content: artifactRegistrationComment("prd", {
              id: created.id,
              title: created.title || bundle.title,
            }),
          });
          await refetchTimeline();
          onRefreshCatalog();
          onChanged();
          setPrdNotice(DOCS_COPY.prdGeneratedNotice);
        } catch (error) {
          setAutoGenError(`${DOCS_COPY.prdGenerateFailed}${errorText(error)}`);
        } finally {
          setAutoGenBusy(false);
        }
      })();
      return;
    }
    if (uedDocId || autoUedBusy || autoUedGenRef.current === requirement.id) return;
    handledArtifactRequestRef.current = request.nonce;
    if (!prdDocId || prdDetail.data === undefined || prdRevision === null) {
      setAutoUedError(DOCS_COPY.splitTreePrdNoParentHint);
      return;
    }
    const folderId = catalog.tree.folders.stages.id;
    if (!folderId) {
      setAutoUedError(DOCS_COPY.artifactNoStagesFolder);
      return;
    }
    autoUedGenRef.current = requirement.id;
    setAutoUedBusy(true);
    setAutoUedError(null);
    const bundle = generateUedDraftForRequirement({
      requirementId: requirement.id,
      requirementTitle: requirement.title,
      projectName: catalog.projectName || project.title,
      catalog,
      parentRequirement: parentRequirementId,
      prd: {
        docId: prdDocId,
        title: prdDetail.data.title ?? stagePrd?.docTitle ?? "PRD",
        revision: prdRevision,
        content: prdContent,
      },
    });
    void (async () => {
      try {
        const created = await createDoc.mutateAsync({
          title: bundle.title,
          content: bundle.content,
          folderId,
          message: "AI 生成 UED 草稿",
        });
        setAutoUedDoc({
          docId: created.id,
          title: created.title || bundle.title,
          revision: created.revision ?? 1,
        });
        await createComment.mutateAsync({
          content: artifactRegistrationComment("ued", {
            id: created.id,
            title: created.title || bundle.title,
          }),
        });
        await refetchTimeline();
        onRefreshCatalog();
        onChanged();
        setUedNotice(DOCS_COPY.uedGeneratedNotice);
      } catch (error) {
        setAutoUedError(`${DOCS_COPY.uedGenerateFailed}${errorText(error)}`);
      } finally {
        setAutoUedBusy(false);
      }
    })();
  }, [
    analysisPackage,
    artifactRequest,
    autoGenBusy,
    autoUedBusy,
    catalog,
    createComment,
    createDoc,
    onChanged,
    onRefreshCatalog,
    parentRequirementId,
    prdContent,
    prdDetail.data,
    prdDocId,
    prdRevision,
    project.id,
    project.title,
    refetchTimeline,
    requirement.id,
    requirement.title,
    stagePrd?.docTitle,
    timeline.data,
    uedDocId,
  ]);

  useEffect(() => {
    if (nextGate !== "gate_5") return;
    if (contractDocId) return;
    if (timeline.data === undefined) return;
    if (!prdDocId || prdDetail.data === undefined || prdRevision === null) return;
    if (!uedDocId || uedDetail.data === undefined || uedRevision === null) return;
    if (autoContractGenRef.current === requirement.id) return;
    const folderId = catalog.tree.folders.stages.id;
    if (!folderId) {
      setAutoContractError(DOCS_COPY.artifactNoStagesFolder);
      return;
    }
    autoContractGenRef.current = requirement.id;
    setAutoContractBusy(true);
    setAutoContractError(null);
    const bundle = generateContractDraftForRequirement({
      requirementId: requirement.id,
      requirementTitle: requirement.title,
      projectName: catalog.projectName || project.title,
      catalog,
      prd: {
        docId: prdDocId,
        title: prdDetail.data.title ?? stagePrd?.docTitle ?? autoPrdDoc?.title ?? "PRD",
        revision: prdRevision,
        content: prdContent,
      },
      ued: {
        docId: uedDocId,
        title: uedDetail.data.title ?? stageUed?.docTitle ?? autoUedDoc?.title ?? "UED",
        revision: uedRevision,
        content: uedContent,
      },
    });
    void (async () => {
      try {
        const created = await createDoc.mutateAsync({
          title: bundle.title,
          content: bundle.content,
          folderId,
          message: "AI 生成契约与决策草稿",
        });
        setAutoContractDoc({
          docId: created.id,
          title: created.title || bundle.title,
          revision: created.revision ?? 1,
        });
        await createComment.mutateAsync({
          content: artifactRegistrationComment("contract", {
            id: created.id,
            title: created.title || bundle.title,
          }),
        });
        await refetchTimeline();
        onRefreshCatalog();
        onChanged();
        setContractNotice(DOCS_COPY.g5GeneratedNotice);
      } catch (error) {
        setAutoContractError(`${DOCS_COPY.g5GenerateFailed}${errorText(error)}`);
      } finally {
        setAutoContractBusy(false);
      }
    })();
  }, [
    autoPrdDoc?.title,
    autoUedDoc?.title,
    catalog,
    contractDocId,
    createComment,
    createDoc,
    nextGate,
    onChanged,
    onRefreshCatalog,
    prdContent,
    prdDetail.data,
    prdDocId,
    prdRevision,
    project.title,
    refetchTimeline,
    requirement.id,
    requirement.title,
    stagePrd?.docTitle,
    stageUed?.docTitle,
    timeline.data,
    uedContent,
    uedDetail.data,
    uedDocId,
    uedRevision,
  ]);

  useEffect(() => {
    if (nextGate !== "gate_5") return;
    if (timeline.data === undefined) return;
    if (!g5DocsReady || !architectureAnalysis) return;
    if (!prdDocId || prdRevision === null) return;
    if (!uedDocId || uedRevision === null) return;
    const markerKey = `${requirement.id}:${prdDocId}@${prdRevision}:${uedDocId}@${uedRevision}`;
    const existing = parseArchitectureImpact(comments, requirement.id);
    if (
      existing &&
      existing.prdDocId === prdDocId &&
      existing.prdRevision === prdRevision &&
      existing.uedDocId === uedDocId &&
      existing.uedRevision === uedRevision
    ) {
      return;
    }
    if (impactMarkerRef.current === markerKey) return;
    impactMarkerRef.current = markerKey;
    void (async () => {
      try {
        await createComment.mutateAsync({
          content: architectureImpactComment({
            analysis: architectureAnalysis,
            prd: { docId: prdDocId, revision: prdRevision },
            ued: { docId: uedDocId, revision: uedRevision },
          }),
        });
        await refetchTimeline();
        onChanged();
      } catch {
        // The analysis remains visible on the card even if persistence fails.
      }
    })();
  }, [
    architectureAnalysis,
    comments,
    createComment,
    g5DocsReady,
    nextGate,
    onChanged,
    prdDocId,
    prdRevision,
    refetchTimeline,
    requirement.id,
    timeline.data,
    uedDocId,
    uedRevision,
  ]);

  useEffect(() => {
    if (nextGate !== "gate_5") return;
    if (timeline.data === undefined) return;
    if (!g5DocsReady || !architectureAnalysis || !architectureAnalysis.changed) return;
    if (prdRevision === null || uedRevision === null) return;
    if (archDocId) return;
    if (autoArchGenRef.current === requirement.id) return;
    const folderId = catalog.tree.folders.stages.id;
    if (!folderId) {
      setAutoArchError(DOCS_COPY.artifactNoStagesFolder);
      return;
    }
    autoArchGenRef.current = requirement.id;
    setAutoArchBusy(true);
    setAutoArchError(null);
    const bundle = generateArchitectureBaselineDraft({
      requirementId: requirement.id,
      requirementTitle: requirement.title,
      projectName: catalog.projectName || project.title,
      catalog,
      prd: {
        docId: prdDocId,
        revision: prdRevision,
        content: prdContent,
      },
      ued: {
        docId: uedDocId,
        revision: uedRevision,
        content: uedContent,
      },
      analysis: architectureAnalysis,
    });
    void (async () => {
      try {
        const created = await createDoc.mutateAsync({
          title: bundle.title,
          content: bundle.content,
          folderId,
          message: "AI 生成 4A 架构草稿",
        });
        setAutoArchDoc({
          docId: created.id,
          title: created.title || bundle.title,
          revision: created.revision ?? 1,
        });
        await createComment.mutateAsync({
          content: artifactRegistrationComment("architecture", {
            id: created.id,
            title: created.title || bundle.title,
          }),
        });
        await refetchTimeline();
        onRefreshCatalog();
        onChanged();
        setArchNotice(DOCS_COPY.g5ArchGeneratedNotice);
      } catch (error) {
        setAutoArchError(`${DOCS_COPY.g5ArchGenerateFailed}${errorText(error)}`);
      } finally {
        setAutoArchBusy(false);
      }
    })();
  }, [
    archDocId,
    architectureAnalysis,
    catalog,
    createComment,
    createDoc,
    g5DocsReady,
    nextGate,
    onChanged,
    onRefreshCatalog,
    prdContent,
    prdDocId,
    prdRevision,
    project.title,
    refetchTimeline,
    requirement.id,
    requirement.title,
    timeline.data,
    uedContent,
    uedDocId,
    uedRevision,
  ]);

  const sendAnalysisMessage = async (
    raw: string,
    options: { turnId?: string; skipUserComment?: boolean } = {},
  ): Promise<boolean> => {
    if (chatBusy) return false;
    const message = raw.trim();
    if (!message) return false;
    const turnId =
      options.turnId ??
      `turn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const respondingAgentId = assistant.agentId ?? assistant.config?.defaultAgentId ?? undefined;
    setChatBusy(true);
    setChatUnavailable(null);
    setChatError(null);
    setChatNotice(null);
    if (!options.skipUserComment) setChatRetryTurn(null);
    try {
      if (!options.skipUserComment) {
        await createComment.mutateAsync({
          content: analysisChatComment(requirement.id, "user", message, { turn: turnId }),
        });
        await timeline.refetch();
      }
      const reply = await askAnalysisAssistant({
        issueId,
        projectId: project.id,
        message,
        agentId: assistant.agentId ?? undefined,
        materialIds: selectedExtraMaterialIds,
      });
      if (!reply.available) {
        if (reply.retryable) {
          setChatNotice(DOCS_COPY.analysisSessionTimeoutNotice);
          setChatRetryTurn({ turnId, message });
          await timeline.refetch();
          return false;
        }
        setChatUnavailable(reply.reason);
        setAnalysisCitations([]);
        setAnalysisMaterialUsage(null);
        return false;
      }
      const alreadyRecorded = analysisTurns.some(
        (turn) => turn.role === "assistant" && turn.turn === turnId,
      );
      if (!alreadyRecorded) {
        await createComment.mutateAsync({
          content: analysisChatComment(requirement.id, "assistant", reply.reply, {
            turn: turnId,
            ...(reply.requestId ? { requestId: reply.requestId } : {}),
            ...(respondingAgentId ? { agentId: respondingAgentId } : {}),
          }),
        });
      }
      setChatNotice(null);
      setChatRetryTurn(null);
      setAssistantSuggestions(reply.suggestions);
      setAnalysisCitations(reply.citations ?? []);
      setAnalysisMaterialUsage(reply.materialUsage ?? null);
      await timeline.refetch();
      onChanged();
      return true;
    } catch (error) {
      if (isWorkbenchTransportError(error) && error.retryable) {
        setChatNotice(
          error.kind === "poll_timeout"
            ? DOCS_COPY.analysisSessionPollTimeoutNotice
            : error.kind === "network"
              ? DOCS_COPY.analysisSessionNetworkNotice
              : DOCS_COPY.analysisSessionTimeoutNotice,
        );
        setChatRetryTurn({ turnId, message });
        try {
          await timeline.refetch();
        } catch {
          // The degraded notice already tells the reader to refresh later.
        }
        return false;
      }
      setChatError(`${DOCS_COPY.analysisSessionFailed}${errorText(error)}`);
      return false;
    } finally {
      setChatBusy(false);
    }
  };

  const retryAnalysisMessage = async (): Promise<void> => {
    const pending = chatRetryTurn;
    if (!pending || chatBusy) return;
    if (analysisTurns.some((turn) => turn.role === "assistant" && turn.turn === pending.turnId)) {
      setChatRetryTurn(null);
      setChatNotice(null);
      return;
    }
    await sendAnalysisMessage(pending.message, {
      turnId: pending.turnId,
      skipUserComment: true,
    });
  };

  const saveDecisionComment = async (content: string) => {
    await createComment.mutateAsync({ content });
    await timeline.refetch();
    onChanged();
  };

  const confirmSplitList = async (input: {
    scope: string[];
    exclusions: string[];
    children: SplitDraftChild[];
  }) => {
    await createComment.mutateAsync({
      content: analysisSplitComment(requirement.id, input),
    });
    await timeline.refetch();
    onChanged();
  };

  const createSplitChildIssues = async (input: {
    children: SplitDraftChild[];
    enterGate2: boolean;
  }): Promise<SplitChildrenCreateResult> => {
    const result = await createSplitChildren({
      issueId,
      children: input.children,
      enterGate2: input.enterGate2,
    });
    await timeline.refetch();
    onChanged();
    return result;
  };

  const splitConfirmed = useMemo(
    () => hasAnalysisSplitConfirmation(comments, requirement.id),
    [comments, requirement.id],
  );

  const initialSplitDraft = useMemo(
    () => parseLatestAnalysisSplitDraft(comments, requirement.id),
    [comments, requirement.id],
  );

  const splitSourceOptions = useMemo(
    () => buildSplitSourceOptions(analysisPackage, catalog),
    [analysisPackage, catalog],
  );

  const saveSplitDraft = async (snapshot: AnalysisSplitDraftSnapshot) => {
    await createComment.mutateAsync({
      content: analysisSplitDraftComment(requirement.id, snapshot),
    });
    await timeline.refetch();
    onChanged();
  };

  const approveNextGate = async (gateId: AnalysisGateId, noteOverride?: string) => {
    if (gateBusy) return;
    setGateBusy(true);
    setGateError(null);
    setGateProblems([]);
    setGateNotice(null);
    setHandoffNotice(null);
    setHandoffError(null);
    try {
      const result = await submitRequirementGate({
        issueId,
        gateId,
        note: noteOverride ?? gateNote,
        architectureChanged: gateId === "gate_5" && architectureChanged,
      });
      try {
        await updateIssue.mutateAsync({
          id: issueId,
          status: gateId as IssueStatus,
          suppress_run: true,
        });
      } catch {
        // A custom workflow may not carry the seeded gate column; the gate
        // comment itself is still recorded and drives the lifecycle.
      }
      setGateNote("");
      setArchitectureOverride(null);
      const recorded = result.recordedDocuments
        .map((doc) => `${doc.kind}《${doc.title}》revision=${doc.revision}`)
        .join("、");
      setGateNotice(
        `${DOCS_COPY.gateApprovedNotice(result.gateTitle || ANALYSIS_GATE_TITLES[gateId])}${
          recorded ? ` ${DOCS_COPY.gateRecordedDocs(recorded)}` : ""
        }`,
      );
      if (gateId === "gate_5" && prdDocRef && uedDocRef && contractDocRef) {
        try {
          const manifest = buildHandoffManifest({
            requirementId: requirement.id,
            requirementTitle: requirement.title,
            prd: prdDocRef,
            ued: uedDocRef,
            contract: contractDocRef,
            architecture: architectureDocRef,
            architectureChanged,
            impact: architectureAnalysis,
            pkg: analysisPackage,
            recordedDocuments: result.recordedDocuments,
          });
          await createComment.mutateAsync({ content: manifest.comment });
          setHandoffNotice(DOCS_COPY.g5HandoffNotice);
        } catch (handoffFailure) {
          setHandoffError(`生成交接清单失败：${errorText(handoffFailure)}`);
        }
      }
      await timeline.refetch();
      onChanged();
    } catch (error) {
      setGateError(`${DOCS_COPY.gateFailed}${describeDocsActionError(error).title}`);
      setGateProblems(gateProblemsFromError(error));
    } finally {
      setGateBusy(false);
    }
  };

  const getLatestPrdDoc = async (docId: string): Promise<{ content: string; revision: number }> => {
    const latest = (await api.getDoc(docId)) as { content?: string; revision?: number };
    return {
      content: latest?.content ?? "",
      revision: typeof latest?.revision === "number" ? latest.revision : 0,
    };
  };

  const requestPrdChanges = async (raw: string): Promise<boolean> => {
    const feedback = raw.trim();
    if (!feedback || !prdDocId || prdBusy) return false;
    setPrdBusy(true);
    setPrdError(null);
    setPrdNotice(null);
    try {
      await sendAnalysisMessage(feedback);
      const latest = await getLatestPrdDoc(prdDocId);
      const revised = revisePrdFromFeedback(latest.content, feedback);
      setPendingRevision({
        baseRevision: latest.revision,
        content: revised.content,
        feedback,
        diff: diffPrdDocuments(latest.content, revised.content),
        conflict: false,
      });
      return true;
    } catch (error) {
      setPrdError(`${DOCS_COPY.prdReviseFailed}${errorText(error)}`);
      return false;
    } finally {
      setPrdBusy(false);
    }
  };

  const applyPendingRevision = async (): Promise<void> => {
    if (!pendingRevision || !prdDocId || prdBusy) return;
    setPrdBusy(true);
    setPrdError(null);
    setPrdNotice(null);
    try {
      await updateDoc.mutateAsync({
        id: prdDocId,
        baseRevision: pendingRevision.baseRevision,
        content: pendingRevision.content,
        message: "PRD 会话修订",
      });
      setPendingRevision(null);
      setPrdNotice(DOCS_COPY.prdRevisionApplied);
      onRefreshCatalog();
      onChanged();
      await prdDetail.refetch();
      void previousPrdVersion.refetch();
    } catch (error) {
      if (isRevisionConflict(error)) {
        try {
          const latest = await getLatestPrdDoc(prdDocId);
          const revised = revisePrdFromFeedback(latest.content, pendingRevision.feedback);
          setPendingRevision({
            baseRevision: latest.revision,
            content: revised.content,
            feedback: pendingRevision.feedback,
            diff: diffPrdDocuments(latest.content, revised.content),
            conflict: true,
          });
          await prdDetail.refetch();
        } catch (reloadError) {
          setPrdError(`${DOCS_COPY.prdRevisionApplyFailed}${errorText(reloadError)}`);
        }
      } else {
        setPrdError(`${DOCS_COPY.prdRevisionApplyFailed}${errorText(error)}`);
      }
    } finally {
      setPrdBusy(false);
    }
  };

  const autoRepairPrd = async (): Promise<void> => {
    if (!prdDocId || prdBusy || autoRepairUsed) return;
    setPrdBusy(true);
    setPrdError(null);
    setPrdNotice(null);
    try {
      const latest = await getLatestPrdDoc(prdDocId);
      const repaired = repairPrdContent({
        content: latest.content,
        catalog,
        pkg: analysisPackage,
      });
      setAutoRepairUsed(true);
      if (!repaired.changed) {
        setPrdNotice(DOCS_COPY.prdAutoRepairNoChange);
        return;
      }
      try {
        await updateDoc.mutateAsync({
          id: prdDocId,
          baseRevision: latest.revision,
          content: repaired.content,
          message: "PRD 自动修订",
        });
        setPrdNotice(DOCS_COPY.prdAutoRepairApplied);
        onRefreshCatalog();
        onChanged();
        await prdDetail.refetch();
        void previousPrdVersion.refetch();
      } catch (error) {
        if (isRevisionConflict(error)) {
          const latestAgain = await getLatestPrdDoc(prdDocId);
          const repairedAgain = repairPrdContent({
            content: latestAgain.content,
            catalog,
            pkg: analysisPackage,
          });
          setPendingRevision({
            baseRevision: latestAgain.revision,
            content: repairedAgain.content,
            feedback: "自动修订",
            diff: diffPrdDocuments(latestAgain.content, repairedAgain.content),
            conflict: true,
          });
          await prdDetail.refetch();
        } else {
          setPrdError(`${DOCS_COPY.prdAutoRepairFailed}${errorText(error)}`);
        }
      }
    } catch (error) {
      setPrdError(`${DOCS_COPY.prdAutoRepairFailed}${errorText(error)}`);
    } finally {
      setPrdBusy(false);
    }
  };

  const getLatestDoc = async (docId: string): Promise<{ content: string; revision: number }> => {
    const latest = (await api.getDoc(docId)) as { content?: string; revision?: number };
    return {
      content: latest?.content ?? "",
      revision: typeof latest?.revision === "number" ? latest.revision : 0,
    };
  };

  const requestUedChanges = async (raw: string): Promise<boolean> => {
    const feedback = raw.trim();
    if (!feedback || !uedDocId || uedBusy) return false;
    setUedBusy(true);
    setUedError(null);
    setUedNotice(null);
    try {
      await sendAnalysisMessage(feedback);
      const latest = await getLatestDoc(uedDocId);
      const revised = reviseUedFromFeedback(latest.content, feedback);
      setPendingUedRevision({
        baseRevision: latest.revision,
        content: revised.content,
        feedback,
        diff: diffUedDocuments(latest.content, revised.content),
        conflict: false,
      });
      return true;
    } catch (error) {
      setUedError(`${DOCS_COPY.uedReviseFailed}${errorText(error)}`);
      return false;
    } finally {
      setUedBusy(false);
    }
  };

  const applyPendingUedRevision = async (): Promise<void> => {
    if (!pendingUedRevision || !uedDocId || uedBusy) return;
    setUedBusy(true);
    setUedError(null);
    setUedNotice(null);
    try {
      await updateDoc.mutateAsync({
        id: uedDocId,
        baseRevision: pendingUedRevision.baseRevision,
        content: pendingUedRevision.content,
        message: "UED 会话修订",
      });
      setPendingUedRevision(null);
      setUedNotice(DOCS_COPY.uedRevisionApplied);
      onRefreshCatalog();
      onChanged();
      await uedDetail.refetch();
      void previousUedVersion.refetch();
    } catch (error) {
      if (isRevisionConflict(error)) {
        try {
          const latest = await getLatestDoc(uedDocId);
          const revised = reviseUedFromFeedback(latest.content, pendingUedRevision.feedback);
          setPendingUedRevision({
            baseRevision: latest.revision,
            content: revised.content,
            feedback: pendingUedRevision.feedback,
            diff: diffUedDocuments(latest.content, revised.content),
            conflict: true,
          });
          await uedDetail.refetch();
        } catch (reloadError) {
          setUedError(`${DOCS_COPY.uedRevisionApplyFailed}${errorText(reloadError)}`);
        }
      } else {
        setUedError(`${DOCS_COPY.uedRevisionApplyFailed}${errorText(error)}`);
      }
    } finally {
      setUedBusy(false);
    }
  };

  const regenerateUedFromPrd = async (): Promise<void> => {
    if (!uedDocId || !prdDocId || uedBusy || uedRegenerating) return;
    setUedRegenerating(true);
    setUedError(null);
    setUedNotice(null);
    try {
      const latestPrd = (await api.getDoc(prdDocId)) as {
        content?: string;
        revision?: number;
        title?: string;
      };
      const latestUed = await getLatestDoc(uedDocId);
      const currentPrdRevision =
        typeof latestPrd?.revision === "number" ? latestPrd.revision : prdRevision ?? 0;
      const prdSource = {
        docId: prdDocId,
        title: latestPrd?.title ?? prdDetail.data?.title ?? "PRD",
        revision: currentPrdRevision,
        content: latestPrd?.content ?? prdContent,
      };
      const draft = await generateUedDraftWithFallback({
        projectId: project.id,
        issueId,
        requirementId: requirement.id,
        requirementTitle: requirement.title,
        projectName: catalog.projectName || project.title,
        catalog,
        parentRequirement: parentRequirementId,
        prd: prdSource,
      });
      const bundle = draft.bundle;
      setPendingUedRevision({
        baseRevision: latestUed.revision,
        content: bundle.content,
        feedback: "按最新 PRD 重新生成",
        diff: diffUedDocuments(latestUed.content, bundle.content),
        conflict: false,
      });
      setUedNotice(
        draft.source === "ai"
          ? DOCS_COPY.uedRegeneratedPendingAi
          : DOCS_COPY.uedRegeneratedPendingTemplate(draft.fallbackReason || "未知原因"),
      );
    } catch (error) {
      setUedError(`${DOCS_COPY.uedRegenerateFailed}${errorText(error)}`);
    } finally {
      setUedRegenerating(false);
    }
  };

  const refetchStaleDetail = async (kind: "prd" | "ued" | "contract" | "architecture") => {
    if (kind === "prd") {
      await prdDetail.refetch();
      void previousPrdVersion.refetch();
    } else if (kind === "ued") {
      await uedDetail.refetch();
      void previousUedVersion.refetch();
    } else if (kind === "contract") {
      await contractDetail.refetch();
    } else {
      await archDetail.refetch();
    }
  };

  const getLatestSnapshot = async (
    kind: "prd" | "ued" | "contract" | "architecture",
  ): Promise<ReviewDocSnapshot | null> => {
    const current = docsSnapshots[kind];
    if (!current) return null;
    const raw = (await api.getDoc(current.docId)) as {
      title?: string;
      content?: string;
      revision?: number;
    };
    return {
      docId: current.docId,
      title: raw?.title || current.title,
      revision: typeof raw?.revision === "number" ? raw.revision : current.revision,
      content: raw?.content ?? current.content,
    };
  };

  const approveGateFromReview = async (gateId: AnalysisGateId) => {
    if (reviewBusy || gateBusy) return;
    const stage = review.stages[gateId];
    if (!stage.eligible || stage.blockedReasons.length > 0) {
      setReviewError(DOCS_COPY.gateFailed);
      setReviewProblems(stage.blockedReasons);
      return;
    }
    setReviewBusy(true);
    setReviewError(null);
    setReviewProblems([]);
    setReviewNotice(null);
    try {
      const result = await submitRequirementGate({
        issueId,
        gateId,
        architectureChanged: gateId === "gate_5" && architectureChanged,
      });
      try {
        await updateIssue.mutateAsync({
          id: issueId,
          status: gateId as IssueStatus,
          suppress_run: true,
        });
      } catch {
        // A custom workflow may not carry the seeded gate column; the gate
        // comment itself is still recorded and drives the lifecycle.
      }
      const recorded = result.recordedDocuments
        .map((doc) => `${doc.kind}《${doc.title}》revision ${doc.revision}`)
        .join("、");
      setReviewNotice(
        `${DOCS_COPY.gateApprovedNotice(result.gateTitle || ANALYSIS_GATE_TITLES[gateId])}${
          recorded ? ` ${DOCS_COPY.gateRecordedDocs(recorded)}` : ""
        }`,
      );
      await timeline.refetch();
      onChanged();
    } catch (error) {
      setReviewError(DOCS_COPY.gateFailed);
      setReviewProblems(gateProblemsFromError(error));
    } finally {
      setReviewBusy(false);
    }
  };

  const approveOverallFromReview = async () => {
    if (reviewBusy || gateBusy) return;
    const plan = planOverallApproval(review);
    if (plan.steps.length === 0) return;
    setReviewBusy(true);
    setReviewError(null);
    setReviewProblems([]);
    setReviewNotice(null);
    let approvedCount = 0;
    let stopped = false;
    try {
      for (const step of plan.steps) {
        if (step.action === "blocked") {
          setReviewError(DOCS_COPY.gateFailed);
          setReviewProblems(step.problems);
          stopped = true;
          break;
        }
        try {
          const result = await submitRequirementGate({
            issueId,
            gateId: step.gate,
            architectureChanged: step.gate === "gate_5" && architectureChanged,
          });
          try {
            await updateIssue.mutateAsync({
              id: issueId,
              status: step.gate as IssueStatus,
              suppress_run: true,
            });
          } catch {
            // Same workflow-column fallback as the single-stage approval.
          }
          approvedCount += 1;
          const recorded = result.recordedDocuments
            .map((doc) => `${doc.kind}《${doc.title}》revision ${doc.revision}`)
            .join("、");
          setReviewNotice(
            `${DOCS_COPY.gateApprovedNotice(result.gateTitle || ANALYSIS_GATE_TITLES[step.gate])}${
              recorded ? ` ${DOCS_COPY.gateRecordedDocs(recorded)}` : ""
            }`,
          );
        } catch (error) {
          setReviewError(DOCS_COPY.gateFailed);
          setReviewProblems(gateProblemsFromError(error));
          stopped = true;
          break;
        }
      }
      if (approvedCount > 0) {
        await timeline.refetch();
        onChanged();
        if (!stopped) {
          setReviewNotice("整体通过完成：已按 范围确认 → PRD 确认 → 设计确认 → 契约确认 顺序通过并推进到可研发。");
        }
      }
    } finally {
      setReviewBusy(false);
    }
  };

  const returnStageFromReview = async (gateId: AnalysisGateId, note: string) => {
    if (reviewBusy) return;
    setReviewBusy(true);
    setReviewError(null);
    setReviewProblems([]);
    setReviewNotice(null);
    try {
      await createComment.mutateAsync({
        content: analysisReturnComment({ requirementId: requirement.id, gateId, note }),
      });
      await timeline.refetch();
      onChanged();
      setReviewNotice(`${ANALYSIS_GATE_TITLES[gateId]} 已退回修改。`);
    } catch (error) {
      setReviewError(`退回修改失败：${errorText(error)}`);
    } finally {
      setReviewBusy(false);
    }
  };

  const generateStaleDraftForKind = async (
    kind: "prd" | "ued" | "contract" | "architecture",
  ) => {
    if (staleBusy) return;
    setStaleBusy(true);
    setStaleError(null);
    setStaleNotice(null);
    setStaleConflict(false);
    try {
      const latest = await getLatestSnapshot(kind);
      const docs = latest ? { ...docsSnapshots, [kind]: latest } : docsSnapshots;
      let aiPrd: PrdDraftBundle | undefined;
      let aiUed: UedDraftBundle | undefined;
      let source: "ai" | "template" | null = null;
      let fallbackReason = "";
      if (kind === "prd") {
        const draft = await generatePrdDraftWithFallback({
          projectId: project.id,
          issueId,
          requirementId: requirement.id,
          requirementTitle: requirement.title,
          projectName: catalog.projectName || project.title,
          catalog,
          pkg: analysisPackage,
        });
        source = draft.source;
        fallbackReason = draft.fallbackReason ?? "";
        if (draft.source === "ai") aiPrd = draft.bundle;
      } else if (kind === "ued" && docs.prd) {
        const prd = docs.prd;
        const draft = await generateUedDraftWithFallback({
          projectId: project.id,
          issueId,
          requirementId: requirement.id,
          requirementTitle: requirement.title,
          projectName: catalog.projectName || project.title,
          catalog,
          prd: {
            docId: prd.docId,
            title: prd.title || "PRD",
            revision: prd.revision ?? 0,
            content: prd.content,
          },
        });
        source = draft.source;
        fallbackReason = draft.fallbackReason ?? "";
        if (draft.source === "ai") aiUed = draft.bundle;
      }
      const draft = buildStaleRevisionDraft({
        artifactKind: kind,
        requirementId: requirement.id,
        requirementTitle: requirement.title,
        projectName: catalog.projectName || project.title,
        catalog,
        pkg: analysisPackage,
        docs,
        aiPrd,
        aiUed,
      });
      if (!draft) {
        setStaleError("未找到需复核的产物文档。");
        return;
      }
      setStaleDraft(draft);
      setStaleNotice(
        source === "ai"
          ? `已由 AI 模型生成 ${draft.title} 的修订草稿，请审阅后应用（草稿来源：AI 模型生成）。`
          : source === "template"
            ? `AI 模型不可用（${fallbackReason || "未知原因"}），已回退生成 ${draft.title} 的模板修订草稿，请审阅后应用（草稿来源：模板拼装）。`
            : `已生成 ${draft.title} 的修订草稿，请审阅后应用。`,
      );
    } catch (error) {
      setStaleError(`生成修订草稿失败：${errorText(error)}`);
    } finally {
      setStaleBusy(false);
    }
  };

  const applyStaleDraft = async () => {
    if (!staleDraft || staleBusy) return;
    const draft = staleDraft;
    setStaleBusy(true);
    setStaleError(null);
    setStaleNotice(null);
    try {
      await updateDoc.mutateAsync({
        id: draft.docId,
        baseRevision: draft.baseRevision ?? 0,
        content: draft.content,
        message: "上游变更复核修订",
      });
      setStaleDraft(null);
      setStaleConflict(false);
      setStaleNotice(`${draft.title} 已应用修订并更新依据 revision。`);
      onRefreshCatalog();
      onChanged();
      await refetchStaleDetail(draft.artifactKind);
    } catch (error) {
      if (isRevisionConflict(error)) {
        try {
          const latest = await getLatestSnapshot(draft.artifactKind);
          if (!latest) throw error;
          const docs = { ...docsSnapshots, [draft.artifactKind]: latest };
          const next = buildStaleRevisionDraft({
            artifactKind: draft.artifactKind,
            requirementId: requirement.id,
            requirementTitle: requirement.title,
            projectName: catalog.projectName || project.title,
            catalog,
            pkg: analysisPackage,
            docs,
          });
          if (next) {
            setStaleDraft(next);
            setStaleConflict(true);
            setStaleNotice("检测到文档已被人工编辑，已基于最新 revision 重新生成修订草稿。");
          }
          await refetchStaleDetail(draft.artifactKind);
        } catch (reloadError) {
          setStaleError(`应用修订失败：${errorText(reloadError)}`);
        }
      } else {
        setStaleError(`应用修订失败：${errorText(error)}`);
      }
    } finally {
      setStaleBusy(false);
    }
  };

  const prdPrecheckForCard = useMemo(() => {
    const extra = review.stages.gate_3.stale.map(staleReviewMessage);
    if (extra.length === 0) return prdPrecheck;
    return {
      ...prdPrecheck,
      problems: [
        ...prdPrecheck.problems,
        ...extra.filter((message) => !prdPrecheck.problems.includes(message)),
      ],
    };
  }, [prdPrecheck, review]);

  const g4PrecheckForCard = useMemo(() => {
    const extra = review.stages.gate_4.stale.map(staleReviewMessage);
    if (extra.length === 0) return g4PrecheckResult;
    return {
      ...g4PrecheckResult,
      problems: [
        ...g4PrecheckResult.problems,
        ...extra.filter((message) => !g4PrecheckResult.problems.includes(message)),
      ],
    };
  }, [g4PrecheckResult, review]);
  const requestContractChanges = async (raw: string): Promise<boolean> => {
    const feedback = raw.trim();
    if (!feedback || !contractDocId || contractBusy) return false;
    setContractBusy(true);
    setContractError(null);
    setContractNotice(null);
    try {
      await sendAnalysisMessage(feedback);
      const latest = await getLatestDoc(contractDocId);
      const revised = reviseContractFromFeedback(latest.content, feedback);
      setPendingContractRevision({
        baseRevision: latest.revision,
        content: revised.content,
        feedback,
        diff: diffContractDocuments(latest.content, revised.content),
        conflict: false,
      });
      return true;
    } catch (error) {
      setContractError(`${DOCS_COPY.g5ReviseFailed}${errorText(error)}`);
      return false;
    } finally {
      setContractBusy(false);
    }
  };

  const applyPendingContractRevision = async (): Promise<void> => {
    if (!pendingContractRevision || !contractDocId || contractBusy) return;
    setContractBusy(true);
    setContractError(null);
    setContractNotice(null);
    try {
      await updateDoc.mutateAsync({
        id: contractDocId,
        baseRevision: pendingContractRevision.baseRevision,
        content: pendingContractRevision.content,
        message: "契约与决策会话修订",
      });
      setPendingContractRevision(null);
      setContractNotice(DOCS_COPY.g5RevisionApplied);
      onRefreshCatalog();
      onChanged();
      await contractDetail.refetch();
      void previousContractVersion.refetch();
    } catch (error) {
      if (isRevisionConflict(error)) {
        try {
          const latest = await getLatestDoc(contractDocId);
          const revised = reviseContractFromFeedback(
            latest.content,
            pendingContractRevision.feedback,
          );
          setPendingContractRevision({
            baseRevision: latest.revision,
            content: revised.content,
            feedback: pendingContractRevision.feedback,
            diff: diffContractDocuments(latest.content, revised.content),
            conflict: true,
          });
          await contractDetail.refetch();
        } catch (reloadError) {
          setContractError(`${DOCS_COPY.g5RevisionApplyFailed}${errorText(reloadError)}`);
        }
      } else {
        setContractError(`${DOCS_COPY.g5RevisionApplyFailed}${errorText(error)}`);
      }
    } finally {
      setContractBusy(false);
    }
  };

  const regenerateContractFromSources = async (): Promise<void> => {
    if (!contractDocId || !prdDocId || !uedDocId || contractBusy || contractRegenerating) return;
    setContractRegenerating(true);
    setContractError(null);
    setContractNotice(null);
    try {
      const latestPrd = await getLatestDoc(prdDocId);
      const latestUed = await getLatestDoc(uedDocId);
      const latestContract = await getLatestDoc(contractDocId);
      const bundle = generateContractDraftForRequirement({
        requirementId: requirement.id,
        requirementTitle: requirement.title,
        projectName: catalog.projectName || project.title,
        catalog,
        prd: {
          docId: prdDocId,
          title: prdDetail.data?.title ?? stagePrd?.docTitle ?? "PRD",
          revision: latestPrd.revision || prdRevision || 0,
          content: latestPrd.content || prdContent,
        },
        ued: {
          docId: uedDocId,
          title: uedDetail.data?.title ?? stageUed?.docTitle ?? "UED",
          revision: latestUed.revision || uedRevision || 0,
          content: latestUed.content || uedContent,
        },
      });
      setPendingContractRevision({
        baseRevision: latestContract.revision,
        content: bundle.content,
        feedback: "按最新 PRD/UED 重新生成",
        diff: diffContractDocuments(latestContract.content, bundle.content),
        conflict: false,
      });
      setContractNotice(DOCS_COPY.g5RegeneratedPending);
    } catch (error) {
      setContractError(`${DOCS_COPY.g5RegenerateFailed}${errorText(error)}`);
    } finally {
      setContractRegenerating(false);
    }
  };

  const applyArchitectureUpdate = async (): Promise<void> => {
    if (!architectureUpdate || !archDocId || archBusy || archRevision === null) return;
    setArchBusy(true);
    setArchError(null);
    setArchNotice(null);
    try {
      await updateDoc.mutateAsync({
        id: archDocId,
        baseRevision: architecturePending?.baseRevision ?? archRevision,
        content: architectureUpdate.content,
        message: "更新 4A 架构章节（AI 草稿）",
      });
      setArchConflictRevision(null);
      if (!registeredArch?.docId) {
        await createComment.mutateAsync({
          content: artifactRegistrationComment("architecture", {
            id: archDocId,
            title: archTitle || "4A 架构",
          }),
        });
      }
      setArchNotice(DOCS_COPY.g5ArchApplied);
      await archDetail.refetch();
      await timeline.refetch();
      onRefreshCatalog();
      onChanged();
    } catch (error) {
      if (isRevisionConflict(error)) {
        try {
          const latest = (await api.getDoc(archDocId)) as { revision?: number };
          const nextRevision =
            typeof latest?.revision === "number" ? latest.revision : archRevision + 1;
          setArchConflictRevision(nextRevision);
          await archDetail.refetch();
        } catch (reloadError) {
          setArchError(`${DOCS_COPY.g5ArchApplyFailed}${errorText(reloadError)}`);
        }
      } else {
        setArchError(`${DOCS_COPY.g5ArchApplyFailed}${errorText(error)}`);
      }
    } finally {
      setArchBusy(false);
    }
  };
  const g3RiskRecord = useMemo(() => readG3RiskRecord(comments), [comments]);
  const analysisCounts = useMemo(
    () =>
      summarizeAnalysisCounts({
        pkg: analysisPackage,
        extraSelectedIds: selectedExtraMaterialIds,
        extraOptions: analysisMaterialOptions,
      }),
    [analysisPackage, selectedExtraMaterialIds, analysisMaterialOptions],
  );
  const projectKnowledgeTotal = useMemo(
    () => allKnowledgeEntries(catalog).filter((entry) => entry.status !== "已废弃").length,
    [catalog],
  );
  const [materialLocateNonce, setMaterialLocateNonce] = useState(0);
  const rootRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (materialLocateNonce === 0 || typeof window === "undefined") return;
    let frame = 0;
    let attempts = 0;
    const locate = () => {
      const selector = rootRef.current?.querySelector("[data-analysis-material-selector]");
      if (!(selector instanceof HTMLElement)) return false;
      const details = selector.closest("details");
      if (details instanceof HTMLDetailsElement && !details.open) details.open = true;
      selector.scrollIntoView?.({ block: "nearest" });
      selector.querySelector<HTMLInputElement>("[data-analysis-material-option]")?.focus();
      return true;
    };
    if (locate()) return;
    const retry = () => {
      if (locate()) return;
      attempts += 1;
      if (attempts < 10) frame = window.requestAnimationFrame(retry);
    };
    frame = window.requestAnimationFrame(retry);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [materialLocateNonce]);
  const revealExtraMaterialSelector = () => {
    onOpenEvidenceTab?.();
    setMaterialLocateNonce((nonce) => nonce + 1);
  };
  const timelineFailed = timeline.isError || issueDetail.isError;
  const timelinePending = timeline.isLoading || issueDetail.isLoading;
  const timelineErrorText = errorText(timeline.error ?? issueDetail.error);

  return (
    <section
      ref={rootRef}
      aria-label={DOCS_COPY.requirementPanelTitle}
      className="flex min-w-0 flex-col gap-4 rounded-xl border bg-background p-4"
    >
      {timelineFailed ? (
        <div
          role="alert"
          data-studio-timeline-state="error"
          className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-caption text-destructive"
        >
          <p className="flex min-w-0 flex-1 items-start gap-1.5">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">
              {DOCS_COPY.studioTimelineFailed(timelineErrorText)}
            </span>
          </p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => {
              void timeline.refetch();
              void issueDetail.refetch();
            }}
          >
            {DOCS_COPY.retry}
          </Button>
        </div>
      ) : timelinePending ? (
        <div
          role="status"
          data-studio-timeline-state="loading"
          className="flex items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-caption text-muted-foreground"
        >
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {DOCS_COPY.studioTimelineLoading}
        </div>
      ) : null}
      <header className="flex min-w-0 flex-col gap-2">
        <RequirementStageBadge stage={chainStage} size="md" />
        <RequirementStageTrail stage={chainStage} />
      </header>
      <EpicGateStrip stage={chainStage} />
      <EpicNextStrip stage={chainStage} />

      <div
        role="group"
        aria-label={DOCS_COPY.studioContextCapsulesLabel}
        data-studio-capsules
        className="flex flex-wrap items-center gap-1.5"
      >
        <CountCapsule
          capsuleAttr="context"
          capsuleKey="assembled"
          scope="requirement"
          label=""
          value={DOCS_COPY.studioContextAssembled}
          hint={DOCS_COPY.studioContextAssembledHint}
          onClick={() => onOpenEvidenceTab?.()}
        />
        <CountCapsule
          capsuleAttr="context"
          capsuleKey="materials"
          scope="requirement"
          label="本需求素材"
          value={
            analysisCounts.materials.traceMissing > 0
              ? `${analysisCounts.materials.traceTotal}（缺 ${analysisCounts.materials.traceMissing}）`
              : analysisCounts.materials.traceTotal
          }
          hint={DOCS_COPY.studioCountHintMaterials(
            analysisCounts.materials.traceTotal,
            analysisCounts.materials.traceFound,
            analysisCounts.materials.traceMissing,
            analysisCounts.projectMaterialsTotal,
            analysisCounts.extra.total,
          )}
          onClick={() => onOpenEvidenceTab?.()}
        />
        <CountCapsule
          capsuleAttr="context"
          capsuleKey="selectedMaterials"
          scope="extra"
          label="追加素材"
          value={`${analysisCounts.extra.selected}/${analysisCounts.extra.total}`}
          hint={DOCS_COPY.studioCountHintExtraMaterials(
            analysisCounts.extra.selected,
            analysisCounts.extra.total,
            analysisCounts.materials.traceFound,
          )}
          onClick={revealExtraMaterialSelector}
        />
        <CountCapsule
          capsuleAttr="context"
          capsuleKey="knowledge"
          scope="requirement"
          label="本需求知识"
          value={analysisCounts.knowledge.total}
          hint={DOCS_COPY.studioCountHintKnowledge(
            analysisCounts.knowledge.total,
            analysisCounts.knowledge.confirmed,
            analysisCounts.knowledge.pending,
            analysisCounts.knowledge.deprecated,
            analysisCounts.knowledge.missing,
            projectKnowledgeTotal,
          )}
          onClick={() => onOpenEvidenceTab?.()}
        />
        <CountCapsule
          capsuleAttr="context"
          capsuleKey="pending"
          scope="requirement"
          label="待确认知识"
          value={analysisCounts.knowledge.pending}
          hint={DOCS_COPY.studioCountHintPendingKnowledge(analysisCounts.knowledge.pending)}
          onClick={() => onOpenEvidenceTab?.()}
        />
        <CountCapsule
          capsuleAttr="context"
          capsuleKey="openQuestions"
          scope="requirement"
          label="未决 OQ"
          value={analysisCounts.openQuestions}
          hint={DOCS_COPY.studioCountHintOpenQuestions(analysisCounts.openQuestions)}
          onClick={() => onOpenEvidenceTab?.()}
        />
        <CountCapsule
          capsuleAttr="context"
          capsuleKey="stageDocs"
          scope="requirement"
          label="阶段文档"
          value={analysisCounts.stageDocs}
          hint={DOCS_COPY.studioCountHintStageDocs(analysisCounts.stageDocs)}
          onClick={() => onOpenEvidenceTab?.()}
        />
        <CountGlossary scope="studio" />
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-context-capsule-action
          onClick={() => onOpenEvidenceTab?.()}
        >
          {DOCS_COPY.studioContextOpenEvidence}
        </Button>
      </div>

      <AnalysisSessionPanel
        requirement={requirement}
        comments={comments}
        timelineReady={timeline.data !== undefined}
        timelineRefetch={timeline.refetch}
        pkg={analysisPackage}
        turns={analysisTurns}
        busy={chatBusy}
        unavailable={chatUnavailable}
        error={chatError}
        notice={chatNotice}
        canRetry={chatRetryTurn !== null}
        onRetry={() => {
          void retryAnalysisMessage();
        }}
        onRefresh={() => {
          void timeline.refetch();
        }}
        resolveAgentName={(agentId) =>
          assistant.config?.agents.find((agent) => agent.id === agentId)?.name ?? null
        }
        onSend={async (message) => {
          await sendAnalysisMessage(message);
        }}
        onOpenStageDoc={onOpenStageDoc}
        onOpenKnowledge={onOpenKnowledge}
        agentPrompt={agentPrompt}
        assistantPicker={assistant.picker}
        materialOptions={analysisMaterialOptions}
        selectedExtraMaterialIds={selectedExtraMaterialIds}
        onToggleMaterial={toggleExtraMaterial}
        citations={analysisCitations}
        materialUsage={analysisMaterialUsage}
      />

      <section
        aria-label={DOCS_COPY.gateProgressTitle}
        className="grid gap-2 rounded-xl border bg-card p-3"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h4 className="text-label font-semibold">{DOCS_COPY.gateProgressTitle}</h4>
        </div>
        {g3RiskRecord ? (
          <section
            aria-label={DOCS_COPY.g3RiskRecordTitle(g3RiskRecord.count)}
            data-g3-risk-record={g3RiskRecord.count}
            className="grid gap-1 rounded-lg border bg-background p-2.5 text-caption"
          >
            <p className="font-medium text-foreground">
              {DOCS_COPY.g3RiskRecordTitle(g3RiskRecord.count)}
            </p>
            <p className="text-muted-foreground">{DOCS_COPY.g3RiskRecordHint}</p>
            <ul className="list-disc pl-4 text-muted-foreground">
              {g3RiskRecord.risks.map((risk) => (
                <li key={risk} className="break-words">
                  {risk}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {nextGate ? (
          <GatePrecheckPanel
            issueId={issueId}
            gateId={nextGate}
            requirementType={requirement.requirementType}
            requirementId={requirement.id}
            architectureChanged={architectureChanged}
            onApplyDescription={async (nextDescription) => {
              await updateIssue.mutateAsync({ id: issueId, description: nextDescription });
              await timeline.refetch();
            }}
            clarificationValues={{
              scope: g2DraftValues.scope,
              exclusions: g2DraftValues.exclusions,
            }}
            onLocate={(item) => {
              setG2FocusRequest({
                target: precheckLocateTarget(item, nextGate),
                nonce: Date.now(),
              });
            }}
            onClarifyApplied={(field, value) => {
              setG2ClarifyRequest({ field, value, nonce: Date.now() });
              void timeline.refetch();
              void issueDetail.refetch();
            }}
          />
        ) : null}

        {nextGate ? (
          nextGate === "gate_2" ? (
            <G2ConfirmationCard
              requirementId={requirement.id}
              pkg={analysisPackage}
              suggestions={assistantSuggestions}
              gateBusy={gateBusy}
              busy={chatBusy}
              splitConfirmed={splitConfirmed}
              onSaveDecision={saveDecisionComment}
              onApproveG2={(note) => approveNextGate("gate_2", note)}
              onRequestChanges={sendAnalysisMessage}
              onConfirmSplit={confirmSplitList}
              onCreateSplitChildren={createSplitChildIssues}
              sourceOptions={splitSourceOptions}
              initialSplitDraft={initialSplitDraft}
              onSaveSplitDraft={saveSplitDraft}
              focusRequest={g2FocusRequest}
              clarifyRequest={g2ClarifyRequest}
              onDraftValuesChange={setG2DraftValues}
            />
          ) : nextGate === "gate_3" ? (
            <G3ConfirmationCard
              requirementId={requirement.id}
              doc={
                prdDocId
                  ? {
                      docId: prdDocId,
                      title:
                        prdDetail.data?.title ??
                        stagePrd?.docTitle ??
                        autoPrdDoc?.title ??
                        "PRD",
                      revision: prdRevision,
                      content: prdContent,
                    }
                  : null
              }
              pkg={analysisPackage}
              precheck={prdPrecheckForCard}
              previousDiff={previousPrdDiff}
              pendingRevision={pendingRevision}
              generating={autoGenBusy}
              gateBusy={gateBusy}
              busy={prdBusy || chatBusy}
              autoRepairUsed={autoRepairUsed}
              notice={prdNotice}
              error={prdError}
              generateError={autoGenError}
              onApproveG3={() =>
                approveNextGate(
                  "gate_3",
                  formatG3RiskNote(prdPrecheckForCard.risks, gateNote),
                )
              }
              onRequestChanges={requestPrdChanges}
              onApplyRevision={applyPendingRevision}
              onDiscardRevision={() => setPendingRevision(null)}
              onAutoRepair={autoRepairPrd}
            />
          ) : nextGate === "gate_4" ? (
            <G4ConfirmationCard
              requirementId={requirement.id}
              doc={
                uedDocId
                  ? {
                      docId: uedDocId,
                      title:
                        uedDetail.data?.title ??
                        stageUed?.docTitle ??
                        autoUedDoc?.title ??
                        "UED",
                      revision: uedRevision,
                      content: uedContent,
                    }
                  : null
              }
              prd={
                prdDocId
                  ? {
                      docId: prdDocId,
                      title:
                        prdDetail.data?.title ??
                        stagePrd?.docTitle ??
                        autoPrdDoc?.title ??
                        "PRD",
                      revision: prdRevision,
                    }
                  : null
              }
              precheck={g4PrecheckForCard}
              previousDiff={previousUedDiff}
              pendingRevision={pendingUedRevision}
              generating={autoUedBusy}
              gateBusy={gateBusy}
              busy={uedBusy || chatBusy}
              regenerating={uedRegenerating}
              notice={uedNotice}
              error={uedError}
              generateError={autoUedError}
              onApproveG4={() => approveNextGate("gate_4")}
              onRequestChanges={requestUedChanges}
              onApplyRevision={applyPendingUedRevision}
              onDiscardRevision={() => setPendingUedRevision(null)}
              onRegenerate={regenerateUedFromPrd}
            />
          ) : (
            <G5ConfirmationCard
              requirementId={requirement.id}
              prd={prdDocRef}
              ued={uedDocRef}
              contract={contractDocRef}
              architecture={architectureDocRef}
              impact={architectureAnalysis}
              architectureChanged={architectureChanged}
              architecturePending={architecturePending}
              precheck={g5PrecheckResult}
              previousDiff={previousContractDiff}
              pendingRevision={pendingContractRevision}
              generating={autoContractBusy}
              gateBusy={gateBusy}
              busy={contractBusy || chatBusy}
              archBusy={archBusy || autoArchBusy}
              regenerating={contractRegenerating}
              notice={contractNotice}
              error={contractError}
              generateError={autoContractError}
              archNotice={archNotice}
              archError={archError ?? autoArchError}
              onApproveG5={() => approveNextGate("gate_5")}
              onToggleArchitectureChanged={(changed) => setArchitectureOverride(changed)}
              onRequestChanges={requestContractChanges}
              onApplyRevision={applyPendingContractRevision}
              onDiscardRevision={() => setPendingContractRevision(null)}
              onRegenerateContract={regenerateContractFromSources}
              onApplyArchitectureUpdate={applyArchitectureUpdate}
            />
          )
        ) : (
          <p role="status" className="rounded-lg border bg-primary/5 px-3 py-2 text-caption">
            {DOCS_COPY.gateAllPassed}
          </p>
        )}

        {gateNotice ? (
          <p role="status" className="rounded-lg border bg-muted/30 px-3 py-2 text-caption">
            {gateNotice}
          </p>
        ) : null}
        {handoffNotice ? (
          <p
            role="status"
            data-g5-handoff-notice
            className="rounded-lg border bg-primary/5 px-3 py-2 text-caption"
          >
            {handoffNotice}
          </p>
        ) : null}
        {handoffError ? (
          <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{handoffError}</span>
          </p>
        ) : null}
        {gateError ? (
          <div role="alert" className="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-caption text-destructive">
            <p className="flex items-start gap-1.5">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{gateError}</span>
            </p>
            {gateProblems.length > 0 ? (
              <div>
                <p className="font-medium">{DOCS_COPY.gateProblemsTitle}</p>
                <ul className="mt-1 list-disc pl-4">
                  {gateProblems.map((problem) => (
                    <li key={problem} className="break-words">
                      {problem}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => {
                  void timeline.refetch();
                  void issueDetail.refetch();
                }}
              >
                {DOCS_COPY.gateRefreshLatest}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={gateBusy}
                onClick={() => void approveNextGate(nextGate ?? "gate_2")}
              >
                {DOCS_COPY.gateRetryAction}
              </Button>
            </div>
          </div>
        ) : null}
      </section>

      <div
        role="group"
        aria-label="分析评审模式"
        className="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2"
      >
        <span className="text-caption text-muted-foreground">{REVIEW_MODE_COPY.label}</span>
        <Button
          type="button"
          size="xs"
          variant={reviewMode === "review" ? "default" : "outline"}
          aria-pressed={reviewMode === "review"}
          onClick={() => setReviewMode("review")}
        >
          {REVIEW_MODE_COPY.consolidated}
        </Button>
        <Button
          type="button"
          size="xs"
          variant={reviewMode === "strict" ? "default" : "outline"}
          aria-pressed={reviewMode === "strict"}
          onClick={() => setReviewMode("strict")}
        >
          {REVIEW_MODE_COPY.strict}
        </Button>
      </div>

      {reviewMode === "review" ? (
        <AnalysisReviewPanel
          review={review}
          mode={reviewMode}
          busy={reviewBusy || gateBusy}
          notice={reviewNotice}
          error={reviewError}
          problems={reviewProblems}
          onApproveStage={approveGateFromReview}
          onReturnStage={returnStageFromReview}
          onOverallApprove={approveOverallFromReview}
          staleDraft={staleDraft}
          staleBusy={staleBusy}
          staleNotice={staleNotice}
          staleError={staleError}
          staleConflict={staleConflict}
          onGenerateStaleDraft={generateStaleDraftForKind}
          onApplyStaleDraft={applyStaleDraft}
          onDiscardStaleDraft={() => {
            setStaleDraft(null);
            setStaleConflict(false);
          }}
          onOpenStageDoc={onOpenStageDoc}
        />
      ) : null}

      <section aria-label={DOCS_COPY.artifactTitle} className="grid gap-2">
        <div>
          <h4 className="text-label font-semibold">{DOCS_COPY.artifactTitle}</h4>
          <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.artifactHint}</p>
        </div>
        <div className="grid gap-3 xl:grid-cols-2">
          {ANALYSIS_ARTIFACT_CONFIGS.map((config) => (
            <ArtifactCard
              key={config.kind}
              kind={config.kind}
              wsId={wsId}
              project={project}
              requirement={requirement}
              parentRequirementId={parentRequirementId}
              catalog={catalog}
              prd={prd}
              markers={markers}
              timelineRefetch={timeline.refetch}
              onChanged={() => {
                onChanged();
                if (prdDocId) void prdDetail.refetch();
                if (uedDocId) void uedDetail.refetch();
              }}
              onRefreshCatalog={onRefreshCatalog}
            />
          ))}
        </div>
      </section>

      <KnowledgeReference
        requirement={requirement}
        catalog={catalog}
        onOpenResearchWorkbench={onOpenResearchWorkbench}
      />
    </section>
  );
}
