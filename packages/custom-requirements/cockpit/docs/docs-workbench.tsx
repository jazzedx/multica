"use client";

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import { useCreateIssue } from "@multica/core/issues";
import { issueWorkflowListOptions, workflowMiddleKeys } from "@multica/core/issue-workflows";
import { labelListOptions } from "@multica/core/labels/queries";
import { propertyListOptions } from "@multica/core/properties/queries";
import { projectDetailOptions } from "@multica/core/projects/queries";
import type { IssuePriority, Project } from "@multica/core/types";
import type { ContractRecord } from "@multica/custom-omac/model";
import { AlertCircle, FileText, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { ANALYSIS_GATE_TITLES } from "../../lifecycle";
import {
  REQUIREMENT_SOURCES,
  requirementPropertyValues,
  resolveRequirementLabels,
  resolveRequirementProperties,
  withSourceTrace,
  type RequirementSource,
} from "../../model";
import type { RequirementPrdSource } from "../requirement-context";
import { workbenchSliceLabel, type WorkbenchRequirement } from "../workbench-model";
import { DOCS_COPY } from "./copy";
import { EvidencePanel, type EvidenceLocateRequest } from "./evidence-panel";
import {
  KNOWLEDGE_ENTRY_STATUSES,
  PRIORITY_OPTIONS,
  STAGE_DOC_CATEGORIES,
  allKnowledgeEntries,
  buildStageDocContent,
  candidateInitialStatus,
  categoryDocForWriteback,
  categoryForEntry,
  docsCatalogSummary,
  filterStageDocs,
  hasKnowledgeEntry,
  isOpenQuestion,
  nextEntryIdForCategory,
  nextGateForStatus,
  openQuestions,
  splitIdList,
  stageCategoryCounts,
  upsertKnowledgeEntry,
  withStageDocSourceKnowledgeRef,
  type DocsCatalog,
  type DocsCatalogSummary,
  type DocsKnowledgeCategory,
  type DocsKnowledgeEntry,
  type DocsStageDoc,
  type StageCategoryCount,
  type StageDocCategory,
} from "./model";
import {
  gateQueue,
  pendingKnowledgeQueue,
  unresolvedQuestionQueue,
  workshopQueue,
  type GateQueueItem,
  type WorkshopQueueItem,
} from "./queue-model";
import { RequirementAnalysis } from "./requirement-analysis";
import { SpecStudio } from "./spec-studio";
import { SplitTreeSection } from "./split-tree";
import {
  buildSplitTrees,
  parentRequirementIdOf,
  type RequirementSplitNode,
} from "./split-tree-model";
import { StudioArtifactsPanel, StudioVersionsPanel } from "./spec-workspace-panels";
import { StageDocEditor, inputClass } from "./stage-doc-editor";
import { useProjectKnowledgeBase } from "./use-knowledge-base";
import { WorkshopZone } from "./workshop";
import {
  parseWorkshopDocMeta,
  workshopDocsFromCatalog,
  type WorkshopDocMeta,
} from "./workshop-model";
import {
  WorkshopCitationsPanel,
  WorkshopPreviewPanel,
  WorkshopVersionsPanel,
} from "./workshop-workspace-panels";
import type {
  WorkshopEntryRequest,
  WorkshopRightTab,
  WorkshopWorkspaceSnapshot,
} from "./workshop-workspace-model";

type DocsWorkType = "studio" | "workshop" | "library";
type StudioMode = "analysis" | "manual";
type LibraryTab = "stageDocs" | "knowledge";
type ContextView = "artifacts" | "evidence" | "versions";

const WORK_TYPE_ORDER: readonly DocsWorkType[] = ["studio", "workshop", "library"];
const EMPTY_STAGE_DOCS: readonly DocsStageDoc[] = [];

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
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

function StatePanel({
  text,
  tone,
  loading,
  action,
}: {
  text: string;
  tone?: "destructive";
  loading?: boolean;
  action?: ReactNode;
}) {
  const destructive = tone === "destructive";
  return (
    <div
      role={destructive ? "alert" : "status"}
      className={cn(
        "grid min-h-32 place-items-center rounded-xl border border-dashed p-6 text-center",
        destructive
          ? "border-destructive/30 bg-destructive/10 text-destructive"
          : "text-muted-foreground",
      )}
    >
      <div className="grid max-w-md justify-items-center gap-2">
        <p className="flex items-center gap-2 text-body">
          {loading ? (
            <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : destructive ? (
            <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          ) : null}
          {text}
        </p>
        {action}
      </div>
    </div>
  );
}

export interface DocsWorkbenchProps {
  wsId: string;
  project: Project;
  /** Standard requirements in the docs slice (待分析 / 分析中). */
  requirements: readonly WorkbenchRequirement[];
  /** Optional full project requirement pool for delivery/training docs. */
  projectRequirements?: readonly WorkbenchRequirement[];
  /** Optional dev-workbench contracts cited by delivery/acceptance docs. */
  contracts?: readonly ContractRecord[];
  selected: WorkbenchRequirement | null;
  prd: RequirementPrdSource | null;
  onSelectRequirement: (requirementId: string) => void;
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
}

function useWorkshopDocMetas(
  docs: readonly DocsStageDoc[],
): Readonly<Record<string, WorkshopDocMeta | null>> {
  const [metas, setMetas] = useState<Record<string, WorkshopDocMeta | null>>({});
  useEffect(() => {
    let cancelled = false;
    const targets = docs
      .map((doc) => doc.docId)
      .filter((docId): docId is string => Boolean(docId))
      .filter((docId) => !(docId in metas));
    if (targets.length === 0) return;
    void Promise.all(
      targets.map(async (docId) => {
        try {
          const detail = await api.getDoc(docId);
          return [docId, parseWorkshopDocMeta(detail.content)] as const;
        } catch {
          return [docId, null] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setMetas((current) => {
        const next = { ...current };
        for (const [docId, meta] of entries) {
          if (!(docId in next)) next[docId] = meta;
        }
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [docs, metas]);
  return metas;
}

function QueueState({
  text,
  loading,
  destructive,
  onRetry,
}: {
  text: string;
  loading?: boolean;
  destructive?: boolean;
  onRetry?: () => void;
}) {
  return (
    <div
      role={destructive ? "alert" : "status"}
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-dashed px-2.5 py-2 text-caption",
        destructive
          ? "border-destructive/30 bg-destructive/10 text-destructive"
          : "text-muted-foreground",
      )}
    >
      {loading ? (
        <LoaderCircle
          className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
      ) : null}
      <span className="min-w-0 flex-1 break-words">{text}</span>
      {onRetry ? (
        <Button type="button" variant="outline" size="xs" onClick={onRetry}>
          {DOCS_COPY.retry}
        </Button>
      ) : null}
    </div>
  );
}

function CatalogContent({
  catalog,
  loading,
  error,
  errorText: message,
  onRetry,
  children,
}: {
  catalog: DocsCatalog | null;
  loading: boolean;
  error: boolean;
  errorText: string;
  onRetry: () => void;
  children: (catalog: DocsCatalog) => ReactNode;
}) {
  if (loading) return <StatePanel loading text={DOCS_COPY.loadingKnowledgeBase} />;
  if (error) {
    return (
      <StatePanel
        tone="destructive"
        text={`${DOCS_COPY.loadKnowledgeBaseFailed}：${message}`}
        action={
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {DOCS_COPY.retry}
          </Button>
        }
      />
    );
  }
  if (!catalog) return <StatePanel text={DOCS_COPY.loadingKnowledgeBase} loading />;
  return <>{children(catalog)}</>;
}

/**
 * FDE docs workbench (MULT-94 / MULT-130): a three-column workbench over the
 * existing project knowledge-base catalog and requirement APIs — 「我的工作」
 * on the left, the active work type (规格工作室 / 文档工坊 / 文档库) in the
 * middle, and read-only context on the right. Analysis artifacts live in
 * `03 阶段文档`, knowledge entries in `02 业务知识` and gate decisions on the
 * requirement timeline through `/api/requirements/gate`; nothing here
 * introduces separate storage or a second review object.
 */
export function DocsWorkbench({
  wsId,
  project,
  requirements,
  projectRequirements,
  contracts,
  selected,
  prd,
  onSelectRequirement,
  onChanged,
  onOpenWorkbench,
}: DocsWorkbenchProps) {
  const knowledgeBase = useProjectKnowledgeBase(wsId, project.id);
  const [work, setWork] = useState<DocsWorkType>("studio");
  const [studioMode, setStudioMode] = useState<StudioMode>("analysis");
  const [libraryTab, setLibraryTab] = useState<LibraryTab>("stageDocs");
  const [libraryReturnWork, setLibraryReturnWork] = useState<"studio" | "workshop" | null>(null);
  const [stageCategory, setStageCategory] = useState<StageDocCategory | "全部">("全部");
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [knowledgeCategoryKey, setKnowledgeCategoryKey] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [createdNotice, setCreatedNotice] = useState<string | null>(null);
  const [contextView, setContextView] = useState<ContextView>("evidence");
  const [locateRequest, setLocateRequest] = useState<EvidenceLocateRequest | null>(null);
  const [agentPrompt, setAgentPrompt] = useState<{ text: string; nonce: number } | null>(null);
  const [workshopSnapshot, setWorkshopSnapshot] = useState<WorkshopWorkspaceSnapshot | null>(null);
  const [workshopContextView, setWorkshopContextView] = useState<WorkshopRightTab>("preview");
  const [workshopEntryRequest, setWorkshopEntryRequest] =
    useState<WorkshopEntryRequest | null>(null);
  const [artifactRequest, setArtifactRequest] = useState<{
    requirementId: string;
    kind: "prd" | "ued";
    nonce: number;
  } | null>(null);
  const allRequirements = projectRequirements ?? requirements;
  const catalog = knowledgeBase.catalog;
  const catalogLoading = knowledgeBase.isLoading || (!catalog && !knowledgeBase.isError);

  const analysisRows = useMemo(
    () => requirements.filter((row) => row.requirementType !== "轻量"),
    [requirements],
  );
  const selectedRow =
    selected
      ? (requirements.find((row) => row.id === selected.id) ??
        allRequirements.find((row) => row.id === selected.id) ??
        null)
      : null;
  const selectedRowId = selectedRow?.id ?? null;
  const splitTrees = useMemo(
    () => buildSplitTrees(allRequirements, catalog),
    [allRequirements, catalog],
  );
  const parentRequirementId = useMemo(
    () => (selectedRow ? parentRequirementIdOf(selectedRow, allRequirements) : null),
    [allRequirements, selectedRow],
  );

  useEffect(() => {
    setContextView("evidence");
    setLocateRequest(null);
    setAgentPrompt(null);
  }, [selectedRowId]);
  const gateTodos = useMemo(() => gateQueue(analysisRows), [analysisRows]);
  const pendingKnowledge = useMemo(() => pendingKnowledgeQueue(catalog), [catalog]);
  const unresolvedOq = useMemo(() => unresolvedQuestionQueue(catalog), [catalog]);
  const summary = useMemo(() => docsCatalogSummary(catalog), [catalog]);
  const categoryCounts = useMemo(
    () => stageCategoryCounts(catalog ? catalog.stageDocs : EMPTY_STAGE_DOCS),
    [catalog],
  );
  const workshopDocs = useMemo(() => workshopDocsFromCatalog(catalog), [catalog]);
  const docMetas = useWorkshopDocMetas(workshopDocs);
  const workshopItems = useMemo(
    () => workshopQueue(workshopDocs, docMetas),
    [workshopDocs, docMetas],
  );
  const catalogErrorText = knowledgeBase.isError ? errorText(knowledgeBase.error) : "";

  const selectWork = (next: DocsWorkType) => {
    if (next === "library") {
      if (work !== "library") setLibraryReturnWork(work);
      setLibraryTab("stageDocs");
    }
    setWork(next);
  };

  const selectRequirementForStudio = (requirementId: string) => {
    onSelectRequirement(requirementId);
    setStudioMode("analysis");
    setWork("studio");
  };

  const openStageWork = (category: StageDocCategory | "全部") => {
    setStageCategory(category);
    setLibraryTab("stageDocs");
    if (work !== "library") setLibraryReturnWork(work);
    setWork("library");
  };

  const openKnowledgeWork = (categoryKey?: string | null) => {
    setKnowledgeCategoryKey(categoryKey ?? null);
    setLibraryTab("knowledge");
    if (work !== "library") setLibraryReturnWork(work);
    setWork("library");
  };

  const openQueueEntry = (kind: "knowledge" | "oq", entry: DocsKnowledgeEntry) => {
    if (!selectedRow) {
      openKnowledgeWork(categoryForEntry(catalog, entry.id)?.key ?? null);
      return;
    }
    setStudioMode("analysis");
    setWork("studio");
    setContextView("evidence");
    setLocateRequest((previous) => ({
      kind,
      id: entry.id,
      nonce: (previous?.nonce ?? 0) + 1,
    }));
  };

  const askAgentFromEvidence = (text: string) => {
    setStudioMode("analysis");
    setWork("studio");
    setContextView("evidence");
    setAgentPrompt((previous) => ({ text, nonce: (previous?.nonce ?? 0) + 1 }));
  };

  const openEvidenceTab = () => {
    setStudioMode("analysis");
    setWork("studio");
    setContextView("evidence");
  };

  const openStageDoc = (docId: string) => {
    setSelectedDocId(docId);
    setLibraryTab("stageDocs");
    if (work !== "library") setLibraryReturnWork(work);
    setWork("library");
  };

  const openSplitDoc = (docId: string, category: "PRD" | "UED") => {
    setStageCategory(category);
    openStageDoc(docId);
  };

  const requestSplitArtifact = (node: RequirementSplitNode, kind: "prd" | "ued") => {
    onSelectRequirement(node.requirement.id);
    setStudioMode("analysis");
    setContextView("evidence");
    setWork("studio");
    setArtifactRequest((previous) => ({
      requirementId: node.requirement.id,
      kind,
      nonce: (previous?.nonce ?? 0) + 1,
    }));
  };

  const openSplitTrace = (requirementId: string) => {
    onSelectRequirement(requirementId);
    setStudioMode("analysis");
    setContextView("evidence");
    setWork("studio");
  };

  const openWorkshopWork = () => {
    setWork("workshop");
  };

  const openWorkshopFromLibrary = (category: StageDocCategory | "全部", requirementId: string | null) => {
    setWork("workshop");
    setWorkshopContextView("preview");
    setWorkshopEntryRequest((previous) => ({
      nonce: (previous?.nonce ?? 0) + 1,
      docId: null,
      stageCategory: category === "全部" ? null : category,
      requirementId,
    }));
  };

  useEffect(() => {
    if (work !== "workshop") {
      setWorkshopEntryRequest((current) => (current ? null : current));
    }
  }, [work]);

  const toggleSupplement = () => {
    setShowCreate((value) => !value);
    setWork("studio");
  };

  const catalogState = {
    catalog,
    loading: catalogLoading,
    error: knowledgeBase.isError,
    errorText: catalogErrorText,
    onRetry: knowledgeBase.refresh,
  };

  return (
    <div
      data-docs-workbench
      className="grid min-h-0 min-w-0 gap-4 min-[1100px]:grid-cols-[260px_minmax(0,1fr)_380px] min-[1100px]:items-start"
    >
      <WorkSidebar
        work={work}
        onSelectWork={selectWork}
        analysisRows={analysisRows}
        gateTodos={gateTodos}
        pendingKnowledge={pendingKnowledge}
        unresolvedOq={unresolvedOq}
        catalog={catalog}
        catalogLoading={catalogLoading}
        catalogError={knowledgeBase.isError}
        catalogErrorText={catalogErrorText}
        onRetryCatalog={knowledgeBase.refresh}
        workshopItems={workshopItems}
        categoryCounts={categoryCounts}
        summary={summary}
        supplementOpen={showCreate}
        onToggleSupplement={toggleSupplement}
        onSelectRequirement={selectRequirementForStudio}
        selectedRequirementId={selectedRowId}
        splitTrees={splitTrees}
        onOpenSplitDoc={openSplitDoc}
        onRequestSplitArtifact={requestSplitArtifact}
        onOpenSplitTrace={openSplitTrace}
        onOpenKnowledge={openKnowledgeWork}
        onOpenQueueEntry={openQueueEntry}
        onOpenStageCategory={openStageWork}
        onOpenLibrary={() => {
          if (work !== "library") setLibraryReturnWork(work);
          setLibraryTab("stageDocs");
          setWork("library");
        }}
        onOpenWorkshop={openWorkshopWork}
      />

      {work === "studio" ? (
        <StudioWorkspace
          wsId={wsId}
          project={project}
          catalogState={catalogState}
          selectedRow={selectedRow}
          parentRequirementId={parentRequirementId}
          hasSelection={Boolean(selected)}
          analysisRows={analysisRows}
          prd={prd}
          studioMode={studioMode}
          onSelectStudioMode={setStudioMode}
          artifactRequest={artifactRequest}
          showCreate={showCreate}
          onCloseCreate={() => setShowCreate(false)}
          createdNotice={createdNotice}
          onCreated={(createdId) => {
            setShowCreate(false);
            setCreatedNotice(DOCS_COPY.candidateCreated(createdId));
            onChanged();
            onSelectRequirement(createdId);
          }}
          onChanged={onChanged}
          onOpenWorkbench={onOpenWorkbench}
          onOpenStageDoc={openStageDoc}
          onOpenKnowledge={openKnowledgeWork}
          onOpenEvidenceTab={openEvidenceTab}
          agentPrompt={agentPrompt}
        />
      ) : work === "workshop" ? (
        <section
          aria-label={DOCS_COPY.workTypes.workshop}
          data-work-workspace="workshop"
          className="flex min-w-0 flex-col gap-3"
        >
          <CatalogContent {...catalogState}>
            {(readyCatalog) => (
              <WorkshopZone
                wsId={wsId}
                project={project}
                catalog={readyCatalog}
                requirements={requirements}
                projectRequirements={projectRequirements}
                contracts={contracts}
                onRefreshCatalog={knowledgeBase.refresh}
                onChanged={onChanged}
                onOpenStageDoc={openStageDoc}
                initialSession={workshopSnapshot}
                entryRequest={workshopEntryRequest}
                onWorkspaceStateChange={setWorkshopSnapshot}
              />
            )}
          </CatalogContent>
        </section>
      ) : (
        <LibraryWorkspace
          wsId={wsId}
          project={project}
          catalogState={catalogState}
          libraryTab={libraryTab}
          onSelectLibraryTab={setLibraryTab}
          returnWork={libraryReturnWork}
          onReturnToWork={() => {
            if (libraryReturnWork) setWork(libraryReturnWork);
          }}
          onOpenWorkshop={() => openWorkshopFromLibrary(stageCategory, selectedRow?.id ?? null)}
          stageCategory={stageCategory}
          onSelectStageCategory={setStageCategory}
          selectedDocId={selectedDocId}
          onSelectDocId={setSelectedDocId}
          knowledgeCategoryKey={knowledgeCategoryKey}
          onSelectKnowledgeCategoryKey={setKnowledgeCategoryKey}
          onRefreshCatalog={knowledgeBase.refresh}
          onChanged={onChanged}
          onOpenRequirement={selectRequirementForStudio}
        />
      )}

      <ContextPanel
        wsId={wsId}
        projectId={project.id}
        work={work}
        selectedRow={selectedRow}
        summary={summary}
        workshopTotal={workshopDocs.length}
        workshopUnfinalized={workshopItems.length}
        pendingKnowledgeCount={pendingKnowledge.length}
        unresolvedQuestionCount={unresolvedOq.length}
        catalog={catalog}
        catalogLoading={catalogLoading}
        catalogError={knowledgeBase.isError}
        catalogReady={Boolean(catalog) && !catalogLoading && !knowledgeBase.isError}
        onRefreshCatalog={knowledgeBase.refresh}
        onChanged={onChanged}
        onOpenStageDoc={openStageDoc}
        onOpenKnowledge={openKnowledgeWork}
        onAskAgent={askAgentFromEvidence}
        locateRequest={locateRequest}
        contextView={contextView}
        onSelectContextView={setContextView}
        workshopSnapshot={workshopSnapshot}
        workshopContextView={workshopContextView}
        onSelectWorkshopContextView={setWorkshopContextView}
      />
    </div>
  );
}

interface CatalogViewState {
  catalog: DocsCatalog | null;
  loading: boolean;
  error: boolean;
  errorText: string;
  onRetry: () => void;
}

interface WorkSidebarProps {
  work: DocsWorkType;
  onSelectWork: (work: DocsWorkType) => void;
  analysisRows: readonly WorkbenchRequirement[];
  gateTodos: readonly GateQueueItem[];
  pendingKnowledge: readonly DocsKnowledgeEntry[];
  unresolvedOq: readonly DocsKnowledgeEntry[];
  catalog: DocsCatalog | null;
  catalogLoading: boolean;
  catalogError: boolean;
  catalogErrorText: string;
  onRetryCatalog: () => void;
  workshopItems: readonly WorkshopQueueItem[];
  categoryCounts: readonly StageCategoryCount[];
  summary: DocsCatalogSummary;
  supplementOpen: boolean;
  onToggleSupplement: () => void;
  onSelectRequirement: (requirementId: string) => void;
  selectedRequirementId: string | null;
  splitTrees: readonly RequirementSplitNode[];
  onOpenSplitDoc: (docId: string, category: "PRD" | "UED") => void;
  onRequestSplitArtifact: (node: RequirementSplitNode, kind: "prd" | "ued") => void;
  onOpenSplitTrace: (requirementId: string) => void;
  onOpenKnowledge: (categoryKey?: string | null) => void;
  onOpenQueueEntry: (kind: "knowledge" | "oq", entry: DocsKnowledgeEntry) => void;
  onOpenStageCategory: (category: StageDocCategory | "全部") => void;
  onOpenLibrary: () => void;
  onOpenWorkshop: () => void;
}

function WorkSidebar({
  work,
  onSelectWork,
  analysisRows,
  gateTodos,
  pendingKnowledge,
  unresolvedOq,
  catalog,
  catalogLoading,
  catalogError,
  catalogErrorText,
  onRetryCatalog,
  workshopItems,
  categoryCounts,
  summary,
  supplementOpen,
  onToggleSupplement,
  onSelectRequirement,
  selectedRequirementId,
  splitTrees,
  onOpenSplitDoc,
  onRequestSplitArtifact,
  onOpenSplitTrace,
  onOpenKnowledge,
  onOpenQueueEntry,
  onOpenStageCategory,
  onOpenLibrary,
  onOpenWorkshop,
}: WorkSidebarProps) {
  const itemClass = cn(
    "flex min-w-0 flex-col gap-0.5 rounded-lg border bg-background px-2.5 py-2 text-left transition-colors duration-150",
    "hover:bg-muted/40",
    focusRing(),
    "motion-reduce:transition-none",
  );
  const groups = (
    <>
      {gateTodos.length > 0 ? (
        <div className="grid gap-1">
          <h4 className="text-caption font-medium text-muted-foreground">
            {DOCS_COPY.pendingGateTitle}
          </h4>
          <ul className="grid gap-1">
            {gateTodos.map((todo) => (
              <li key={todo.id}>
                <button
                  type="button"
                  data-gate-todo={todo.gate}
                  data-gate-todo-requirement={todo.id}
                  onClick={() => onSelectRequirement(todo.id)}
                  className={itemClass}
                >
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Badge variant="outline" className="shrink-0">
                      {todo.gateShortLabel}
                    </Badge>
                    <span className="min-w-0 break-words text-label font-medium">
                      {todo.id} {todo.title}
                    </span>
                  </span>
                  <span className="break-words text-caption text-muted-foreground">
                    {DOCS_COPY.pendingGateMeta(todo.status, todo.gateTitle)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {catalogLoading ? (
        <QueueState loading text={DOCS_COPY.loadingKnowledgeBase} />
      ) : catalogError ? (
        <QueueState
          destructive
          text={`${DOCS_COPY.loadKnowledgeBaseFailed}：${catalogErrorText}`}
          onRetry={onRetryCatalog}
        />
      ) : catalog ? (
        <>
          {pendingKnowledge.length > 0 ? (
            <div className="grid gap-1">
              <h4 className="text-caption font-medium text-muted-foreground">
                {DOCS_COPY.pendingKnowledgeTitle}
              </h4>
              <ul className="grid gap-1">
                {pendingKnowledge.map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      data-pending-knowledge={entry.id}
                      onClick={() => onOpenQueueEntry("knowledge", entry)}
                      className={itemClass}
                    >
                      <span className="break-words text-label font-medium">
                        <span className="mr-1 font-mono text-caption text-muted-foreground">
                          {entry.id}
                        </span>
                        {entry.title}
                      </span>
                      <span className="break-words text-caption text-muted-foreground">
                        {DOCS_COPY.pendingKnowledgeSource(entry.source)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {unresolvedOq.length > 0 ? (
            <div className="grid gap-1">
              <h4 className="text-caption font-medium text-muted-foreground">
                {DOCS_COPY.pendingQuestionsTitle}
              </h4>
              <ul className="grid gap-1">
                {unresolvedOq.map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      data-unresolved-oq={entry.id}
                      onClick={() => onOpenQueueEntry("oq", entry)}
                      className={itemClass}
                    >
                      <span className="break-words text-label font-medium">
                        <span className="mr-1 font-mono text-caption text-muted-foreground">
                          {entry.id}
                        </span>
                        {entry.title}
                      </span>
                      <span className="break-words text-caption text-muted-foreground">
                        {entry.status || "待确认"} · {DOCS_COPY.pendingKnowledgeSource(entry.source)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {gateTodos.length === 0 && pendingKnowledge.length === 0 && unresolvedOq.length === 0 ? (
            <p className="text-caption text-muted-foreground">{DOCS_COPY.pendingEmpty}</p>
          ) : null}
        </>
      ) : null}
    </>
  );

  const progressHasItems =
    analysisRows.length > 0 || (!catalogLoading && !catalogError && workshopItems.length > 0);

  return (
    <aside
      aria-label={DOCS_COPY.myWorkTitle}
      data-work-sidebar
      className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-3"
    >
      <div className="grid gap-2">
        <h2 className="font-heading text-title-sm font-semibold">{DOCS_COPY.myWorkTitle}</h2>
        <div role="group" aria-label={DOCS_COPY.workTypeLabel} className="grid gap-1">
          {WORK_TYPE_ORDER.map((key) => {
            const active = work === key;
            return (
              <button
                key={key}
                type="button"
                data-work-type={key}
                aria-pressed={active}
                onClick={() => onSelectWork(key)}
                className={cn(
                  "rounded-lg border px-2.5 py-2 text-left text-label transition-colors duration-150",
                  "hover:bg-muted/40",
                  focusRing(),
                  "motion-reduce:transition-none",
                  active
                    ? "border-primary/40 bg-primary/5 font-medium text-foreground"
                    : "bg-background text-muted-foreground",
                )}
              >
                {DOCS_COPY.workTypes[key]}
              </button>
            );
          })}
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={supplementOpen}
          onClick={onToggleSupplement}
        >
          {DOCS_COPY.supplementRequirement}
        </Button>
      </div>

      <SplitTreeSection
        trees={splitTrees}
        selectedId={selectedRequirementId}
        onSelect={onSelectRequirement}
        onOpenDoc={onOpenSplitDoc}
        onRequestArtifact={onRequestSplitArtifact}
        onOpenTrace={onOpenSplitTrace}
      />

      <section aria-label={DOCS_COPY.pendingTitle} data-pending-decisions className="grid gap-2">
        <h3 className="text-label font-semibold">{DOCS_COPY.pendingTitle}</h3>
        {groups}
      </section>

      <section aria-label={DOCS_COPY.inProgressTitle} data-in-progress className="grid gap-2">
        <h3 className="text-label font-semibold">{DOCS_COPY.inProgressTitle}</h3>
        {analysisRows.length > 0 ? (
          <div className="grid gap-1">
            <h4 className="text-caption font-medium text-muted-foreground">
              {DOCS_COPY.inProgressRequirementTitle}
            </h4>
            <ul className="grid gap-1">
              {analysisRows.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    data-progress-requirement={row.id}
                    onClick={() => onSelectRequirement(row.id)}
                    className={itemClass}
                  >
                    <span className="break-words text-label font-medium">
                      <span className="mr-1 font-mono text-caption text-muted-foreground">
                        {row.id}
                      </span>
                      {row.title}
                    </span>
                    <span className="text-caption text-muted-foreground">
                      {workbenchSliceLabel("docs", row)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {catalogLoading ? (
          <QueueState loading text={DOCS_COPY.loadingKnowledgeBase} />
        ) : catalogError ? (
          <QueueState
            destructive
            text={`${DOCS_COPY.loadKnowledgeBaseFailed}：${catalogErrorText}`}
            onRetry={onRetryCatalog}
          />
        ) : catalog ? (
          workshopItems.length > 0 ? (
            <div className="grid gap-1">
              <h4 className="text-caption font-medium text-muted-foreground">
                {DOCS_COPY.inProgressWorkshopTitle}
              </h4>
              <ul className="grid gap-1">
                {workshopItems.map((doc) => (
                  <li key={doc.docId}>
                    <button
                      type="button"
                      data-progress-workshop={doc.docId}
                      onClick={onOpenWorkshop}
                      className={itemClass}
                    >
                      <span className="break-words text-label font-medium">{doc.title}</span>
                      <span className="break-words text-caption text-muted-foreground">
                        {DOCS_COPY.workshopProgressMeta(doc.status, doc.revision)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null
        ) : null}

        {!progressHasItems && !catalogLoading && !catalogError ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.inProgressEmpty}</p>
        ) : null}
      </section>

      <section
        aria-label={DOCS_COPY.librarySummaryTitle}
        data-library-summary
        className="grid gap-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-label font-semibold">{DOCS_COPY.librarySummaryTitle}</h3>
          <Button type="button" size="xs" variant="outline" onClick={onOpenLibrary}>
            {DOCS_COPY.openLibrary}
          </Button>
        </div>
        {catalogLoading ? (
          <p role="status" className="flex items-center gap-1.5 text-caption text-muted-foreground">
            <LoaderCircle
              className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            {DOCS_COPY.loadingKnowledgeBase}
          </p>
        ) : catalogError ? (
          <QueueState
            destructive
            text={`${DOCS_COPY.loadKnowledgeBaseFailed}：${catalogErrorText}`}
            onRetry={onRetryCatalog}
          />
        ) : catalog ? (
          <>
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.librarySummaryCounts(summary.stageDocs, summary.knowledgeEntries)}
            </p>
            {summary.stageDocs === 0 ? (
              <p className="text-caption text-muted-foreground">
                {DOCS_COPY.librarySummaryEmpty}
              </p>
            ) : (
              <ul className="grid gap-1">
                {categoryCounts
                  .filter((entry) => entry.count > 0)
                  .map((entry) => (
                    <li key={entry.category}>
                      <button
                        type="button"
                        data-library-category={entry.category}
                        aria-label={DOCS_COPY.libraryCategoryLabel(entry.category, entry.count)}
                        onClick={() => onOpenStageCategory(entry.category)}
                        className={cn(itemClass, "flex-row items-center justify-between gap-2")}
                      >
                        <span className="min-w-0 break-words">{entry.category}</span>
                        <Badge variant="outline" className="shrink-0 tabular-nums">
                          {entry.count}
                        </Badge>
                      </button>
                    </li>
                  ))}
              </ul>
            )}
            {catalog.knowledge.length > 0 ? (
              <ul className="grid gap-1">
                {catalog.knowledge.map((category) => (
                  <li key={category.key}>
                    <button
                      type="button"
                      data-library-knowledge-category={category.key}
                      aria-label={DOCS_COPY.libraryKnowledgeCategoryLabel(
                        category.title,
                        category.entries.length,
                      )}
                      onClick={() => onOpenKnowledge(category.key)}
                      className={cn(itemClass, "flex-row items-center justify-between gap-2")}
                    >
                      <span className="min-w-0 break-words">
                        {category.title}
                        <span className="ml-1.5 font-mono text-caption text-muted-foreground">
                          {category.prefix}
                        </span>
                      </span>
                      <Badge variant="outline" className="shrink-0 tabular-nums">
                        {category.entries.length}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
      </section>
    </aside>
  );
}

interface StudioWorkspaceProps {
  wsId: string;
  project: Project;
  catalogState: CatalogViewState;
  selectedRow: WorkbenchRequirement | null;
  parentRequirementId: string | null;
  hasSelection: boolean;
  analysisRows: readonly WorkbenchRequirement[];
  prd: RequirementPrdSource | null;
  studioMode: StudioMode;
  onSelectStudioMode: (mode: StudioMode) => void;
  artifactRequest: { requirementId: string; kind: "prd" | "ued"; nonce: number } | null;
  showCreate: boolean;
  onCloseCreate: () => void;
  createdNotice: string | null;
  onCreated: (createdId: string) => void;
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
  onOpenStageDoc: (docId: string) => void;
  onOpenKnowledge: (categoryKey?: string | null) => void;
  onOpenEvidenceTab: () => void;
  agentPrompt?: { text: string; nonce: number } | null;
}

function StudioWorkspace({
  wsId,
  project,
  catalogState,
  selectedRow,
  parentRequirementId,
  hasSelection,
  analysisRows,
  prd,
  studioMode,
  onSelectStudioMode,
  artifactRequest,
  showCreate,
  onCloseCreate,
  createdNotice,
  onCreated,
  onChanged,
  onOpenWorkbench,
  onOpenStageDoc,
  onOpenKnowledge,
  onOpenEvidenceTab,
  agentPrompt,
}: StudioWorkspaceProps) {
  const emptyState = (
    <div
      data-studio-empty
      className="grid min-h-40 place-items-center rounded-xl border border-dashed p-6 text-center"
    >
      <div className="grid max-w-md justify-items-center gap-1.5">
        <p className="font-medium text-foreground">
          {hasSelection ? DOCS_COPY.studioOutsideSliceHint : DOCS_COPY.studioEmptyTitle}
        </p>
        {!hasSelection ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.studioEmptyHint}</p>
        ) : null}
        {!hasSelection && analysisRows.length === 0 ? (
          <p className="text-caption text-muted-foreground">
            {DOCS_COPY.studioEmptyPoolHint}
          </p>
        ) : null}
      </div>
    </div>
  );

  return (
    <section
      aria-label={DOCS_COPY.workTypes.studio}
      data-work-workspace="studio"
      className="flex min-w-0 flex-col gap-3"
    >
      <header className="flex flex-wrap items-start justify-between gap-2" data-studio-head>
        <div className="min-w-0">
          <p className="text-caption text-muted-foreground">{DOCS_COPY.workEyebrows.studio}</p>
          <h2 className="mt-0.5 break-words font-heading text-title-sm font-semibold">
            {selectedRow ? selectedRow.title : DOCS_COPY.workTypes.studio}
          </h2>
          {selectedRow ? (
            <p className="mt-0.5 break-words text-caption text-muted-foreground">
              {DOCS_COPY.studioWorkMeta(selectedRow.id, selectedRow.status)}
            </p>
          ) : null}
        </div>
        <div
          role="group"
          aria-label={DOCS_COPY.studioModesLabel}
          className="flex flex-wrap items-center gap-2"
        >
          {(["analysis", "manual"] as const).map((mode) => (
            <Button
              key={mode}
              type="button"
              size="sm"
              variant={studioMode === mode ? "default" : "outline"}
              aria-pressed={studioMode === mode}
              data-studio-mode={mode}
              onClick={() => onSelectStudioMode(mode)}
            >
              {DOCS_COPY.studioModes[mode]}
            </Button>
          ))}
        </div>
      </header>

      {createdNotice ? (
        <p
          role="status"
          className="rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground"
        >
          {createdNotice}
        </p>
      ) : null}

      {!selectedRow && !showCreate ? (
        emptyState
      ) : (
        <CatalogContent {...catalogState}>
          {(readyCatalog) => (
            <>
              {showCreate ? (
                <SupplementRequirementForm
                  wsId={wsId}
                  project={project}
                  catalog={readyCatalog}
                  onCancel={onCloseCreate}
                  onCreated={onCreated}
                />
              ) : null}
              {selectedRow ? (
                studioMode === "manual" ? (
                  <SpecStudio
                    wsId={wsId}
                    project={project}
                    catalog={readyCatalog}
                    selectedRequirementId={selectedRow.id}
                    parentRequirementId={parentRequirementId}
                    onRefreshCatalog={catalogState.onRetry}
                    onChanged={onChanged}
                  />
                ) : (
                  <RequirementAnalysis
                    key={selectedRow.id}
                    wsId={wsId}
                    project={project}
                    requirement={selectedRow}
                    parentRequirementId={parentRequirementId}
                    artifactRequest={artifactRequest}
                    catalog={readyCatalog}
                    prd={prd}
                    onChanged={onChanged}
                    onRefreshCatalog={catalogState.onRetry}
                    onOpenWorkbench={onOpenWorkbench}
                    onOpenStageDoc={onOpenStageDoc}
                    onOpenKnowledge={onOpenKnowledge}
                    onOpenEvidenceTab={onOpenEvidenceTab}
                    agentPrompt={agentPrompt}
                  />
                )
              ) : (
                emptyState
              )}
            </>
          )}
        </CatalogContent>
      )}
    </section>
  );
}

interface LibraryWorkspaceProps {
  wsId: string;
  project: Project;
  catalogState: CatalogViewState;
  libraryTab: LibraryTab;
  onSelectLibraryTab: (tab: LibraryTab) => void;
  returnWork: "studio" | "workshop" | null;
  onReturnToWork: () => void;
  onOpenWorkshop: () => void;
  stageCategory: StageDocCategory | "全部";
  onSelectStageCategory: (category: StageDocCategory | "全部") => void;
  selectedDocId: string | null;
  onSelectDocId: (docId: string | null) => void;
  knowledgeCategoryKey: string | null;
  onSelectKnowledgeCategoryKey: (key: string) => void;
  onRefreshCatalog: () => void;
  onChanged: () => void;
  onOpenRequirement: (requirementId: string) => void;
}

function LibraryWorkspace({
  wsId,
  project,
  catalogState,
  libraryTab,
  onSelectLibraryTab,
  returnWork,
  onReturnToWork,
  onOpenWorkshop,
  stageCategory,
  onSelectStageCategory,
  selectedDocId,
  onSelectDocId,
  knowledgeCategoryKey,
  onSelectKnowledgeCategoryKey,
  onRefreshCatalog,
  onChanged,
  onOpenRequirement,
}: LibraryWorkspaceProps) {
  return (
    <section
      aria-label={DOCS_COPY.workTypes.library}
      data-work-workspace="library"
      className="flex min-w-0 flex-col gap-3"
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-caption text-muted-foreground">{DOCS_COPY.workEyebrows.library}</p>
          <h2 className="mt-0.5 break-words font-heading text-title-sm font-semibold">
            {DOCS_COPY.libraryTitle}
          </h2>
          <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.libraryHint}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {returnWork ? (
            <Button type="button" size="sm" variant="outline" onClick={onReturnToWork}>
              {DOCS_COPY.libraryBack(DOCS_COPY.workTypes[returnWork])}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-library-generate
            onClick={onOpenWorkshop}
          >
            {DOCS_COPY.libraryGenerate}
          </Button>
        </div>
      </header>

      <div role="group" aria-label={DOCS_COPY.libraryTabsLabel} className="flex flex-wrap gap-2">
        {(["stageDocs", "knowledge"] as const).map((tab) => (
          <Button
            key={tab}
            type="button"
            size="sm"
            variant={libraryTab === tab ? "default" : "outline"}
            aria-pressed={libraryTab === tab}
            data-library-tab={tab}
            onClick={() => onSelectLibraryTab(tab)}
          >
            {DOCS_COPY.libraryTabs[tab]}
          </Button>
        ))}
      </div>

      <CatalogContent {...catalogState}>
        {(readyCatalog) =>
          libraryTab === "stageDocs" ? (
            <StageDocsZone
              wsId={wsId}
              project={project}
              catalog={readyCatalog}
              category={stageCategory}
              onSelectCategory={onSelectStageCategory}
              selectedDocId={selectedDocId}
              onSelectDocId={onSelectDocId}
              onRefreshCatalog={onRefreshCatalog}
              onChanged={onChanged}
              onOpenRequirement={onOpenRequirement}
            />
          ) : (
            <KnowledgeZone
              catalog={readyCatalog}
              categoryKey={knowledgeCategoryKey}
              onSelectCategoryKey={onSelectKnowledgeCategoryKey}
              onRefreshCatalog={onRefreshCatalog}
            />
          )
        }
      </CatalogContent>
    </section>
  );
}

interface ContextPanelProps {
  wsId: string;
  projectId: string;
  work: DocsWorkType;
  selectedRow: WorkbenchRequirement | null;
  summary: DocsCatalogSummary;
  workshopTotal: number;
  workshopUnfinalized: number;
  pendingKnowledgeCount: number;
  unresolvedQuestionCount: number;
  catalog: DocsCatalog | null;
  catalogLoading: boolean;
  catalogError: boolean;
  catalogReady: boolean;
  onRefreshCatalog: () => void;
  onChanged: () => void;
  onOpenStageDoc: (docId: string) => void;
  onOpenKnowledge: (categoryKey?: string | null) => void;
  onAskAgent: (prompt: string) => void;
  locateRequest: EvidenceLocateRequest | null;
  contextView: ContextView;
  onSelectContextView: (view: ContextView) => void;
  workshopSnapshot: WorkshopWorkspaceSnapshot | null;
  workshopContextView: WorkshopRightTab;
  onSelectWorkshopContextView: (view: WorkshopRightTab) => void;
}

function ContextPanel({
  wsId,
  projectId,
  work,
  selectedRow,
  summary,
  workshopTotal,
  workshopUnfinalized,
  pendingKnowledgeCount,
  unresolvedQuestionCount,
  catalog,
  catalogLoading,
  catalogError,
  catalogReady,
  onRefreshCatalog,
  onChanged,
  onOpenStageDoc,
  onOpenKnowledge,
  onAskAgent,
  locateRequest,
  contextView,
  onSelectContextView,
  workshopSnapshot,
  workshopContextView,
  onSelectWorkshopContextView,
}: ContextPanelProps) {
  const nextGate = selectedRow ? nextGateForStatus(selectedRow.statusKey) : null;
  const showStudioTabs = work === "studio" && Boolean(selectedRow);
  const studioReady = showStudioTabs && catalogReady && Boolean(catalog);
  return (
    <aside
      aria-label={DOCS_COPY.contextTitle}
      data-context-panel
      className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-3"
    >
      <h2 className="font-heading text-title-sm font-semibold">{DOCS_COPY.contextTitle}</h2>

      {showStudioTabs ? (
        <div
          role="group"
          aria-label={DOCS_COPY.contextViewLabel}
          className="flex flex-wrap items-center gap-1.5"
        >
          {(["artifacts", "evidence", "versions"] as const).map((view) => (
            <Button
              key={view}
              type="button"
              size="xs"
              variant={contextView === view ? "default" : "outline"}
              aria-pressed={contextView === view}
              data-context-view={view}
              onClick={() => onSelectContextView(view)}
            >
              {DOCS_COPY.rightPanelTabs[view]}
            </Button>
          ))}
        </div>
      ) : null}

      <section aria-label={DOCS_COPY.contextWorkTitle} data-context-work={work} className="grid gap-1.5">
        <h3 className="text-label font-semibold">{DOCS_COPY.contextWorkTitle}</h3>
        {work === "studio" ? (
          selectedRow ? (
            <>
              <p className="break-words text-label font-medium">
                {DOCS_COPY.contextRequirementLabel(selectedRow.id, selectedRow.title)}
              </p>
              <p className="break-words text-caption text-muted-foreground">
                {selectedRow.status}
              </p>
              <p className="break-words text-caption text-muted-foreground">
                {DOCS_COPY.contextNextGate(
                  nextGate ? ANALYSIS_GATE_TITLES[nextGate] : null,
                )}
              </p>
            </>
          ) : (
            <p className="text-caption text-muted-foreground">
              {DOCS_COPY.contextNoRequirement}
            </p>
          )
        ) : work === "workshop" ? (
          <p className="break-words text-caption text-muted-foreground">
            {DOCS_COPY.contextWorkshopCount(workshopTotal, workshopUnfinalized)}
          </p>
        ) : (
          <p className="break-words text-caption text-muted-foreground">
            {DOCS_COPY.contextLibraryCount(summary.stageDocs, summary.knowledgeEntries)}
          </p>
        )}
      </section>

      {work === "workshop" ? (
        <>
          <div
            role="group"
            aria-label={DOCS_COPY.workshop.rightTabsLabel}
            data-workshop-right-tabs
            className="flex flex-wrap items-center gap-1.5"
          >
            {(["preview", "citations", "versions"] as const).map((tab) => (
              <Button
                key={tab}
                type="button"
                size="xs"
                variant={workshopContextView === tab ? "default" : "outline"}
                aria-pressed={workshopContextView === tab}
                data-workshop-right-tab={tab}
                onClick={() => onSelectWorkshopContextView(tab)}
              >
                {DOCS_COPY.workshop.rightTabs[tab]}
              </Button>
            ))}
          </div>
          {workshopContextView === "preview" ? (
            <WorkshopPreviewPanel snapshot={workshopSnapshot} />
          ) : workshopContextView === "citations" ? (
            <WorkshopCitationsPanel
              snapshot={workshopSnapshot}
              catalog={catalog}
              onOpenStageDoc={onOpenStageDoc}
              onOpenKnowledge={onOpenKnowledge}
            />
          ) : (
            <WorkshopVersionsPanel
              wsId={wsId}
              snapshot={workshopSnapshot}
              onOpenStageDoc={onOpenStageDoc}
            />
          )}
        </>
      ) : studioReady && catalog && selectedRow ? (
        contextView === "artifacts" ? (
          <StudioArtifactsPanel
            wsId={wsId}
            requirement={selectedRow}
            catalog={catalog}
            onOpenStageDoc={onOpenStageDoc}
          />
        ) : contextView === "versions" ? (
          <StudioVersionsPanel
            wsId={wsId}
            requirement={selectedRow}
            catalog={catalog}
            onOpenStageDoc={onOpenStageDoc}
          />
        ) : (
          <EvidencePanel
            wsId={wsId}
            projectId={projectId}
            requirement={selectedRow}
            catalog={catalog}
            onRefreshCatalog={onRefreshCatalog}
            onChanged={onChanged}
            onOpenStageDoc={onOpenStageDoc}
            onOpenKnowledge={onOpenKnowledge}
            onAskAgent={onAskAgent}
            locate={locateRequest}
          />
        )
      ) : (
        <section aria-label={DOCS_COPY.contextSummaryTitle} data-context-summary className="grid gap-1.5">
          <h3 className="text-label font-semibold">{DOCS_COPY.contextSummaryTitle}</h3>
          {catalogLoading ? (
            <QueueState loading text={DOCS_COPY.contextLoading} />
          ) : catalogError ? (
            <QueueState text={DOCS_COPY.contextError} destructive onRetry={onRefreshCatalog} />
          ) : catalogReady ? (
            <ul className="grid gap-1 text-caption text-muted-foreground">
              <li data-context-summary-item="stageDocs">
                {DOCS_COPY.contextSummaryStageDocs(summary.stageDocs)}
              </li>
              <li data-context-summary-item="knowledge">
                {DOCS_COPY.contextSummaryKnowledge(summary.knowledgeEntries)}
              </li>
              <li data-context-summary-item="pendingKnowledge">
                {DOCS_COPY.contextSummaryPendingKnowledge(pendingKnowledgeCount)}
              </li>
              <li data-context-summary-item="openQuestions">
                {DOCS_COPY.contextSummaryOpenQuestions(unresolvedQuestionCount)}
              </li>
            </ul>
          ) : (
            <p className="text-caption text-muted-foreground">{DOCS_COPY.contextEmpty}</p>
          )}
        </section>
      )}
    </aside>
  );
}

function SupplementRequirementForm({
  wsId,
  project,
  catalog,
  onCancel,
  onCreated,
}: {
  wsId: string;
  project: Project;
  catalog: DocsCatalog;
  onCancel: () => void;
  onCreated: (createdId: string) => void;
}) {
  const createIssue = useCreateIssue();
  const labels = useQuery(labelListOptions(wsId));
  const properties = useQuery(propertyListOptions(wsId));
  const workflows = useQuery(issueWorkflowListOptions(wsId));
  const projectDetail = useQuery(projectDetailOptions(wsId, project.id));
  const [title, setTitle] = useState("");
  const [source, setSource] = useState<RequirementSource>("客户");
  const [priority, setPriority] = useState<IssuePriority>("medium");
  const [targetVersion, setTargetVersion] = useState("");
  const [description, setDescription] = useState("");
  const [traceKnowledge, setTraceKnowledge] = useState<string[]>([]);
  const [traceMaterials, setTraceMaterials] = useState<string[]>([]);
  const [feedback, setFeedback] = useState("");
  const [note, setNote] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const knowledgeOptions = useMemo(() => allKnowledgeEntries(catalog), [catalog]);
  const materialOptions = catalog.materials;

  const toggle = (list: string[], value: string, update: (next: string[]) => void) => {
    update(list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value]);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    if (!title.trim()) {
      setError(DOCS_COPY.candidateTitleRequired);
      return;
    }
    const labelIds = resolveRequirementLabels(labels.data ?? [], source);
    if (!labelIds.requirement) {
      setError(DOCS_COPY.candidateLabelMissing);
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const workflow =
        (workflows.data ?? []).find((entry) => entry.id === projectDetail.data?.workflow_id) ??
        (workflows.data ?? []).find((entry) => entry.is_default) ??
        null;
      const status = candidateInitialStatus(workflow ? workflowMiddleKeys(workflow) : []);
      const body = withSourceTrace(description, {
        source,
        materials: traceMaterials,
        knowledge: traceKnowledge,
        feedback,
        note,
      });
      const propertyIds = resolveRequirementProperties(properties.data ?? [], source);
      const created = await createIssue.mutateAsync({
        title: title.trim(),
        description: body,
        status,
        priority,
        project_id: project.id,
        label_ids: [labelIds.requirement, labelIds.source].filter(
          (id): id is string => typeof id === "string",
        ),
        properties: requirementPropertyValues(propertyIds, targetVersion, {
          requirementType: "标准",
          startPhase: "调研",
        }),
      });
      const createdId = created.identifier || created.id;
      onCreated(createdId);
    } catch (createError) {
      setError(`${DOCS_COPY.candidateCreateFailed}${errorText(createError)}`);
    } finally {
      setCreating(false);
    }
  };

  return (
    <form
      aria-label={DOCS_COPY.supplementRequirement}
      onSubmit={submit}
      className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2"
    >
      <Field id="docs-candidate-title" label={DOCS_COPY.candidateTitleLabel}>
        <input
          id="docs-candidate-title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          className={inputClass}
        />
      </Field>
      <Field id="docs-candidate-source" label={DOCS_COPY.candidateSourceLabel}>
        <select
          id="docs-candidate-source"
          value={source}
          onChange={(event) => setSource(event.target.value as RequirementSource)}
          className={inputClass}
        >
          {REQUIREMENT_SOURCES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </Field>
      <Field id="docs-candidate-priority" label={DOCS_COPY.candidatePriorityLabel}>
        <select
          id="docs-candidate-priority"
          value={priority}
          onChange={(event) => setPriority(event.target.value as IssuePriority)}
          className={inputClass}
        >
          {PRIORITY_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </Field>
      <Field id="docs-candidate-version" label={DOCS_COPY.candidateTargetVersionLabel}>
        <input
          id="docs-candidate-version"
          value={targetVersion}
          onChange={(event) => setTargetVersion(event.target.value)}
          className={inputClass}
        />
      </Field>
      <div className="sm:col-span-2">
        <Field id="docs-candidate-description" label={DOCS_COPY.candidateDescriptionLabel}>
          <Textarea
            id="docs-candidate-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={3}
            className="text-caption"
          />
        </Field>
      </div>

      <fieldset className="grid gap-1.5 rounded-lg border p-3 sm:col-span-2">
        <legend className="px-1 text-label font-medium">{DOCS_COPY.candidateTraceKnowledgeLabel}</legend>
        {knowledgeOptions.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.knowledgeEmpty}</p>
        ) : (
          <div className="grid max-h-36 gap-1 overflow-y-auto sm:grid-cols-2">
            {knowledgeOptions.map((entry) => (
              <label key={entry.id} className="flex min-w-0 items-center gap-2 text-label">
                <input
                  type="checkbox"
                  checked={traceKnowledge.includes(entry.id)}
                  onChange={() => toggle(traceKnowledge, entry.id, setTraceKnowledge)}
                />
                <span className="min-w-0 break-words">
                  <span className="mr-1 font-mono text-caption text-muted-foreground">{entry.id}</span>
                  {entry.title}
                </span>
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <fieldset className="grid gap-1.5 rounded-lg border p-3 sm:col-span-2">
        <legend className="px-1 text-label font-medium">{DOCS_COPY.candidateTraceMaterialLabel}</legend>
        {materialOptions.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.stageDocsEmpty}</p>
        ) : (
          <div className="grid max-h-36 gap-1 overflow-y-auto sm:grid-cols-2">
            {materialOptions.map((material) => (
              <label
                key={material.materialId || material.docId || material.name}
                className="flex min-w-0 items-center gap-2 text-label"
              >
                <input
                  type="checkbox"
                  checked={traceMaterials.includes(material.materialId)}
                  onChange={() => toggle(traceMaterials, material.materialId, setTraceMaterials)}
                />
                <span className="min-w-0 break-words">
                  <span className="mr-1 font-mono text-caption text-muted-foreground">
                    {material.materialId}
                  </span>
                  {material.name}
                </span>
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <Field id="docs-candidate-feedback" label={DOCS_COPY.candidateFeedbackLabel}>
        <input
          id="docs-candidate-feedback"
          value={feedback}
          onChange={(event) => setFeedback(event.target.value)}
          className={inputClass}
        />
      </Field>
      <Field id="docs-candidate-note" label={DOCS_COPY.candidateNoteLabel}>
        <input
          id="docs-candidate-note"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          className={inputClass}
        />
      </Field>

      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        <Button type="submit" size="sm" disabled={creating}>
          {creating ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : null}
          {creating ? DOCS_COPY.candidateSubmitting : DOCS_COPY.candidateSubmit}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={creating} onClick={onCancel}>
          {DOCS_COPY.cancel}
        </Button>
        {error ? <ErrorLine>{error}</ErrorLine> : null}
      </div>
    </form>
  );
}

function StageDocsZone({
  wsId,
  project,
  catalog,
  category,
  onSelectCategory,
  selectedDocId,
  onSelectDocId,
  onRefreshCatalog,
  onChanged,
  onOpenRequirement,
}: {
  wsId: string;
  project: Project;
  catalog: DocsCatalog;
  category: StageDocCategory | "全部";
  onSelectCategory: (category: StageDocCategory | "全部") => void;
  selectedDocId: string | null;
  onSelectDocId: (docId: string | null) => void;
  onRefreshCatalog: () => void;
  onChanged: () => void;
  onOpenRequirement: (requirementId: string) => void;
}) {
  const createDoc = useCreateDoc();
  const updateDoc = useUpdateDoc();
  const counts = useMemo(() => stageCategoryCounts(catalog.stageDocs), [catalog]);
  const filtered = useMemo(
    () => filterStageDocs(catalog.stageDocs, category),
    [catalog.stageDocs, category],
  );
  const selectedDoc: DocsStageDoc | null =
    filtered.find((doc) => doc.docId === selectedDocId) ?? filtered[0] ?? null;
  const allEntries = useMemo(() => allKnowledgeEntries(catalog), [catalog]);

  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState("");
  const [createCategory, setCreateCategory] = useState<StageDocCategory>("PRD");
  const [related, setRelated] = useState("");
  const [versionNote, setVersionNote] = useState("v1");
  const [body, setBody] = useState("");
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [refChoice, setRefChoice] = useState("");
  const [refBusy, setRefBusy] = useState(false);
  const [refNotice, setRefNotice] = useState<string | null>(null);
  const [refError, setRefError] = useState<string | null>(null);

  useEffect(() => {
    setRefChoice("");
    setRefNotice(null);
    setRefError(null);
  }, [selectedDoc?.docId]);

  const folderId = catalog.tree.folders.stages.id;

  const toggleSource = (id: string) => {
    setSourceIds((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!title.trim()) {
      setCreateError(DOCS_COPY.artifactTitleRequired);
      return;
    }
    if (!folderId) {
      setCreateError(DOCS_COPY.noStagesFolder);
      return;
    }
    setSaving(true);
    setCreateError(null);
    try {
      const content = buildStageDocContent({
        title: title.trim(),
        project: catalog.projectName || project.title,
        relatedRequirements: splitIdList(related),
        category: createCategory,
        versionNote,
        sourceKnowledgeIds: sourceIds,
        body,
      });
      const created = await createDoc.mutateAsync({
        title: title.trim(),
        content,
        folderId,
        message: `创建阶段文档 ${createCategory}`,
      });
      setTitle("");
      setRelated("");
      setVersionNote("v1");
      setBody("");
      setSourceIds([]);
      setShowCreate(false);
      onSelectDocId(created.id);
      onRefreshCatalog();
    } catch (createFailure) {
      setCreateError(`${DOCS_COPY.artifactCreateFailed}${errorText(createFailure)}`);
    } finally {
      setSaving(false);
    }
  };

  const appendReference = async () => {
    if (!selectedDoc?.docId || !refChoice || refBusy) return;
    setRefBusy(true);
    setRefNotice(null);
    setRefError(null);
    try {
      const current = await api.getDoc(selectedDoc.docId);
      const content = withStageDocSourceKnowledgeRef(current.content, refChoice);
      await updateDoc.mutateAsync({
        id: current.id,
        baseRevision: current.revision,
        content,
        message: `引用知识条目 ${refChoice}`,
      });
      setRefNotice(DOCS_COPY.stageDocRefDone);
      onRefreshCatalog();
      onChanged();
    } catch (refFailure) {
      setRefError(`${DOCS_COPY.stageDocRefFailed}${errorText(refFailure)}`);
    } finally {
      setRefBusy(false);
    }
  };

  return (
    <div className="grid min-h-0 gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-heading text-title-sm font-semibold">{DOCS_COPY.stageDocsTitle}</h2>
          <p className="mt-1 text-caption text-muted-foreground">{DOCS_COPY.stageDocsHint}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{DOCS_COPY.stageDocsCount(catalog.stageDocs.length)}</Badge>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setShowCreate((value) => !value)}
          >
            {DOCS_COPY.stageDocsNew}
          </Button>
        </div>
      </div>

      {showCreate ? (
        <form
          aria-label={DOCS_COPY.stageDocsNewFormLabel}
          onSubmit={submitCreate}
          className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2"
        >
          <Field id="stage-doc-create-title" label={DOCS_COPY.artifactTitleLabel}>
            <input
              id="stage-doc-create-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className={inputClass}
            />
          </Field>
          <Field id="stage-doc-create-category" label={DOCS_COPY.stageDocCategoryLabel}>
            <select
              id="stage-doc-create-category"
              value={createCategory}
              onChange={(event) => setCreateCategory(event.target.value as StageDocCategory)}
              className={inputClass}
            >
              {STAGE_DOC_CATEGORIES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </Field>
          <Field id="stage-doc-create-related" label={DOCS_COPY.stageDocRelatedLabel}>
            <input
              id="stage-doc-create-related"
              value={related}
              onChange={(event) => setRelated(event.target.value)}
              className={inputClass}
            />
          </Field>
          <Field id="stage-doc-create-version" label={DOCS_COPY.artifactVersionLabel}>
            <input
              id="stage-doc-create-version"
              value={versionNote}
              onChange={(event) => setVersionNote(event.target.value)}
              className={inputClass}
            />
          </Field>
          <div className="sm:col-span-2">
            <Field id="stage-doc-create-body" label={DOCS_COPY.artifactBodyLabel}>
              <Textarea
                id="stage-doc-create-body"
                value={body}
                onChange={(event) => setBody(event.target.value)}
                rows={4}
                className="font-mono text-caption"
              />
            </Field>
          </div>
          {allEntries.length > 0 ? (
            <fieldset className="grid gap-1 sm:col-span-2">
              <legend className="text-label font-medium">{DOCS_COPY.artifactKnowledgeLabel}</legend>
              <div className="flex max-h-28 flex-wrap gap-2 overflow-y-auto">
                {allEntries.map((entry) => (
                  <label key={entry.id} className="flex items-center gap-1 text-caption">
                    <input
                      type="checkbox"
                      checked={sourceIds.includes(entry.id)}
                      onChange={() => toggleSource(entry.id)}
                    />
                    <span className="font-mono">{entry.id}</span>
                    <span className="min-w-0 break-words">{entry.title}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          {createError ? <ErrorLine>{createError}</ErrorLine> : null}
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? DOCS_COPY.artifactCreating : DOCS_COPY.artifactCreateSubmit}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => {
                setShowCreate(false);
                setCreateError(null);
              }}
            >
              {DOCS_COPY.cancel}
            </Button>
          </div>
        </form>
      ) : null}

      <div
        role="group"
        aria-label={DOCS_COPY.stageDocsFilterLabel}
        className="flex flex-wrap items-center gap-1.5"
      >
        {(["全部", ...STAGE_DOC_CATEGORIES] as const).map((value) => {
          const count =
            value === "全部"
              ? catalog.stageDocs.length
              : (counts.find((entry) => entry.category === value)?.count ?? 0);
          const active = category === value;
          return (
            <button
              key={value}
              type="button"
              data-stage-filter={value}
              aria-pressed={active}
              onClick={() => onSelectCategory(value)}
              className={cn(
                "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-caption transition-colors duration-150",
                "hover:bg-muted/40",
                focusRing(),
                "motion-reduce:transition-none",
                active ? "border-primary/40 bg-primary/5 font-medium" : "bg-card",
              )}
            >
              <span>{value}</span>
              <span className="tabular-nums text-muted-foreground">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
        <section aria-label={DOCS_COPY.stageDocsListLabel} className="flex min-w-0 flex-col gap-2">
          {filtered.length === 0 ? (
            <p className="rounded-lg border border-dashed bg-muted/20 px-3 py-4 text-caption text-muted-foreground">
              {DOCS_COPY.stageDocsEmpty}
            </p>
          ) : (
            <ul className="grid gap-1.5">
              {filtered.map((doc) => {
                const rowSelected = selectedDoc?.docId === doc.docId;
                return (
                  <li key={doc.docId ?? doc.docTitle}>
                    <button
                      type="button"
                      data-doc={doc.docId ?? doc.docTitle}
                      aria-pressed={rowSelected}
                      disabled={!doc.docId}
                      onClick={() => onSelectDocId(doc.docId)}
                      className={cn(
                        "flex w-full min-w-0 flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors duration-150",
                        "hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-60",
                        focusRing(),
                        "motion-reduce:transition-none",
                        rowSelected ? "border-primary/40 bg-primary/5" : "bg-card",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="min-w-0 flex-1 break-words text-label font-medium">
                          {doc.docTitle}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                        <Badge variant="outline">{doc.category || "其他"}</Badge>
                        <span>{DOCS_COPY.docRevision(doc.revision ?? 0)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="flex min-w-0 flex-col gap-4">
          {selectedDoc?.docId ? (
            <section
              aria-label={DOCS_COPY.stageDocsTitle}
              className="grid gap-3 rounded-xl border bg-card p-4"
            >
              <div className="min-w-0">
                <h3 className="break-words font-heading text-title-sm font-semibold">
                  {selectedDoc.docTitle}
                </h3>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{selectedDoc.category || "其他"}</Badge>
                  <span className="text-caption text-muted-foreground">
                    {DOCS_COPY.docRevision(selectedDoc.revision ?? 0)}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground">
                  <span>{DOCS_COPY.stageDocRelated(selectedDoc.relatedRequirements)}</span>
                  <span>{DOCS_COPY.stageDocSourceKnowledge(selectedDoc.sourceKnowledgeIds)}</span>
                </div>
                {selectedDoc.parentRequirement || selectedDoc.splitItem ? (
                  <div
                    data-stage-doc-backlinks
                    className="mt-2 flex flex-wrap items-center gap-1.5"
                  >
                    <span className="text-caption text-muted-foreground">
                      {DOCS_COPY.stageDocBacklinksLabel}
                    </span>
                    {selectedDoc.parentRequirement ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-backlink="parent"
                        data-backlink-requirement={selectedDoc.parentRequirement}
                        onClick={() => onOpenRequirement(selectedDoc.parentRequirement ?? "")}
                      >
                        {DOCS_COPY.stageDocParentBacklink(selectedDoc.parentRequirement)}
                      </Button>
                    ) : null}
                    {selectedDoc.splitItem ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-backlink="split"
                        data-backlink-requirement={selectedDoc.splitItem}
                        onClick={() => onOpenRequirement(selectedDoc.splitItem ?? "")}
                      >
                        {DOCS_COPY.stageDocSplitBacklink(selectedDoc.splitItem)}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {selectedDoc.issues.length > 0 ? (
                <div className="flex flex-col gap-1 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2">
                  <p className="text-caption font-medium text-destructive">
                    {DOCS_COPY.stageDocIssuesTitle}
                  </p>
                  <ul className="grid gap-0.5">
                    {selectedDoc.issues.map((issue) => (
                      <li key={issue} className="break-words text-caption text-destructive">
                        {issue}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <StageDocEditor
                key={selectedDoc.docId}
                wsId={wsId}
                docId={selectedDoc.docId}
                onSaved={() => {
                  onRefreshCatalog();
                  onChanged();
                }}
              />

              <section className="grid gap-2 rounded-lg border bg-muted/20 p-3">
                <h4 className="text-label font-semibold">{DOCS_COPY.stageDocRefTitle}</h4>
                {allEntries.length === 0 ? (
                  <p className="text-caption text-muted-foreground">{DOCS_COPY.stageDocRefEmpty}</p>
                ) : (
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-caption text-muted-foreground">
                        {DOCS_COPY.stageDocRefLabel}
                      </span>
                      <select
                        aria-label={DOCS_COPY.stageDocRefLabel}
                        value={refChoice}
                        onChange={(event) => setRefChoice(event.target.value)}
                        className={inputClass}
                      >
                        <option value="">{DOCS_COPY.stageDocRefLabel}</option>
                        {allEntries.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.id} {entry.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!refChoice || refBusy}
                      onClick={() => void appendReference()}
                    >
                      {refBusy ? (
                        <LoaderCircle
                          className="animate-spin motion-reduce:animate-none"
                          aria-hidden="true"
                        />
                      ) : null}
                      {DOCS_COPY.stageDocRefAdd}
                    </Button>
                  </div>
                )}
                {refNotice ? (
                  <p role="status" className="text-caption text-muted-foreground">
                    {refNotice}
                  </p>
                ) : null}
                {refError ? <ErrorLine>{refError}</ErrorLine> : null}
              </section>
            </section>
          ) : (
            <p className="flex min-h-32 items-start gap-2 rounded-xl border border-dashed bg-muted/20 p-4 text-caption text-muted-foreground">
              <FileText className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {DOCS_COPY.stageDocsSelectHint}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function KnowledgeZone({
  catalog,
  categoryKey,
  onSelectCategoryKey,
  onRefreshCatalog,
}: {
  catalog: DocsCatalog;
  categoryKey: string | null;
  onSelectCategoryKey: (key: string) => void;
  onRefreshCatalog: () => void;
}) {
  const updateDoc = useUpdateDoc();
  const categories = catalog.knowledge;
  const active: DocsKnowledgeCategory | null =
    categories.find((category) => category.key === categoryKey) ?? categories[0] ?? null;
  const questions = useMemo(() => openQuestions(catalog), [catalog]);
  const [editing, setEditing] = useState<
    | { mode: "create"; categoryKey: string }
    | { mode: "edit"; categoryKey: string; entry: DocsKnowledgeEntry }
    | null
  >(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [source, setSource] = useState("");
  const [related, setRelated] = useState("");
  const [status, setStatus] = useState<string>("待确认");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const editingCategory = editing ? categories.find((category) => category.key === editing.categoryKey) ?? null : null;
  const entryId = editing
    ? editing.mode === "edit"
      ? editing.entry.id
      : editingCategory
        ? nextEntryIdForCategory(catalog, editingCategory)
        : ""
    : "";

  const startCreate = (category: DocsKnowledgeCategory) => {
    setEditing({ mode: "create", categoryKey: category.key });
    setTitle("");
    setContent("");
    setSource("");
    setRelated("");
    setStatus("待确认");
    setFormError(null);
    setNotice(null);
  };

  const startEdit = (entry: DocsKnowledgeEntry, ownerKey: string) => {
    setEditing({ mode: "edit", categoryKey: ownerKey, entry });
    setTitle(entry.title);
    setContent(entry.content);
    setSource(entry.source);
    setRelated(entry.relatedRequirements.join("、"));
    setStatus(entry.status || "待确认");
    setFormError(null);
    setNotice(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editing || saving) return;
    const category = editingCategory;
    if (!category) {
      setFormError(DOCS_COPY.knowledgeNoDoc);
      return;
    }
    if (!title.trim()) {
      setFormError(DOCS_COPY.knowledgeTitleRequired);
      return;
    }
    if (!content.trim()) {
      setFormError(DOCS_COPY.knowledgeContentRequired);
      return;
    }
    setSaving(true);
    setFormError(null);
    setNotice(null);
    try {
      let target: { id: string; content: string; revision: number } | null = null;
      if (editing.mode === "edit") {
        for (const summary of category.documents) {
          const doc = await api.getDoc(summary.id);
          if (hasKnowledgeEntry(doc.content, entryId)) {
            target = { id: doc.id, content: doc.content, revision: doc.revision };
            break;
          }
        }
      }
      if (!target) {
        const summary = categoryDocForWriteback(category);
        if (!summary) {
          setFormError(DOCS_COPY.knowledgeNoDoc);
          setSaving(false);
          return;
        }
        const doc = await api.getDoc(summary.id);
        target = { id: doc.id, content: doc.content, revision: doc.revision };
      }
      const nextContent = upsertKnowledgeEntry(target.content, {
        id: entryId,
        title: title.trim(),
        content: content.trim(),
        source: source.trim(),
        relatedRequirements: splitIdList(related),
        status,
      });
      await updateDoc.mutateAsync({
        id: target.id,
        baseRevision: target.revision,
        content: nextContent,
        message: `${editing.mode === "edit" ? "编辑" : "新增"}知识条目 ${entryId}`,
      });
      setNotice(DOCS_COPY.knowledgeSaved);
      setEditing(null);
      onRefreshCatalog();
    } catch (saveError) {
      setFormError(`${DOCS_COPY.knowledgeSaveFailed}${errorText(saveError)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-4">
      <div>
        <h2 className="font-heading text-title-sm font-semibold">{DOCS_COPY.knowledgeTitle}</h2>
        <p className="mt-1 text-caption text-muted-foreground">{DOCS_COPY.knowledgeHint}</p>
      </div>

      <section aria-label={DOCS_COPY.knowledgeOpenTitle} className="rounded-xl border bg-card p-4">
        <h3 className="text-label font-semibold">{DOCS_COPY.knowledgeOpenTitle}</h3>
        {questions.length === 0 ? (
          <p className="mt-2 text-caption text-muted-foreground">{DOCS_COPY.knowledgeOpenEmpty}</p>
        ) : (
          <ul className="mt-3 grid gap-1.5">
            {questions.map((entry) => {
              const owner = categoryForEntry(catalog, entry.id);
              return (
                <li
                  key={entry.id}
                  data-open-question={entry.id}
                  className={cn(
                    "flex min-w-0 items-center gap-2 rounded-md border px-2.5 py-1.5",
                    entry.status === "已确认"
                      ? "border-border bg-background"
                      : "border-primary/30 bg-primary/5",
                  )}
                >
                  <span className="min-w-0 flex-1 break-words text-label">
                    <span className="mr-1.5 font-mono text-caption text-muted-foreground">{entry.id}</span>
                    {entry.title}
                  </span>
                  <Badge variant={entry.status === "已确认" ? "secondary" : "outline"}>
                    {entry.status || "待确认"}
                  </Badge>
                  {owner ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => onSelectCategoryKey(owner.key)}
                    >
                      {owner.title}
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {notice ? (
        <p role="status" className="rounded-md border bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}

      {categories.length === 0 ? (
        <p className="rounded-lg border border-dashed bg-muted/20 px-3 py-4 text-caption text-muted-foreground">
          {DOCS_COPY.knowledgeEmpty}
        </p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
          <div
            role="group"
            aria-label={DOCS_COPY.knowledgeTitle}
            className="flex min-w-0 flex-col gap-1.5"
          >
            {categories.map((category) => {
              const activeCategory = active?.key === category.key;
              return (
                <button
                  key={category.key}
                  type="button"
                  data-knowledge-category={category.key}
                  aria-pressed={activeCategory}
                  onClick={() => {
                    onSelectCategoryKey(category.key);
                    setEditing(null);
                  }}
                  className={cn(
                    "flex min-w-0 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-label transition-colors duration-150",
                    "hover:bg-muted/40",
                    focusRing(),
                    "motion-reduce:transition-none",
                    activeCategory ? "border-primary/40 bg-primary/5 font-medium" : "bg-card",
                  )}
                >
                  <span className="min-w-0 break-words">
                    {category.title}
                    <span className="ml-1.5 font-mono text-caption text-muted-foreground">
                      {category.prefix}
                    </span>
                  </span>
                  <Badge variant="outline" className="shrink-0 tabular-nums">
                    {category.entries.length}
                  </Badge>
                </button>
              );
            })}
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            {active ? (
              <section aria-label={active.title} className="grid gap-3 rounded-xl border bg-card p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-heading text-title-sm font-semibold">
                      {active.title}
                      <span className="ml-2 font-mono text-caption text-muted-foreground">
                        {active.prefix}
                      </span>
                    </h3>
                    <p className="mt-0.5 text-caption text-muted-foreground">
                      {DOCS_COPY.knowledgeCount(active.entries.length)}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => startCreate(active)}
                  >
                    {DOCS_COPY.knowledgeAdd}
                  </Button>
                </div>

                {editing ? (
                  <form
                    aria-label={DOCS_COPY.knowledgeFormLabel}
                    onSubmit={submit}
                    className="grid gap-3 rounded-lg border bg-background p-3 sm:grid-cols-2"
                  >
                    <p className="text-label font-semibold sm:col-span-2">
                      {editing.mode === "edit" ? DOCS_COPY.knowledgeEdit : DOCS_COPY.knowledgeAdd}
                    </p>
                    <Field id="knowledge-entry-id" label={DOCS_COPY.knowledgeIdLabel}>
                      <input
                        id="knowledge-entry-id"
                        readOnly
                        value={entryId}
                        className={inputClass}
                      />
                    </Field>
                    {editing.mode === "create" ? (
                      <Field id="knowledge-entry-category" label={DOCS_COPY.knowledgeCategoryLabel}>
                        <select
                          id="knowledge-entry-category"
                          value={editing.categoryKey}
                          onChange={(event) =>
                            setEditing({ mode: "create", categoryKey: event.target.value })
                          }
                          className={inputClass}
                        >
                          {categories.map((category) => (
                            <option key={category.key} value={category.key}>
                              {category.title}
                            </option>
                          ))}
                        </select>
                      </Field>
                    ) : null}
                    <Field id="knowledge-entry-title" label={DOCS_COPY.knowledgeTitleLabel}>
                      <input
                        id="knowledge-entry-title"
                        value={title}
                        onChange={(event) => setTitle(event.target.value)}
                        className={inputClass}
                      />
                    </Field>
                    <div className="sm:col-span-2">
                      <Field id="knowledge-entry-content" label={DOCS_COPY.knowledgeContentLabel}>
                        <Textarea
                          id="knowledge-entry-content"
                          value={content}
                          onChange={(event) => setContent(event.target.value)}
                          rows={3}
                          className="text-caption"
                        />
                      </Field>
                    </div>
                    <div className="sm:col-span-2">
                      <Field
                        id="knowledge-entry-source"
                        label={DOCS_COPY.knowledgeSourceLabel}
                        hint={DOCS_COPY.knowledgeSourceLabelHint}
                      >
                        <input
                          id="knowledge-entry-source"
                          value={source}
                          onChange={(event) => setSource(event.target.value)}
                          className={inputClass}
                        />
                      </Field>
                    </div>
                    <Field id="knowledge-entry-requirements" label={DOCS_COPY.knowledgeRequirementsLabel}>
                      <input
                        id="knowledge-entry-requirements"
                        value={related}
                        onChange={(event) => setRelated(event.target.value)}
                        className={inputClass}
                      />
                    </Field>
                    <Field
                      id="knowledge-entry-status"
                      label={DOCS_COPY.knowledgeStatusLabel}
                      hint={DOCS_COPY.knowledgeStatusHint}
                    >
                      <select
                        id="knowledge-entry-status"
                        value={status}
                        onChange={(event) => setStatus(event.target.value)}
                        className={inputClass}
                      >
                        {KNOWLEDGE_ENTRY_STATUSES.map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </select>
                    </Field>
                    {formError ? (
                      <div className="sm:col-span-2">
                        <ErrorLine>{formError}</ErrorLine>
                      </div>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                      <Button type="submit" size="sm" disabled={saving}>
                        {saving ? DOCS_COPY.knowledgeSaving : DOCS_COPY.knowledgeSave}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={saving}
                        onClick={() => {
                          setEditing(null);
                          setFormError(null);
                        }}
                      >
                        {DOCS_COPY.cancel}
                      </Button>
                    </div>
                  </form>
                ) : null}

                {active.entries.length === 0 ? (
                  <p className="rounded-lg border border-dashed bg-muted/20 px-3 py-4 text-caption text-muted-foreground">
                    {DOCS_COPY.knowledgeEmpty}
                  </p>
                ) : (
                  <ul className="grid gap-2">
                    {active.entries.map((entry) => {
                      const openQuestion = isOpenQuestion(entry);
                      return (
                        <li
                          key={entry.id}
                          data-entry={entry.id}
                          data-open-question={openQuestion ? "true" : undefined}
                          className={cn(
                            "flex min-w-0 flex-col gap-1.5 rounded-xl border p-3",
                            openQuestion ? "border-primary/40 bg-primary/5" : "bg-background",
                          )}
                        >
                          <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                            <p className="min-w-0 flex-1 break-words text-label font-medium">
                              <span className="mr-1.5 font-mono text-caption text-muted-foreground">
                                {entry.id}
                              </span>
                              {entry.title}
                            </p>
                            <Badge variant={entry.status === "已确认" ? "secondary" : "outline"}>
                              {entry.status || "待确认"}
                            </Badge>
                          </div>
                          {entry.content ? (
                            <p className="whitespace-pre-wrap break-words text-label text-muted-foreground">
                              {entry.content}
                            </p>
                          ) : null}
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground">
                            {entry.source ? (
                              <span className="break-words">{`${DOCS_COPY.knowledgeSourceLabel}：${entry.source}`}</span>
                            ) : null}
                            <span className="break-words">
                              {`${DOCS_COPY.knowledgeRequirementsLabel}：${
                                entry.relatedRequirements.length > 0
                                  ? entry.relatedRequirements.join("、")
                                  : "无"
                              }`}
                            </span>
                          </div>
                          {entry.issues.length > 0 ? (
                            <ul className="grid gap-0.5">
                              {entry.issues.map((issue) => (
                                <li key={issue} className="break-words text-caption text-destructive">
                                  {issue}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              aria-label={`${DOCS_COPY.knowledgeEdit} ${entry.id}`}
                              onClick={() => startEdit(entry, active.key)}
                            >
                              {DOCS_COPY.knowledgeEdit}
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
