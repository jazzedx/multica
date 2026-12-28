"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { docDetailOptions, useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import type { Project } from "@multica/core/types";
import type { ContractRecord } from "@multica/custom-omac/model";
import { AlertCircle, FileText, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import type { ResearchWorkbenchTarget, WorkbenchRequirement } from "../workbench-model";
import { useAssistantAgent } from "../assistant-picker";
import { askWorkshopAssistant } from "./api";
import { ArchitectureBaselinePanel } from "./architecture-baseline";
import { DOCS_COPY } from "./copy";
import { CountCapsule, CountGlossary } from "./count-capsule";
import {
  buildWorkshopBasisCounts,
  summarizeWorkshopMaterialSelection,
} from "./count-model";
import type { DocsCatalog } from "./model";
import { StageDocEditor, inputClass } from "./stage-doc-editor";
import { VariantPanel } from "./variant-panel";
import {
  applyExternalRedaction,
  evaluateFinalizeGate,
  setExternalRedactionAck,
} from "./variant-model";
import {
  WORKSHOP_LENGTHS,
  WORKSHOP_SCOPES,
  WORKSHOP_TEMPLATES,
  assembleWorkshopContext,
  buildLocalWorkshopBody,
  buildLocalWorkshopOutline,
  buildWorkshopAssistantMessage,
  buildWorkshopDocContent,
  checkWorkshopDocument,
  defaultWorkshopParams,
  inferWorkshopTemplate,
  parseWorkshopDocMeta,
  replaceWorkshopDocBody,
  resolveWorkshopMaterialSelection,
  setWorkshopDocStatus,
  validateWorkshopParams,
  workshopDiffLines,
  workshopDocTitle,
  workshopDocsFromCatalog,
  workshopTemplate,
  type WorkshopContext,
  type WorkshopDiffLine,
  type WorkshopDocSnapshot,
  type WorkshopDocStatus,
  type WorkshopLength,
  type WorkshopParams,
  type WorkshopScope,
  type WorkshopSource,
  type WorkshopTemplateKey,
} from "./workshop-model";
import type { DocumentCitation, MaterialUsage } from "./material-model";
import { WorkshopMaterialUsageSection } from "./workshop-workspace-panels";
import {
  buildWorkshopCapsules,
  buildWorkshopSteps,
  type WorkshopEntryRequest,
  type WorkshopFlowStep,
  type WorkshopSessionSeed,
  type WorkshopWorkspaceSnapshot,
} from "./workshop-workspace-model";

export interface WorkshopZoneProps {
  wsId: string;
  project: Project;
  catalog: DocsCatalog;
  requirements: readonly WorkbenchRequirement[];
  /** Optional full project requirement pool (including delivered requirements). */
  projectRequirements?: readonly WorkbenchRequirement[];
  /** Optional dev-workbench contracts for delivery evidence / release facts. */
  contracts?: readonly ContractRecord[];
  onRefreshCatalog: () => void;
  onChanged: () => void;
  onOpenStageDoc: (docId: string) => void;
  onOpenResearchWorkbench: (target: ResearchWorkbenchTarget) => void;
  /** Restores a previously opened workshop session when the workspace remounts. */
  initialSession?: WorkshopSessionSeed | null;
  /** Entry context from the library "让 AI 生成一份" action. */
  entryRequest?: WorkshopEntryRequest | null;
  /** Reports live workshop state for the shared right rail header and panels. */
  onWorkspaceStateChange?: (snapshot: WorkshopWorkspaceSnapshot) => void;
}

type WorkshopStep = WorkshopFlowStep;

const EMPTY_CONTRACTS: readonly ContractRecord[] = [];

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

/**
 * Loads current content and (when doc version history is available) the
 * previous version of each included stage doc so change notices can cite
 * old → new revision differences and PRD acceptance criteria can be parsed.
 * Failures degrade to no snapshot; the offline body marks the gap.
 */
async function loadWorkshopDocSnapshots(
  context: WorkshopContext,
): Promise<WorkshopDocSnapshot[]> {
  const unique = new Map<string, WorkshopSource>();
  for (const source of context.stageDocs) {
    if (!source.docId || unique.has(source.docId)) continue;
    unique.set(source.docId, source);
  }
  const sources = [...unique.values()].slice(0, 8);
  const loaded = await Promise.all(
    sources.map(async (source): Promise<WorkshopDocSnapshot | null> => {
      const docId = source.docId!;
      try {
        const detail = await api.getDoc(docId);
        let previousContent: string | undefined;
        let previousRevision: number | null = null;
        const listVersions = (api as unknown as {
          listDocVersions?: (id: string) => Promise<{ number: number }[]>;
        }).listDocVersions;
        const getDocVersion = (api as unknown as {
          getDocVersion?: (id: string, number: number) => Promise<{ content?: string } | null>;
        }).getDocVersion;
        if (
          typeof listVersions === "function" &&
          typeof getDocVersion === "function" &&
          detail.revision > 1
        ) {
          const versions = await listVersions(docId).catch(() => []);
          const sorted = [...versions].sort((left, right) => right.number - left.number);
          const previous =
            sorted.find((version) => version.number < detail.revision) ?? sorted[1] ?? null;
          if (previous) {
            const version = await getDocVersion(docId, previous.number).catch(() => null);
            if (version?.content !== undefined) {
              previousContent = version.content;
              previousRevision = previous.number;
            }
          }
        }
        return {
          docId,
          title: detail.title || source.title,
          category: source.status || "其他",
          revision: detail.revision ?? source.revision ?? null,
          content: detail.content,
          ...(previousContent !== undefined ? { previousRevision, previousContent } : {}),
        };
      } catch {
        return null;
      }
    }),
  );
  return loaded.filter((entry): entry is WorkshopDocSnapshot => entry !== null);
}

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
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

function sourceKindLabel(kind: WorkshopSource["kind"]): string {
  switch (kind) {
    case "knowledge":
      return DOCS_COPY.workshop.sourceKindKnowledge;
    case "open_question":
      return DOCS_COPY.workshop.sourceKindOq;
    case "requirement":
      return DOCS_COPY.workshop.sourceKindRequirement;
    case "stage_doc":
      return DOCS_COPY.workshop.sourceKindStageDoc;
    case "archive_doc":
      return DOCS_COPY.variants.sourceKindArchive;
    default:
      return DOCS_COPY.workshop.sourceKindMaterial;
  }
}

function SourceGroup({
  label,
  sources,
  onOpenDoc,
}: {
  label: string;
  sources: readonly WorkshopSource[];
  onOpenDoc?: (docId: string) => void;
}) {
  if (sources.length === 0) return null;
  return (
    <div className="grid gap-1">
      <h4 className="text-caption font-medium text-muted-foreground" data-workshop-source-group>
        {label}
      </h4>
      <ul className="grid gap-1">
        {sources.map((source) => (
          <li
            key={`${source.kind}-${source.id}`}
            data-workshop-source={source.id}
            data-pending={source.confirmed ? undefined : "true"}
            className={cn(
              "flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border px-2 py-1 text-caption",
              source.confirmed ? "bg-background" : "border-primary/30 bg-primary/5",
            )}
          >
            {source.kind === "stage_doc" && source.docId && onOpenDoc ? (
              <button
                type="button"
                data-workshop-source-open={source.docId}
                title={DOCS_COPY.workshop.sourceOpenHint(source.ref)}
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
              {source.confirmed ? DOCS_COPY.workshop.sourceConfirmed : DOCS_COPY.workshop.sourcePending}
            </Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ContextSources({
  context,
  selectedMaterialCount = 0,
  onOpenStageDoc,
}: {
  context: WorkshopContext;
  selectedMaterialCount?: number;
  onOpenStageDoc?: (docId: string) => void;
}) {
  const basisCounts = useMemo(() => buildWorkshopBasisCounts(context), [context]);
  const total =
    context.knowledge.length +
    context.openQuestions.length +
    context.requirements.length +
    context.stageDocs.length +
    context.materials.length +
    context.archiveDocs.length +
    context.changeDiffs.length +
    context.prdRequirements.length +
    context.deliveryEvidence.length +
    context.releaseFacts.length;
  return (
    <section aria-label={DOCS_COPY.workshop.sourcesTitle} className="grid gap-2 rounded-xl border bg-muted/20 p-3">
      <h3 className="text-label font-semibold">{DOCS_COPY.workshop.sourcesTitle}</h3>
      {total === 0 ? (
        <p className="text-caption text-muted-foreground">{DOCS_COPY.workshop.sourcesEmpty}</p>
      ) : (
        <>
          <SourceGroup
            label={DOCS_COPY.workshop.sourceGroupKnowledge({
              total: basisCounts.knowledge.total,
              confirmed: basisCounts.knowledge.confirmed,
              pending: basisCounts.knowledge.pending,
            })}
            sources={context.knowledge}
          />
          <SourceGroup
            label={DOCS_COPY.workshop.sourceGroupOpenQuestions(basisCounts.openQuestions)}
            sources={context.openQuestions}
          />
          <SourceGroup label={sourceKindLabel("requirement")} sources={context.requirements} />
          <SourceGroup
            label={DOCS_COPY.workshop.sourceGroupStageDocs(basisCounts.stageDocs)}
            sources={context.stageDocs}
            onOpenDoc={onOpenStageDoc}
          />
          <SourceGroup
            label={DOCS_COPY.workshop.sourceGroupMaterials({
              materials: basisCounts.materials,
              confirmed: basisCounts.materialsConfirmed,
              pending: basisCounts.materialsPending,
              selected: selectedMaterialCount,
            })}
            sources={context.materials}
          />
          <SourceGroup label={sourceKindLabel("archive_doc")} sources={context.archiveDocs} />
          {context.changeDiffs.length > 0 ? (
            <div className="grid gap-1">
              <h4 className="text-caption font-medium text-muted-foreground">
                {DOCS_COPY.workshop.changeDiffsTitle}
              </h4>
              <ul className="grid gap-1">
                {context.changeDiffs.map((diff) => (
                  <li
                    key={diff.docId}
                    data-workshop-change={diff.docId}
                    className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-caption"
                  >
                    <span className="font-mono text-muted-foreground">{diff.docId}</span>
                    <span className="min-w-0 flex-1 break-words text-label">{diff.title}</span>
                    <Badge variant="outline">
                      {DOCS_COPY.workshop.changeDiffItem(
                        diff.docId,
                        diff.fromRevision,
                        diff.toRevision,
                        diff.addedLines.length,
                        diff.removedLines.length,
                      )}
                    </Badge>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {context.prdRequirements.length > 0 ? (
            <div className="grid gap-1">
              <h4 className="text-caption font-medium text-muted-foreground">
                {DOCS_COPY.workshop.prdRequirementsTitle}
              </h4>
              <ul className="grid gap-1">
                {context.prdRequirements.map((requirement) => (
                  <li
                    key={`${requirement.sourceRef}-${requirement.reqId}`}
                    data-workshop-req={requirement.reqId}
                    className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-caption"
                  >
                    <span className="font-mono text-muted-foreground">{requirement.sourceRef}</span>
                    <span className="min-w-0 flex-1 break-words text-label">
                      {DOCS_COPY.workshop.prdRequirementItem(
                        requirement.reqId,
                        requirement.title,
                        requirement.acceptance.length,
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {context.deliveryEvidence.length > 0 || context.releaseFacts.length > 0 ? (
            <div className="grid gap-1">
              <h4 className="text-caption font-medium text-muted-foreground">
                {DOCS_COPY.workshop.deliveryEvidenceTitle}
              </h4>
              {context.deliveryEvidence.length === 0 && context.releaseFacts.length === 0 ? (
                <p className="text-caption text-muted-foreground">
                  {DOCS_COPY.workshop.deliveryEvidenceEmpty}
                </p>
              ) : (
                <ul className="grid gap-1">
                  {context.deliveryEvidence.map((evidence, index) => (
                    <li
                      key={`${evidence.ref}-${evidence.taskId}-${index}`}
                      data-workshop-evidence={`${evidence.requirementId}-${evidence.taskId}`}
                      className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-caption"
                    >
                      <span className="min-w-0 flex-1 break-words text-label">
                        {DOCS_COPY.workshop.deliveryEvidenceItem(
                          evidence.requirementId,
                          evidence.criterion,
                          evidence.evidenceLabel,
                          evidence.ref,
                        )}
                      </span>
                    </li>
                  ))}
                  {context.releaseFacts.map((fact) => (
                    <li
                      key={`release-${fact.requirementId}`}
                      data-workshop-release={fact.requirementId}
                      className="flex min-w-0 items-center justify-between gap-2 rounded-md border bg-background px-2 py-1 text-caption"
                    >
                      <span className="min-w-0 break-words text-label">
                        {DOCS_COPY.workshop.releaseFactItem(
                          fact.requirementId,
                          fact.status,
                          fact.released,
                        )}
                      </span>
                      <Badge variant={fact.released ? "secondary" : "outline"}>
                        {fact.lifecycleLabel}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </>
      )}
      {context.gaps.length > 0 ? (
        <div className="grid gap-1 rounded-lg border border-primary/30 bg-primary/5 p-2">
          <h4 className="text-caption font-medium">{DOCS_COPY.workshop.sourceGapsTitle}</h4>
          <ul className="grid gap-0.5">
            {context.gaps.map((gap) => (
              <li key={gap} data-workshop-gap={gap} className="break-words text-caption text-muted-foreground">
                {gap}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

export function WorkshopZone({
  wsId,
  project,
  catalog,
  requirements,
  projectRequirements,
  contracts,
  onRefreshCatalog,
  onChanged,
  onOpenStageDoc,
  onOpenResearchWorkbench,
  initialSession,
  entryRequest,
  onWorkspaceStateChange,
}: WorkshopZoneProps) {
  const createDoc = useCreateDoc();
  const projectName = catalog.projectName || project.title;
  const assistant = useAssistantAgent({
    wsId,
    requirementKey: project.id,
    kind: "workshop_assistant",
  });
  const requirementOptions =
    projectRequirements && projectRequirements.length > 0 ? projectRequirements : requirements;
  const contractList = contracts ?? EMPTY_CONTRACTS;
  const initialTemplateKey = initialSession?.templateKey ?? "progress_report";
  const [templateKey, setTemplateKey] = useState<WorkshopTemplateKey>(initialTemplateKey);
  const [params, setParams] = useState<WorkshopParams>(() =>
    initialSession?.params ?? defaultWorkshopParams(initialTemplateKey),
  );
  const [step, setStep] = useState<WorkshopStep>(initialSession?.step ?? "params");
  const [outline, setOutline] = useState(() => initialSession?.outline ?? "");
  const [body, setBody] = useState(() => initialSession?.body ?? "");
  const [title, setTitle] = useState(() =>
    initialSession?.title ??
    workshopDocTitle(workshopTemplate(initialTemplateKey), projectName),
  );
  const [busy, setBusy] = useState<"outline" | "body" | null>(null);
  const [assistantNotice, setAssistantNotice] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(
    initialSession?.selectedDocId ?? null,
  );
  const [panel, setPanel] = useState<"workshop" | "architecture" | "variants">("workshop");
  const [snapshots, setSnapshots] = useState<WorkshopDocSnapshot[]>([]);
  const [seedCategory, setSeedCategory] = useState<string | null>(
    initialSession?.seedCategory ?? null,
  );
  const [seedRequirementId, setSeedRequirementId] = useState<string | null>(
    initialSession?.seedRequirementId ?? null,
  );
  const [workshopCitations, setWorkshopCitations] = useState<DocumentCitation[]>(
    () => initialSession?.citations ?? [],
  );
  const [workshopMaterialUsage, setWorkshopMaterialUsage] = useState<MaterialUsage | null>(
    () => initialSession?.materialUsage ?? null,
  );

  const template = workshopTemplate(templateKey);
  const materialSelection = useMemo(
    () => resolveWorkshopMaterialSelection(catalog, params.materialIds),
    [catalog, params.materialIds],
  );
  const assistantMaterialIds = materialSelection.explicit ? materialSelection.selectedIds : undefined;
  const materialSelectionSummary = useMemo(
    () => summarizeWorkshopMaterialSelection(materialSelection),
    [materialSelection],
  );
  const toggleMaterial = (id: string) => {
    const current = materialSelection.selectedIds;
    const exists = current.includes(id);
    if (exists && current.length <= 1) return;
    const next = exists ? current.filter((entry) => entry !== id) : [...current, id];
    setParams((prev) => ({ ...prev, materialIds: next }));
  };
  const restoreDefaultMaterials = () => {
    setParams((prev) => ({ ...prev, materialIds: [] }));
  };
  const assemblyInput = useMemo(
    () => ({
      projectName,
      catalog,
      requirements: requirementOptions,
      templateKey,
      params,
      contracts: contractList,
    }),
    [projectName, catalog, requirementOptions, templateKey, params, contractList],
  );
  const context = useMemo(
    () => assembleWorkshopContext({ ...assemblyInput, docSnapshots: snapshots }),
    [assemblyInput, snapshots],
  );
  const basisCounts = useMemo(() => buildWorkshopBasisCounts(context), [context]);
  const loadContext = async (): Promise<WorkshopContext> => {
    const base = assembleWorkshopContext({ ...assemblyInput, docSnapshots: snapshots });
    const nextSnapshots = await loadWorkshopDocSnapshots(base);
    if (nextSnapshots.length > 0) setSnapshots(nextSnapshots);
    return assembleWorkshopContext({
      ...assemblyInput,
      docSnapshots: nextSnapshots.length > 0 ? nextSnapshots : snapshots,
    });
  };
  const existingDocs = useMemo(() => workshopDocsFromCatalog(catalog), [catalog]);
  const selectedDetail = useQuery({
    ...docDetailOptions(wsId, selectedDocId ?? ""),
    enabled: Boolean(selectedDocId),
  });
  const selectedMeta = useMemo(
    () =>
      selectedDocId && selectedDetail.data
        ? parseWorkshopDocMeta(selectedDetail.data.content)
        : null,
    [selectedDocId, selectedDetail.data],
  );
  const catalogDocTitle = selectedDocId
    ? (catalog.stageDocs.find((doc) => doc.docId === selectedDocId)?.docTitle ?? null)
    : null;
  const selectedDocTitle = selectedDetail.data?.title ?? catalogDocTitle;
  const headerTitle = selectedDocId ? (selectedDocTitle ?? title) : title;

  const workspaceSnapshot = useMemo<WorkshopWorkspaceSnapshot>(() => {
    const docStatus = selectedMeta?.status ?? null;
    return {
      panel,
      templateKey,
      templateLabel: template.label,
      title: headerTitle,
      step,
      selectedDocId,
      docStatus,
      revision: selectedDetail.data?.revision ?? null,
      outline,
      body,
      params,
      context,
      meta: selectedMeta,
      docContent: selectedDetail.data?.content ?? null,
      docLoading: Boolean(selectedDocId) && selectedDetail.isLoading,
      docError: Boolean(selectedDocId) && selectedDetail.isError,
      docTitle: selectedDocTitle,
      steps: buildWorkshopSteps({ step, docStatus }),
      capsules: buildWorkshopCapsules({ params, context, meta: selectedMeta }),
      seedCategory,
      seedRequirementId,
      citations: workshopCitations,
      materialUsage: workshopMaterialUsage,
    };
  }, [
    panel,
    templateKey,
    template.label,
    headerTitle,
    step,
    selectedDocId,
    selectedMeta,
    selectedDetail.data,
    selectedDetail.isLoading,
    selectedDetail.isError,
    selectedDocTitle,
    outline,
    body,
    params,
    context,
    seedCategory,
    seedRequirementId,
    workshopCitations,
    workshopMaterialUsage,
  ]);
  useEffect(() => {
    onWorkspaceStateChange?.(workspaceSnapshot);
  }, [workspaceSnapshot, onWorkspaceStateChange]);

  const lastEntryNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!entryRequest || lastEntryNonceRef.current === entryRequest.nonce) return;
    lastEntryNonceRef.current = entryRequest.nonce;
    setPanel("workshop");
    if (entryRequest.docId) {
      setSelectedDocId(entryRequest.docId);
      setStep("review");
      setAssistantNotice(null);
      setError(null);
      setNotice(null);
      return;
    }
    setSelectedDocId(null);
    setStep("params");
    setOutline("");
    setBody("");
    setSnapshots([]);
    setAssistantNotice(null);
    setWorkshopCitations([]);
    setWorkshopMaterialUsage(null);
    setError(null);
    setNotice(null);
    const nextRequirement =
      entryRequest.requirementId &&
      requirementOptions.some((row) => row.id === entryRequest.requirementId)
        ? entryRequest.requirementId
        : null;
    setSeedCategory(entryRequest.stageCategory ?? null);
    setSeedRequirementId(nextRequirement);
    setParams(
      defaultWorkshopParams(templateKey, {
        relatedRequirements: nextRequirement ? [nextRequirement] : [],
      }),
    );
    setTitle(workshopDocTitle(template, projectName));
  }, [entryRequest, requirementOptions, template, templateKey, projectName]);

  const selectTemplate = (key: WorkshopTemplateKey) => {
    setTemplateKey(key);
    setParams((current) =>
      defaultWorkshopParams(key, {
        relatedRequirements: current.relatedRequirements,
        instruction: current.instruction,
        materialIds: current.materialIds,
      }),
    );
    setTitle(workshopDocTitle(workshopTemplate(key), projectName));
    setStep("params");
    setSelectedDocId(null);
    setOutline("");
    setBody("");
    setSnapshots([]);
    setAssistantNotice(null);
    setWorkshopCitations([]);
    setWorkshopMaterialUsage(null);
    setNotice(null);
    setError(null);
  };

  const changeInstruction = (value: string) => {
    const inferred = inferWorkshopTemplate(value);
    const nextKey = inferred ?? templateKey;
    if (nextKey !== templateKey) {
      setTemplateKey(nextKey);
      setParams((current) =>
        defaultWorkshopParams(nextKey, {
          relatedRequirements: current.relatedRequirements,
          instruction: value,
          materialIds: current.materialIds,
        }),
      );
      setTitle(workshopDocTitle(workshopTemplate(nextKey), projectName));
      setSnapshots([]);
      setAssistantNotice(null);
      setWorkshopCitations([]);
      setWorkshopMaterialUsage(null);
    } else {
      setParams((current) => ({ ...current, instruction: value }));
    }
  };

  const toggleRelated = (id: string) => {
    setParams((current) => ({
      ...current,
      relatedRequirements: current.relatedRequirements.includes(id)
        ? current.relatedRequirements.filter((entry) => entry !== id)
        : [...current.relatedRequirements, id],
    }));
  };

  const generateOutline = async (targetContext: WorkshopContext) => {
    setError(null);
    setAssistantNotice(null);
    setBusy("outline");
    try {
      const reply = await askWorkshopAssistant({
        projectId: project.id,
        message: buildWorkshopAssistantMessage({ mode: "outline", context: targetContext }),
        agentId: assistant.agentId ?? undefined,
        materialIds: assistantMaterialIds,
      });
      if (!reply.available) {
        setAssistantNotice(
          `${DOCS_COPY.workshop.assistantUnavailable(reply.reason)}；${DOCS_COPY.workshop.assistantManualHint}`,
        );
        setWorkshopCitations([]);
        setWorkshopMaterialUsage(null);
        setOutline(buildLocalWorkshopOutline(targetContext));
        return;
      }
      setWorkshopCitations(reply.citations ?? []);
      setWorkshopMaterialUsage(reply.materialUsage ?? null);
      setOutline(reply.reply);
    } catch (sendError) {
      setAssistantNotice(
        `${DOCS_COPY.workshop.assistantFailed}${errorText(sendError)}；${DOCS_COPY.workshop.assistantManualHint}`,
      );
      setWorkshopCitations([]);
      setWorkshopMaterialUsage(null);
      setOutline(buildLocalWorkshopOutline(targetContext));
    } finally {
      setBusy(null);
    }
  };

  const generateBody = async (targetContext: WorkshopContext) => {
    setError(null);
    setAssistantNotice(null);
    setBusy("body");
    try {
      const reply = await askWorkshopAssistant({
        projectId: project.id,
        message: buildWorkshopAssistantMessage({ mode: "body", context: targetContext, outline }),
        agentId: assistant.agentId ?? undefined,
        materialIds: assistantMaterialIds,
      });
      if (!reply.available) {
        setAssistantNotice(
          `${DOCS_COPY.workshop.assistantUnavailable(reply.reason)}；${DOCS_COPY.workshop.assistantManualHint}`,
        );
        setWorkshopCitations([]);
        setWorkshopMaterialUsage(null);
        setBody(buildLocalWorkshopBody(targetContext, outline));
        return;
      }
      setWorkshopCitations(reply.citations ?? []);
      setWorkshopMaterialUsage(reply.materialUsage ?? null);
      setBody(reply.reply);
    } catch (sendError) {
      setAssistantNotice(
        `${DOCS_COPY.workshop.assistantFailed}${errorText(sendError)}；${DOCS_COPY.workshop.assistantManualHint}`,
      );
      setWorkshopCitations([]);
      setWorkshopMaterialUsage(null);
      setBody(buildLocalWorkshopBody(targetContext, outline));
    } finally {
      setBusy(null);
    }
  };

  const submitParams = async (event: FormEvent) => {
    event.preventDefault();
    const problems = validateWorkshopParams(params);
    if (problems.length > 0) {
      setError(problems.join(" "));
      return;
    }
    setError(null);
    setNotice(null);
    setStep("outline");
    const targetContext = await loadContext();
    await generateOutline(targetContext);
  };

  const confirmOutline = async () => {
    setError(null);
    setNotice(null);
    setStep("body");
    const targetContext = await loadContext();
    await generateBody(targetContext);
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    if (!title.trim()) {
      setError(DOCS_COPY.workshop.titleRequired);
      return;
    }
    if (!body.trim()) {
      setError(DOCS_COPY.workshop.bodyRequired);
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
      const content = buildWorkshopDocContent({
        projectName,
        template,
        params,
        context,
        body,
        status: "AI 草稿",
      });
      const created = await createDoc.mutateAsync({
        title: title.trim(),
        content,
        folderId,
        message: `文档工坊创建 ${template.category}`,
      });
      setSelectedDocId(created.id);
      setStep("review");
      setNotice(DOCS_COPY.workshop.createdNotice(title.trim()));
      onRefreshCatalog();
      onChanged();
    } catch (createError) {
      setError(`${DOCS_COPY.workshop.createFailed}${errorText(createError)}`);
    } finally {
      setCreating(false);
    }
  };

  const openExisting = (docId: string) => {
    setSelectedDocId(docId);
    setStep("review");
    setAssistantNotice(null);
    setError(null);
    setNotice(null);
  };

  const regenerateBody = async () => {
    const targetContext = await loadContext();
    await generateBody(targetContext);
  };

  const startNew = () => {
    setSelectedDocId(null);
    setStep("params");
    setOutline("");
    setBody("");
    setSnapshots([]);
    setAssistantNotice(null);
    setWorkshopCitations([]);
    setWorkshopMaterialUsage(null);
    setError(null);
    setNotice(null);
    setParams(defaultWorkshopParams(templateKey, { materialIds: params.materialIds }));
    setTitle(workshopDocTitle(template, projectName));
  };

  const viewSwitch = (
    <div
      role="group"
      aria-label={DOCS_COPY.workshop.title}
      className="flex flex-wrap items-center gap-2"
    >
      <Button
        type="button"
        size="sm"
        variant={panel === "workshop" ? "default" : "outline"}
        aria-pressed={panel === "workshop"}
        data-workshop-panel="workshop"
        onClick={() => setPanel("workshop")}
      >
        {DOCS_COPY.workshop.title}
      </Button>
      <Button
        type="button"
        size="sm"
        variant={panel === "architecture" ? "default" : "outline"}
        aria-pressed={panel === "architecture"}
        data-workshop-panel="architecture"
        onClick={() => setPanel("architecture")}
      >
        {DOCS_COPY.architecture.tabLabel}
      </Button>
      <Button
        type="button"
        size="sm"
        variant={panel === "variants" ? "default" : "outline"}
        aria-pressed={panel === "variants"}
        data-workshop-panel="variants"
        onClick={() => setPanel("variants")}
      >
        {DOCS_COPY.variants.tabLabel}
      </Button>
    </div>
  );

  if (panel === "architecture") {
    return (
      <div data-workshop className="grid min-h-0 gap-4">
        {viewSwitch}
        <ArchitectureBaselinePanel
          wsId={wsId}
          project={project}
          catalog={catalog}
          requirements={requirementOptions}
          onRefreshCatalog={onRefreshCatalog}
          onChanged={onChanged}
          onOpenStageDoc={onOpenStageDoc}
          onOpenResearchWorkbench={onOpenResearchWorkbench}
        />
      </div>
    );
  }

  if (panel === "variants") {
    return (
      <div data-workshop className="grid min-h-0 gap-4">
        {viewSwitch}
        <VariantPanel
          project={project}
          catalog={catalog}
          requirements={requirementOptions}
          contracts={contractList}
          onRefreshCatalog={onRefreshCatalog}
          onChanged={onChanged}
          onOpenStageDoc={onOpenStageDoc}
        />
      </div>
    );
  }

  const capsuleScopeLabel =
    workspaceSnapshot.capsules.redaction === "external_confirmed"
      ? DOCS_COPY.workshop.capsuleScopeExternalConfirmed
      : workspaceSnapshot.capsules.redaction === "external_unconfirmed"
        ? DOCS_COPY.workshop.capsuleScopeExternalPending
        : DOCS_COPY.workshop.capsuleScopeInternal;

  return (
    <div data-workshop className="grid min-h-0 gap-4">
      {viewSwitch}
      <header data-workshop-header className="grid gap-3 rounded-xl border bg-card p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-caption text-muted-foreground">{DOCS_COPY.workEyebrows.workshop}</p>
            <h2
              data-workshop-title
              className="mt-0.5 break-words font-heading text-title-sm font-semibold"
            >
              {headerTitle}
            </h2>
            <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.workshop.hint}</p>
            <div className="mt-2">{assistant.picker}</div>
            {seedCategory ? (
              <p data-workshop-seed-category className="mt-1 text-caption text-muted-foreground">
                {DOCS_COPY.workshop.seedCategory(seedCategory)}
              </p>
            ) : null}
          </div>
          {selectedDocId ? (
            <Button type="button" size="sm" variant="outline" onClick={startNew}>
              {DOCS_COPY.workshop.backToNew}
            </Button>
          ) : null}
        </div>

        <ol
          role="list"
          aria-label={DOCS_COPY.workshop.stepsLabel}
          data-workshop-steps
          className="grid gap-1.5 sm:grid-cols-4"
        >
          {workspaceSnapshot.steps.map((item, index) => (
            <li
              key={item.key}
              role="listitem"
              data-workshop-step={item.key}
              data-step-state={item.state}
              aria-current={item.state === "now" ? "step" : undefined}
              className={cn(
                "flex min-w-0 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-caption",
                item.state === "now"
                  ? "border-primary/40 bg-primary/5 text-foreground"
                  : item.state === "done"
                    ? "bg-muted/20 text-foreground"
                    : "text-muted-foreground",
              )}
            >
              <span className="grid size-5 shrink-0 place-items-center rounded-full border text-caption font-medium tabular-nums">
                {index + 1}
              </span>
              <span className="min-w-0 flex-1 break-words text-label font-medium">
                {DOCS_COPY.workshop.stepLabels[item.key]}
              </span>
              <span className="shrink-0 text-caption text-muted-foreground">
                {DOCS_COPY.workshop.stepStates[item.state]}
              </span>
            </li>
          ))}
        </ol>

        <div
          role="group"
          aria-label={DOCS_COPY.workshop.capsulesLabel}
          data-workshop-capsules
          className="flex flex-wrap items-center gap-1.5"
        >
          <span data-workshop-capsule="audience">
            <Badge variant="outline">
              {DOCS_COPY.workshop.capsuleAudience(
                workspaceSnapshot.capsules.audience || DOCS_COPY.workshop.capsuleEmpty,
              )}
            </Badge>
          </span>
          <span data-workshop-capsule="purpose">
            <Badge variant="outline">
              {DOCS_COPY.workshop.capsulePurpose(
                workspaceSnapshot.capsules.purpose || DOCS_COPY.workshop.capsuleEmpty,
              )}
            </Badge>
          </span>
          <span data-workshop-capsule="scope">
            <Badge variant="outline">{capsuleScopeLabel}</Badge>
          </span>
          <span data-workshop-capsule="related">
            <Badge variant="outline">
              {DOCS_COPY.workshop.capsuleRelated(workspaceSnapshot.capsules.relatedCount)}
            </Badge>
          </span>
          <CountCapsule
            capsuleAttr="workshop"
            capsuleKey="basis-docs"
            scope="workshop_basis"
            label="依据阶段文档"
            value={`${workspaceSnapshot.capsules.stageDocCount} 篇 · 依据归档 ${workspaceSnapshot.capsules.archiveDocCount} 篇`}
            hint={DOCS_COPY.workshop.basisDocsHint(
              workspaceSnapshot.capsules.stageDocCount,
              workspaceSnapshot.capsules.archiveDocCount,
            )}
          />
          <CountCapsule
            capsuleAttr="workshop"
            capsuleKey="materials"
            scope="project"
            label="已选素材"
            value={`${materialSelectionSummary.selected}/${materialSelectionSummary.total}`}
            modeBadge={
              materialSelectionSummary.mode === "default_all"
                ? DOCS_COPY.workshop.materialSelectModeDefault
                : DOCS_COPY.workshop.materialSelectModeManual
            }
            materialMode={materialSelectionSummary.mode}
            hint={
              materialSelectionSummary.mode === "default_all"
                ? DOCS_COPY.workshop.materialCapsuleDefaultHint(
                    materialSelectionSummary.total,
                    materialSelectionSummary.breakdown,
                  )
                : DOCS_COPY.workshop.materialCapsuleManualHint(
                    materialSelectionSummary.selected,
                    materialSelectionSummary.total,
                    materialSelectionSummary.breakdown,
                  )
            }
          />
          <CountCapsule
            capsuleAttr="workshop"
            capsuleKey="basis-knowledge"
            scope="workshop_basis"
            label="依据知识"
            value={`已确认 ${basisCounts.knowledge.confirmed} · 待确认 ${basisCounts.knowledge.pending} · 未决 OQ ${basisCounts.openQuestions}`}
            hint={DOCS_COPY.workshop.basisKnowledgeHint({
              knowledgeTotal: basisCounts.knowledge.total,
              knowledgeConfirmed: basisCounts.knowledge.confirmed,
              knowledgePending: basisCounts.knowledge.pending,
              openQuestions: basisCounts.openQuestions,
              templateLabel: template.label,
            })}
          />
          <CountGlossary scope="workshop" />
        </div>
      </header>

      {notice ? (
        <p role="status" className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}

      {selectedDocId ? (
        <ReviewPanel
          key={selectedDocId}
          wsId={wsId}
          projectId={project.id}
          catalog={catalog}
          requirements={requirementOptions}
          contracts={contractList}
          snapshots={snapshots}
          docId={selectedDocId}
          materialIds={assistantMaterialIds}
          citations={workshopCitations}
          materialUsage={workshopMaterialUsage}
          onUsageChange={(citations, materialUsage) => {
            setWorkshopCitations(citations);
            setWorkshopMaterialUsage(materialUsage);
          }}
          onRefreshCatalog={onRefreshCatalog}
          onChanged={onChanged}
          onOpenStageDoc={onOpenStageDoc}
        />
      ) : (
        <>
          <section aria-label={DOCS_COPY.workshop.templateLabel} className="grid gap-2">
            <h3 className="text-label font-semibold">{DOCS_COPY.workshop.templateLabel}</h3>
            <div role="group" aria-label={DOCS_COPY.workshop.templateLabel} className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {WORKSHOP_TEMPLATES.map((entry) => {
                const active = entry.key === templateKey;
                return (
                  <button
                    key={entry.key}
                    type="button"
                    data-workshop-template={entry.key}
                    aria-pressed={active}
                    onClick={() => selectTemplate(entry.key)}
                    className={cn(
                      "flex min-w-0 flex-col gap-1 rounded-xl border p-3 text-left transition-colors duration-150",
                      "hover:bg-muted/40",
                      focusRing(),
                      "motion-reduce:transition-none",
                      active ? "border-primary/40 bg-primary/5" : "bg-card",
                    )}
                  >
                    <span className="text-label font-medium">{entry.label}</span>
                    <span className="text-caption text-muted-foreground">{entry.description}</span>
                    <span className="mt-1 flex items-center gap-1.5 text-caption text-muted-foreground">
                      <Badge variant="outline">{entry.category}</Badge>
                      <span>{entry.defaultScope}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section aria-label={DOCS_COPY.workshop.existingTitle} className="grid gap-2 rounded-xl border bg-card p-3">
            <div>
              <h3 className="text-label font-semibold">{DOCS_COPY.workshop.existingTitle}</h3>
              <p className="text-caption text-muted-foreground">{DOCS_COPY.workshop.existingHint}</p>
            </div>
            {existingDocs.length === 0 ? (
              <p className="text-caption text-muted-foreground">{DOCS_COPY.workshop.existingEmpty}</p>
            ) : (
              <ul className="grid gap-1.5 sm:grid-cols-2">
                {existingDocs.map((doc) => (
                  <li key={doc.docId ?? doc.docTitle}>
                    <button
                      type="button"
                      data-workshop-doc-item={doc.docId ?? doc.docTitle}
                      disabled={!doc.docId}
                      onClick={() => doc.docId && openExisting(doc.docId)}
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
              aria-label={DOCS_COPY.workshop.paramsTitle}
              onSubmit={submitParams}
              className="grid gap-4 rounded-xl border bg-card p-4"
            >
              <div>
                <h3 className="text-label font-semibold">{DOCS_COPY.workshop.paramsTitle}</h3>
                <p className="mt-0.5 text-caption text-muted-foreground">
                  {DOCS_COPY.workshop.paramsHint}
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field id="workshop-audience" label={DOCS_COPY.workshop.audienceLabel}>
                  <input
                    id="workshop-audience"
                    value={params.audience}
                    onChange={(event) =>
                      setParams((current) => ({ ...current, audience: event.target.value }))
                    }
                    className={inputClass}
                  />
                </Field>
                <Field id="workshop-purpose" label={DOCS_COPY.workshop.purposeLabel}>
                  <input
                    id="workshop-purpose"
                    value={params.purpose}
                    onChange={(event) =>
                      setParams((current) => ({ ...current, purpose: event.target.value }))
                    }
                    className={inputClass}
                  />
                </Field>
                <Field id="workshop-scope" label={DOCS_COPY.workshop.scopeLabel}>
                  <select
                    id="workshop-scope"
                    value={params.scope}
                    onChange={(event) =>
                      setParams((current) => ({
                        ...current,
                        scope: event.target.value as WorkshopScope,
                      }))
                    }
                    className={inputClass}
                  >
                    {WORKSHOP_SCOPES.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field id="workshop-length" label={DOCS_COPY.workshop.lengthLabel}>
                  <select
                    id="workshop-length"
                    value={params.length}
                    onChange={(event) =>
                      setParams((current) => ({
                        ...current,
                        length: event.target.value as WorkshopLength,
                      }))
                    }
                    className={inputClass}
                  >
                    {WORKSHOP_LENGTHS.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <Field id="workshop-instruction" label={DOCS_COPY.workshop.instructionLabel}>
                <Textarea
                  id="workshop-instruction"
                  value={params.instruction}
                  onChange={(event) => changeInstruction(event.target.value)}
                  rows={2}
                  placeholder={DOCS_COPY.workshop.instructionPlaceholder}
                  className="text-caption"
                />
              </Field>
              {templateKey === "change_notice" || templateKey === "solution_report" ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field id="workshop-scope-items" label={DOCS_COPY.workshop.scopeItemsLabel}>
                    <Textarea
                      id="workshop-scope-items"
                      value={(params.scopeItems ?? []).join("\n")}
                      onChange={(event) =>
                        setParams((current) => ({
                          ...current,
                          scopeItems: event.target.value.split(/\r?\n/),
                        }))
                      }
                      rows={2}
                      placeholder={DOCS_COPY.workshop.scopeItemsPlaceholder}
                      className="text-caption"
                    />
                  </Field>
                  <Field id="workshop-exclusion-items" label={DOCS_COPY.workshop.exclusionItemsLabel}>
                    <Textarea
                      id="workshop-exclusion-items"
                      value={(params.exclusionItems ?? []).join("\n")}
                      onChange={(event) =>
                        setParams((current) => ({
                          ...current,
                          exclusionItems: event.target.value.split(/\r?\n/),
                        }))
                      }
                      rows={2}
                      placeholder={DOCS_COPY.workshop.exclusionItemsPlaceholder}
                      className="text-caption"
                    />
                  </Field>
                </div>
              ) : null}
              <fieldset className="grid gap-1.5 rounded-lg border p-3">
                <legend className="px-1 text-label font-medium">{DOCS_COPY.workshop.relatedLabel}</legend>
                {requirementOptions.length === 0 ? (
                  <p className="text-caption text-muted-foreground">{DOCS_COPY.workshop.relatedEmpty}</p>
                ) : (
                  <div className="grid max-h-36 gap-1 overflow-y-auto sm:grid-cols-2">
                    {requirementOptions.map((row) => (
                      <label key={row.id} className="flex min-w-0 items-center gap-2 text-label">
                        <input
                          type="checkbox"
                          checked={params.relatedRequirements.includes(row.id)}
                          onChange={() => toggleRelated(row.id)}
                        />
                        <span className="min-w-0 break-words">
                          <span className="mr-1 font-mono text-caption text-muted-foreground">{row.id}</span>
                          {row.title}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
              <fieldset
                className="grid gap-1.5 rounded-lg border p-3"
                data-workshop-material-selector
              >
                <legend className="px-1 text-label font-medium">
                  {DOCS_COPY.workshop.materialSelectTitle}
                </legend>
                <p className="text-caption text-muted-foreground">
                  {DOCS_COPY.workshop.materialSelectHint()}
                </p>
                <div
                  className="flex flex-wrap items-center gap-2"
                  data-workshop-material-mode-note
                >
                  <p className="text-caption text-muted-foreground">
                    {materialSelectionSummary.mode === "default_all"
                      ? DOCS_COPY.workshop.materialSelectDefaultNote(materialSelectionSummary.total)
                      : DOCS_COPY.workshop.materialSelectManualNote(
                          materialSelectionSummary.selected,
                          materialSelectionSummary.total,
                        )}
                  </p>
                  {materialSelectionSummary.mode === "manual" ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-workshop-material-reset
                      onClick={restoreDefaultMaterials}
                    >
                      {DOCS_COPY.workshop.materialSelectRestore}
                    </Button>
                  ) : null}
                </div>
                {materialSelection.options.length === 0 ? (
                  <p className="text-caption text-muted-foreground">
                    {DOCS_COPY.workshop.materialSelectEmpty}
                  </p>
                ) : (
                  <div className="grid max-h-36 gap-1 overflow-y-auto sm:grid-cols-2">
                    {materialSelection.options.map((option) => (
                      <label
                        key={option.id}
                        title={DOCS_COPY.workshop.materialSelectRowHint}
                        className="flex min-w-0 items-center gap-2 text-label"
                      >
                        <input
                          type="checkbox"
                          data-workshop-material-option={option.id}
                          checked={materialSelection.selectedIds.includes(option.id)}
                          onChange={() => toggleMaterial(option.id)}
                        />
                        <span className="min-w-0 flex-1 break-words">
                          <span className="mr-1 font-mono text-caption text-muted-foreground">
                            {option.id}
                          </span>
                          {option.title}
                        </span>
                        <Badge
                          variant={option.confirmed ? "outline" : "secondary"}
                          data-workshop-material-status={option.id}
                          title={DOCS_COPY.workshop.materialSelectRowHint}
                          className="shrink-0"
                        >
                          {option.confirmed
                            ? DOCS_COPY.workshop.materialSelectConfirmed
                            : DOCS_COPY.workshop.materialSelectPending}
                        </Badge>
                      </label>
                    ))}
                  </div>
                )}
                {materialSelection.options.length > 0 &&
                materialSelection.selectedIds.length <= 1 ? (
                  <p
                    className="text-caption text-muted-foreground"
                    data-workshop-material-min-note
                  >
                    {DOCS_COPY.workshop.materialSelectMinOne}
                  </p>
                ) : null}
                {materialSelection.options.some((option) => !option.confirmed) ? (
                  <p className="text-caption text-muted-foreground">
                    {DOCS_COPY.workshop.materialSelectPendingNote}
                  </p>
                ) : null}
              </fieldset>
              <ContextSources
                context={context}
                selectedMaterialCount={materialSelectionSummary.selected}
                onOpenStageDoc={onOpenStageDoc}
              />
              {templateKey === "retro_summary" ? (
                <p className="text-caption text-muted-foreground">
                  {DOCS_COPY.variants.summaryTemplateHint}
                </p>
              ) : null}
              {error ? <ErrorLine>{error}</ErrorLine> : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="sm" disabled={busy !== null}>
                  {DOCS_COPY.workshop.confirmParams}
                </Button>
              </div>
            </form>
          ) : null}

          {step === "outline" ? (
            <section aria-label={DOCS_COPY.workshop.outlineTitle} className="grid gap-3 rounded-xl border bg-card p-4">
              <div>
                <h3 className="text-label font-semibold">{DOCS_COPY.workshop.outlineTitle}</h3>
                <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.workshop.outlineHint}</p>
              </div>
              {assistantNotice ? (
                <p role="status" data-assistant-notice className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-caption">
                  {assistantNotice}
                </p>
              ) : null}
              <WorkshopMaterialUsageSection
                citations={workshopCitations}
                materialUsage={workshopMaterialUsage}
              />
              <Field id="workshop-outline" label={DOCS_COPY.workshop.outlineLabel}>
                <Textarea
                  id="workshop-outline"
                  aria-label={DOCS_COPY.workshop.outlineLabel}
                  value={outline}
                  onChange={(event) => setOutline(event.target.value)}
                  rows={8}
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
                    <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  ) : null}
                  {busy === "outline" ? DOCS_COPY.workshop.generatingOutline : DOCS_COPY.workshop.generateOutline}
                </Button>
                <Button type="button" size="sm" disabled={busy !== null} onClick={() => void confirmOutline()}>
                  {DOCS_COPY.workshop.confirmOutline}
                </Button>
              </div>
            </section>
          ) : null}

          {step === "body" ? (
            <form
              aria-label={DOCS_COPY.workshop.bodyTitle}
              onSubmit={submitCreate}
              className="grid gap-3 rounded-xl border bg-card p-4"
            >
              <div>
                <h3 className="text-label font-semibold">{DOCS_COPY.workshop.bodyTitle}</h3>
                <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.workshop.bodyHint}</p>
              </div>
              {assistantNotice ? (
                <p role="status" data-assistant-notice className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-caption">
                  {assistantNotice}
                </p>
              ) : null}
              <WorkshopMaterialUsageSection
                citations={workshopCitations}
                materialUsage={workshopMaterialUsage}
              />
              <Field id="workshop-doc-title" label={DOCS_COPY.workshop.docTitleLabel}>
                <input
                  id="workshop-doc-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  className={inputClass}
                />
              </Field>
              <Field id="workshop-body" label={DOCS_COPY.workshop.bodyLabel}>
                <Textarea
                  id="workshop-body"
                  aria-label={DOCS_COPY.workshop.bodyLabel}
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  rows={12}
                  className="min-h-56 font-mono text-caption"
                />
              </Field>
              {error ? <ErrorLine>{error}</ErrorLine> : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null || creating}
                  onClick={() => void regenerateBody()}
                >
                  {busy === "body" ? (
                    <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  ) : null}
                  {busy === "body" ? DOCS_COPY.workshop.generatingBody : DOCS_COPY.workshop.generateBody}
                </Button>
                <Button type="submit" size="sm" disabled={busy !== null || creating}>
                  {creating ? (
                    <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  ) : null}
                  {creating ? DOCS_COPY.workshop.creatingDoc : DOCS_COPY.workshop.createDoc}
                </Button>
              </div>
            </form>
          ) : null}
        </>
      )}
    </div>
  );
}

function ReviewPanel({
  wsId,
  projectId,
  catalog,
  requirements,
  contracts,
  snapshots,
  docId,
  materialIds,
  citations,
  materialUsage,
  onUsageChange,
  onRefreshCatalog,
  onChanged,
  onOpenStageDoc,
}: {
  wsId: string;
  projectId: string;
  catalog: DocsCatalog;
  requirements: readonly WorkbenchRequirement[];
  contracts: readonly ContractRecord[];
  snapshots: readonly WorkshopDocSnapshot[];
  docId: string;
  materialIds?: readonly string[];
  citations?: readonly DocumentCitation[];
  materialUsage?: MaterialUsage | null;
  onUsageChange?: (
    citations: DocumentCitation[],
    materialUsage: MaterialUsage | null,
  ) => void;
  onRefreshCatalog: () => void;
  onChanged: () => void;
  onOpenStageDoc: (docId: string) => void;
}) {
  const detail = useQuery({
    ...docDetailOptions(wsId, docId),
    enabled: Boolean(docId),
  });
  const updateDoc = useUpdateDoc();
  const assistant = useAssistantAgent({
    wsId,
    requirementKey: projectId,
    kind: "workshop_assistant",
  });
  const [statusBusy, setStatusBusy] = useState(false);
  const [redactionBusy, setRedactionBusy] = useState(false);
  const [revisionInput, setRevisionInput] = useState("");
  const [revisionBusy, setRevisionBusy] = useState(false);
  const [pendingRevision, setPendingRevision] = useState<{
    baseRevision: number;
    nextContent: string;
    diff: WorkshopDiffLine[];
  } | null>(null);
  const [assistantNotice, setAssistantNotice] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (detail.isLoading) {
    return (
      <div role="status" className="flex items-center gap-2 rounded-xl border border-dashed p-4 text-caption text-muted-foreground">
        <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {DOCS_COPY.loadingKnowledgeBase}
      </div>
    );
  }
  if (detail.isError) {
    return (
      <ErrorLine>{`${DOCS_COPY.loadKnowledgeBaseFailed}：${errorText(detail.error)}`}</ErrorLine>
    );
  }
  if (!detail.data) {
    return <p className="text-caption text-muted-foreground">{DOCS_COPY.docNoContent}</p>;
  }

  const meta = parseWorkshopDocMeta(detail.data.content);
  const check = checkWorkshopDocument({ meta, content: detail.data.content, catalog });
  const finalizeGate = evaluateFinalizeGate({
    meta,
    content: detail.data.content,
    catalog,
  });

  const changeStatus = async (status: WorkshopDocStatus) => {
    if (statusBusy) return;
    if (status === "已定稿" && !finalizeGate.allowed) {
      setError(finalizeGate.reason);
      return;
    }
    setStatusBusy(true);
    setError(null);
    setNotice(null);
    try {
      const latest = await api.getDoc(docId);
      const nextContent = setWorkshopDocStatus(latest.content, status);
      await updateDoc.mutateAsync({
        id: docId,
        baseRevision: latest.revision,
        content: nextContent,
        message: `文档状态更新为 ${status}`,
      });
      setNotice(DOCS_COPY.workshop.statusUpdated(status));
      await detail.refetch();
      onRefreshCatalog();
      onChanged();
    } catch (statusError) {
      setError(`${DOCS_COPY.workshop.statusUpdateFailed}${errorText(statusError)}`);
    } finally {
      setStatusBusy(false);
    }
  };

  const applyRedaction = async () => {
    if (redactionBusy) return;
    setRedactionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const latest = await api.getDoc(docId);
      const nextContent = applyExternalRedaction(latest.content, catalog);
      await updateDoc.mutateAsync({
        id: docId,
        baseRevision: latest.revision,
        content: nextContent,
        message: "对外版脱敏处理",
      });
      setNotice(DOCS_COPY.variants.desensitizeOk);
      await detail.refetch();
      onRefreshCatalog();
      onChanged();
    } catch (redactionError) {
      setError(`${DOCS_COPY.workshop.statusUpdateFailed}${errorText(redactionError)}`);
    } finally {
      setRedactionBusy(false);
    }
  };

  const confirmRedaction = async () => {
    if (redactionBusy) return;
    setRedactionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const latest = await api.getDoc(docId);
      const nextContent = setExternalRedactionAck(latest.content, true);
      await updateDoc.mutateAsync({
        id: docId,
        baseRevision: latest.revision,
        content: nextContent,
        message: "人工确认对外版脱敏检查结果",
      });
      setNotice(DOCS_COPY.variants.desensitizeConfirmed);
      await detail.refetch();
      onRefreshCatalog();
      onChanged();
    } catch (redactionError) {
      setError(`${DOCS_COPY.workshop.statusUpdateFailed}${errorText(redactionError)}`);
    } finally {
      setRedactionBusy(false);
    }
  };

  const generateRevision = async () => {
    if (revisionBusy) return;
    if (!revisionInput.trim()) {
      setError(DOCS_COPY.workshop.revisionRequired);
      return;
    }
    setRevisionBusy(true);
    setError(null);
    setNotice(null);
    setAssistantNotice(null);
    try {
      const latest = await api.getDoc(docId);
      const latestMeta = parseWorkshopDocMeta(latest.content);
      const matchedTemplate =
        WORKSHOP_TEMPLATES.find(
          (entry) => entry.label === latestMeta.template || entry.shortLabel === latestMeta.template,
        ) ?? workshopTemplate("progress_report");
      const reviseContext = assembleWorkshopContext({
        projectName: latestMeta.project || catalog.projectName,
        catalog,
        requirements,
        templateKey: matchedTemplate.key,
        params: {
          audience: latestMeta.audience || matchedTemplate.defaultAudience,
          purpose: latestMeta.purpose || matchedTemplate.defaultPurpose,
          scope: latestMeta.scope === "对外" ? "对外" : "内部",
          length: matchedTemplate.defaultLength,
          relatedRequirements: latestMeta.relatedRequirements,
          instruction: revisionInput.trim(),
          materialIds: materialIds ? [...materialIds] : [],
        },
        contracts,
        docSnapshots: snapshots,
      });
      const reply = await askWorkshopAssistant({
        projectId,
        message: buildWorkshopAssistantMessage({
          mode: "revise",
          context: reviseContext,
          body: latestMeta.body,
          instruction: revisionInput.trim(),
        }),
        agentId: assistant.agentId ?? undefined,
        materialIds,
      });
      if (!reply.available) {
        setAssistantNotice(DOCS_COPY.workshop.assistantUnavailable(reply.reason));
        onUsageChange?.([], null);
        return;
      }
      onUsageChange?.(reply.citations ?? [], reply.materialUsage ?? null);
      const nextContent = replaceWorkshopDocBody(latest.content, reply.reply);
      setPendingRevision({
        baseRevision: latest.revision,
        nextContent,
        diff: workshopDiffLines(latest.content, nextContent),
      });
    } catch (revisionError) {
      setError(`${DOCS_COPY.workshop.revisionFailed}${errorText(revisionError)}`);
    } finally {
      setRevisionBusy(false);
    }
  };

  const applyRevision = async () => {
    if (!pendingRevision || revisionBusy) return;
    setRevisionBusy(true);
    setError(null);
    setNotice(null);
    try {
      await updateDoc.mutateAsync({
        id: docId,
        baseRevision: pendingRevision.baseRevision,
        content: pendingRevision.nextContent,
        message: "文档工坊对话修订",
      });
      setPendingRevision(null);
      setRevisionInput("");
      setNotice(DOCS_COPY.workshop.revisionApplied);
      await detail.refetch();
      onRefreshCatalog();
      onChanged();
    } catch {
      setPendingRevision(null);
      try {
        const latest = await api.getDoc(docId);
        setNotice(DOCS_COPY.workshop.revisionConflict(latest.revision));
        await detail.refetch();
      } catch (conflictError) {
        setError(`${DOCS_COPY.workshop.revisionApplyFailed}${errorText(conflictError)}`);
      }
    } finally {
      setRevisionBusy(false);
    }
  };

  return (
    <section
      aria-label={DOCS_COPY.workshop.reviewTitle}
      data-workshop-doc={docId}
      data-workshop-status={meta.status}
      className="grid gap-4 rounded-xl border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words font-heading text-title-sm font-semibold">{detail.data.title}</h3>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Badge variant={meta.status === "已定稿" ? "secondary" : "outline"}>{meta.status}</Badge>
            <span className="text-caption text-muted-foreground">
              {DOCS_COPY.docRevision(detail.data.revision)}
            </span>
            <Badge variant="outline">{meta.category}</Badge>
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => onOpenStageDoc(docId)}
        >
          {DOCS_COPY.workshop.openStageDocs}
        </Button>
      </div>

      {notice ? (
        <p role="status" className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}

      <section aria-label={DOCS_COPY.workshop.metaTitle} className="grid gap-2 rounded-lg border bg-muted/20 p-3">
        <h4 className="text-label font-semibold">{DOCS_COPY.workshop.metaTitle}</h4>
        <dl className="grid gap-1 text-caption sm:grid-cols-2">
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">{`${DOCS_COPY.workshop.metaTemplate}：`}</dt>
            <dd className="min-w-0 break-words">{meta.template || DOCS_COPY.workshop.metaEmpty}</dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">{`${DOCS_COPY.workshop.metaAudience}：`}</dt>
            <dd className="min-w-0 break-words">{meta.audience || DOCS_COPY.workshop.metaEmpty}</dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">{`${DOCS_COPY.workshop.metaScope}：`}</dt>
            <dd>{meta.scope}</dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">{`${DOCS_COPY.workshop.metaRelated}：`}</dt>
            <dd className="min-w-0 break-words">
              {meta.relatedRequirements.length > 0
                ? meta.relatedRequirements.join("、")
                : DOCS_COPY.workshop.metaEmpty}
            </dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">{`${DOCS_COPY.workshop.metaKnowledge}：`}</dt>
            <dd className="min-w-0 break-words">
              {meta.sourceKnowledgeIds.length > 0
                ? meta.sourceKnowledgeIds.join("、")
                : DOCS_COPY.workshop.metaEmpty}
            </dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">{`${DOCS_COPY.workshop.metaStageDocs}：`}</dt>
            <dd className="min-w-0 break-words">
              {meta.basisStageDocs.length > 0
                ? meta.basisStageDocs.join("、")
                : DOCS_COPY.workshop.metaEmpty}
            </dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">{`${DOCS_COPY.workshop.metaGeneration}：`}</dt>
            <dd className="min-w-0 break-words">
              {meta.generationMethod || DOCS_COPY.workshop.metaEmpty}
            </dd>
          </div>
        </dl>
      </section>

      <section aria-label={DOCS_COPY.workshop.checkTitle} className="grid gap-2 rounded-lg border bg-muted/20 p-3">
        <h4 className="text-label font-semibold">{DOCS_COPY.workshop.checkTitle}</h4>
        {check.issues.length === 0 ? (
          <p role="status" className="text-caption text-muted-foreground">
            {DOCS_COPY.workshop.checkOk}
          </p>
        ) : (
          <ul className="grid gap-1">
            {check.issues.map((issue) => (
              <li
                key={`${issue.kind}-${issue.message}`}
                data-check-kind={issue.kind}
                data-check-severity={issue.severity}
                className={cn(
                  "break-words text-caption",
                  issue.severity === "warning" ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {DOCS_COPY.workshop.checkIssuePrefix}
                {issue.message}
              </li>
            ))}
          </ul>
        )}
      </section>

      {meta.scope === "对外" ? (
        <section
          aria-label={DOCS_COPY.variants.desensitizeTitle}
          data-desensitize-check
          data-desensitize-ack={meta.redactionAck ? "true" : "false"}
          className="grid gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3"
        >
          <div>
            <h4 className="text-label font-semibold">{DOCS_COPY.variants.desensitizeTitle}</h4>
            <p className="mt-0.5 text-caption text-muted-foreground">
              {DOCS_COPY.variants.desensitizeHint}
            </p>
          </div>
          {finalizeGate.issues.length === 0 ? (
            <p role="status" className="text-caption text-muted-foreground">
              {DOCS_COPY.variants.desensitizeOk}
            </p>
          ) : (
            <ul className="grid gap-1">
              {finalizeGate.issues.map((issue) => (
                <li
                  key={`${issue.kind}-${issue.message}`}
                  data-redaction-kind={issue.kind}
                  className="break-words text-caption text-destructive"
                >
                  {DOCS_COPY.variants.issuePrefix}
                  {issue.kind === "internal_id"
                    ? DOCS_COPY.variants.issueKindInternalId
                    : issue.kind === "internal_risk"
                      ? DOCS_COPY.variants.issueKindInternalRisk
                      : issue.kind === "internal_comment" || issue.kind === "internal_person"
                        ? DOCS_COPY.variants.issueKindInternalComment
                        : DOCS_COPY.variants.issueKindUnconfirmed}
                  {`：${issue.message}`}
                </li>
              ))}
            </ul>
          )}
          {meta.redactionAck ? (
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.variants.desensitizeConfirmed}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={redactionBusy || statusBusy}
              onClick={() => void applyRedaction()}
            >
              {DOCS_COPY.variants.desensitizeApply}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={
                redactionBusy ||
                statusBusy ||
                finalizeGate.issues.length > 0 ||
                meta.redactionAck
              }
              onClick={() => void confirmRedaction()}
            >
              {DOCS_COPY.variants.desensitizeConfirm}
            </Button>
          </div>
          {!finalizeGate.allowed ? (
            <p role="status" className="text-caption text-destructive">
              {finalizeGate.reason || DOCS_COPY.variants.desensitizeNeeded}
            </p>
          ) : null}
        </section>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {meta.status === "AI 草稿" ? (
          <Button type="button" size="sm" disabled={statusBusy} onClick={() => void changeStatus("待审")}>
            {DOCS_COPY.workshop.submitReview}
          </Button>
        ) : null}
        {meta.status === "待审" ? (
          <Button
            type="button"
            size="sm"
            disabled={statusBusy || !finalizeGate.allowed}
            onClick={() => void changeStatus("已定稿")}
          >
            {DOCS_COPY.workshop.finalize}
          </Button>
        ) : null}
        {meta.status === "待审" && !finalizeGate.allowed ? (
          <p role="status" data-finalize-blocked className="text-caption text-destructive">
            {finalizeGate.reason || DOCS_COPY.variants.desensitizeNeeded}
          </p>
        ) : null}
        {meta.status === "已定稿" ? (
          <Button type="button" size="sm" variant="outline" disabled={statusBusy} onClick={() => void changeStatus("待审")}>
            {DOCS_COPY.workshop.reopenReview}
          </Button>
        ) : null}
      </div>

      <section aria-label={DOCS_COPY.workshop.revisionTitle} className="grid gap-2 rounded-lg border bg-muted/20 p-3">
        <div>
          <h4 className="text-label font-semibold">{DOCS_COPY.workshop.revisionTitle}</h4>
          <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.workshop.revisionHint}</p>
        </div>
        {assistantNotice ? (
          <p role="status" data-assistant-notice className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-caption">
            {assistantNotice}
          </p>
        ) : null}
        {assistant.picker}
        <WorkshopMaterialUsageSection citations={citations} materialUsage={materialUsage} />
        <Field id={`workshop-revision-${docId}`} label={DOCS_COPY.workshop.revisionLabel}>
          <Textarea
            id={`workshop-revision-${docId}`}
            aria-label={DOCS_COPY.workshop.revisionLabel}
            value={revisionInput}
            onChange={(event) => setRevisionInput(event.target.value)}
            rows={2}
            placeholder={DOCS_COPY.workshop.revisionPlaceholder}
            className="text-caption"
          />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled={revisionBusy} onClick={() => void generateRevision()}>
            {revisionBusy ? (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : null}
            {revisionBusy ? DOCS_COPY.workshop.generatingRevision : DOCS_COPY.workshop.generateRevision}
          </Button>
        </div>
        {pendingRevision ? (
          <div className="grid gap-2 rounded-lg border bg-background p-2">
            <h5 className="text-caption font-medium">{DOCS_COPY.workshop.revisionPendingTitle}</h5>
            <div
              role="group"
              aria-label={DOCS_COPY.workshop.revisionPendingTitle}
              className="grid max-h-56 gap-0.5 overflow-auto rounded-md border bg-muted/20 p-2 font-mono text-caption"
            >
              {pendingRevision.diff.map((line, index) => (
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
              <Button type="button" size="sm" disabled={revisionBusy} onClick={() => void applyRevision()}>
                {revisionBusy ? DOCS_COPY.workshop.applyingRevision : DOCS_COPY.workshop.applyRevision}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={revisionBusy}
                onClick={() => setPendingRevision(null)}
              >
                {DOCS_COPY.workshop.discardRevision}
              </Button>
            </div>
          </div>
        ) : null}
      </section>

      <section aria-label={DOCS_COPY.docEditorLabel} className="grid gap-2 rounded-lg border bg-muted/20 p-3">
        <StageDocEditor
          key={`${docId}-${detail.data.revision}`}
          wsId={wsId}
          docId={docId}
          onSaved={() => {
            setNotice(DOCS_COPY.workshop.saveNotice);
            void detail.refetch();
            onRefreshCatalog();
            onChanged();
          }}
        />
      </section>
    </section>
  );
}
