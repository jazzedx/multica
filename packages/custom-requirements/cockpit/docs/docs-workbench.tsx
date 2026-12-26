"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import {
  childIssueProgressOptions,
  childrenByParentsOptions,
  issueTimelineOptions,
} from "@multica/core/issues";
import type { Project } from "@multica/core/types";
import type { ContractRecord } from "@multica/custom-omac/model";
import { AlertCircle, FileText, LoaderCircle, Plus, Search, Send, Sparkles } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { ANALYSIS_GATE_SEQUENCE, ANALYSIS_GATE_TITLES, type AnalysisGateId } from "../../lifecycle";
import { CategoryIndexView } from "./artifact-index";
import { GlobalSearchDialog } from "./global-search";
import { DocsChatShell } from "./docs-chat-shell";
import type { DocsScenarioId } from "./scenario-model";
import { DocsArtifactPanel } from "./docs-artifact-panel";
import { DocsSplitArtifactPanel } from "./docs-split-artifact-panel";
import type { RequirementPrdSource } from "../requirement-context";
import {
  workbenchSliceLabel,
  type DocsViewKey,
  type ResearchWorkbenchTarget,
  type WorkbenchRequirement,
} from "../workbench-model";
import { DOCS_COPY } from "./copy";
import {
  ActionToast,
  CockpitHomeGuidance,
  CockpitHomeTeaching,
  ContextualComposer,
  GuideOverlay,
  TourReplayButton,
  useTourAutoStart,
} from "./guidance";
import {
  contextualExamples,
  derivePrimaryAction,
  starterCards,
} from "./guidance-model";
import { askDocsAssistant, askWorkshopAssistant } from "./api";
import { EvidencePanel, type EvidenceLocateRequest } from "./evidence-panel";
import {
  STAGE_DOC_CATEGORIES,
  allKnowledgeEntries,
  buildStageDocContent,
  categoryForEntry,
  docsCatalogSummary,
  filterStageDocs,
  isOpenQuestion,
  nextGateForStatus,
  openQuestions,
  splitIdList,
  stageCategoryCounts,
  stageDocMatchesRequirement,
  withStageDocSourceKnowledgeRef,
  type DocsCatalog,
  type DocsCatalogSummary,
  type DocsKnowledgeCategory,
  type DocsStageDoc,
  type StageDocCategory,
} from "./model";
import {
  gateQueue,
  pendingKnowledgeQueue,
  unresolvedQuestionQueue,
  workshopQueue,
} from "./queue-model";
import { RequirementAnalysis } from "./requirement-analysis";
import { SpecStudio } from "./spec-studio";
import { EpicPickerDialog, EpicSelector } from "./epic-selector";
import { EpicOutputPanel } from "./epic-workspace";
import { SplitTreeSection, type SplitChildrenLoadState } from "./split-tree";
import {
  buildSplitTrees,
  findSplitNode,
  parentRequirementIdOf,
  scopeSplitTrees,
  type RequirementSplitNode,
} from "./split-tree-model";
import { StudioArtifactsPanel, StudioVersionsPanel } from "./spec-workspace-panels";
import { StageDocEditor, inputClass } from "./stage-doc-editor";
import {
  DOCS_CATEGORY_ENTRIES,
  DOCS_CATEGORY_LABELS,
  classifyDocsIntent,
  continueSummary,
  detectDocsBoundaryIntent,
  docsBoundaryRoute,
  routeForIntent,
  type ContinueArtifactRow,
  type DocsCategoryId,
  type DocsIntent,
  type DocsIntentRoute,
  type DocsRouteIntent,
  type LastSession,
} from "./shell-model";
import { InlineArtifactPreview, InlineArtifactStream } from "./inline-artifact";
import {
  DEFAULT_AUTO_ADVANCE_PREFERENCE,
  autoAdvanceStorageKey,
  deriveAutoAdvanceState,
  readAutoAdvancePreference,
  writeAutoAdvancePreference,
  type AutoAdvancePreference,
} from "./auto-advance-model";
import { summarizeTurnForTimeline } from "./reading-model";
import type { InlineArtifactRef } from "./inline-artifact-model";
import {
  buildArtifactIndex,
  buildDocsIndexCounts,
  buildDocsSearchIndex,
  buildMixedListThreads,
  type ArtifactIndexEntry,
  type DocsSearchResult,
  type MixedListThread,
  type StageDocDetailSnapshot,
} from "./search-model";
import { PendingDecisionBoard } from "./pending-cards";
import {
  buildPendingDecisions,
  deriveGateWaitingSince,
  pendingDecisionCounts,
  type PendingDecisionJump,
} from "./pending-model";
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
type DocsShellView = "home" | "studio" | "workshop" | "library" | "pending" | "index";
type StudioMode = "analysis" | "manual";
type LibraryTab = "stageDocs" | "knowledge";
type ContextView = "artifacts" | "evidence" | "versions";

interface DocsShellTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  references?: readonly string[];
  route?: DocsIntentRoute;
  /** Deterministic handoff notice for intents owned by another workbench. */
  boundary?: string;
  unavailable?: string;
  retryText?: string;
  intent?: DocsRouteIntent;
  artifactQuery?: {
    requirementId: string | null;
    intent: DocsIntent;
    message: string;
  };
}

let shellTurnSeq = 0;
function nextShellTurnId(): string {
  shellTurnSeq += 1;
  return `turn-${shellTurnSeq}`;
}

const STAGE_CATEGORY_TO_ID: Partial<Record<string, DocsCategoryId>> = {
  PRD: "prd",
  UED: "ued",
  契约与决策: "contract",
};

function categoryIdForStage(category: StageDocCategory | "全部"): DocsCategoryId {
  if (category === "全部") return "stage-docs";
  return STAGE_CATEGORY_TO_ID[category] ?? "stage-docs";
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

function errorStatus(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const record = error as { status?: unknown; response?: { status?: unknown } };
  if (typeof record.status === "number") return record.status;
  if (typeof record.response?.status === "number") return record.response.status;
  return null;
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
  /** Optional URL-provided scenario (research delivery jumps with `scenario=prd`). */
  initialScenario?: DocsScenarioId | null;
  /** URL deep-link initial view: `review` enters focus review for the selected requirement. */
  initialView?: DocsViewKey | null;
  /** Optional confirmed requirement identifiers carried from the research delivery. */
  deliverableRequirementIds?: readonly string[];
  /** Optional pending-confirmation subset carried alongside `deliverableRequirementIds`. */
  deliverablePendingRequirementIds?: readonly string[];
  /** Optional dev-workbench contracts cited by delivery/acceptance docs. */
  contracts?: readonly ContractRecord[];
  selected: WorkbenchRequirement | null;
  prd: RequirementPrdSource | null;
  onSelectRequirement: (requirementId: string) => void;
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
  /** Opens the research workbench (the only knowledge/OQ governance and candidate creation entry). */
  onOpenResearchWorkbench: (target: ResearchWorkbenchTarget) => void;
  /** Optional deep-link callback when a stage doc is opened. */
  onOpenStageDoc?: (docId: string) => void;
  /** Optional deep-link callback when a knowledge category is opened. */
  onOpenKnowledge?: (categoryKey: string | null) => void;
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
  initialScenario,
  initialView,
  deliverableRequirementIds,
  deliverablePendingRequirementIds,
  contracts,
  selected,
  prd,
  onSelectRequirement,
  onChanged,
  onOpenWorkbench,
  onOpenResearchWorkbench,
  onOpenStageDoc,
  onOpenKnowledge,
}: DocsWorkbenchProps) {
  const knowledgeBase = useProjectKnowledgeBase(wsId, project.id);
  const [view, setView] = useState<DocsShellView>("home");
  const [focusReview, setFocusReview] = useState<{
    returnView: DocsShellView;
    entryKey: string | null;
    nonce: number;
  } | null>(null);
  const [reviewRequirementId, setReviewRequirementId] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState<DocsCategoryId | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [epicPickerOpen, setEpicPickerOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [studioMode, setStudioMode] = useState<StudioMode>("analysis");
  const [libraryTab, setLibraryTab] = useState<LibraryTab>("stageDocs");
  const [libraryReturnWork, setLibraryReturnWork] = useState<"studio" | "workshop" | null>(null);
  const [stageCategory, setStageCategory] = useState<StageDocCategory | "全部">("全部");
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [knowledgeCategoryKey, setKnowledgeCategoryKey] = useState<string | null>(null);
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
  const [turns, setTurns] = useState<DocsShellTurn[]>([]);
  const [onlyArtifacts, setOnlyArtifacts] = useState(false);
  const [composerText, setComposerText] = useState("");
  const [composerError, setComposerError] = useState<string | null>(null);
  const [actionToast, setActionToast] = useState<{
    tone: "success" | "error";
    message: string;
    next?: string;
    onNext?: () => void;
  } | null>(null);
  const [tourOpen, openTour, closeTour] = useTourAutoStart(
    typeof window === "undefined" ? null : window.localStorage,
    { autoStart: initialView !== "review" },
  );
  const [sending, setSending] = useState(false);
  const [references, setReferences] = useState<string[]>([]);
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [handledPendingKeys, setHandledPendingKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [pendingPrecheckFailures, setPendingPrecheckFailures] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const [knowledgeDocUpdatedAt, setKnowledgeDocUpdatedAt] = useState<
    Record<string, string | null>
  >({});
  const [locatedJump, setLocatedJump] = useState<PendingDecisionJump | null>(null);
  const [lastSession, setLastSession] = useState<LastSession | null>(() =>
    selected ? { kind: "studio", requirementId: selected.id } : null,
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [locatedArtifact, setLocatedArtifact] = useState<{
    ref: InlineArtifactRef;
    locateId: string | null;
    nonce: number;
  } | null>(null);
  const [docDetails, setDocDetails] = useState<
    Record<string, StageDocDetailSnapshot | null>
  >({});
  const [docErrors, setDocErrors] = useState<string[]>([]);
  const [docDetailsLoading, setDocDetailsLoading] = useState(false);
  const [docDetailsReload, setDocDetailsReload] = useState(0);
  const autoAdvanceKey = autoAdvanceStorageKey(wsId, project.id);
  const [autoAdvancePreference, setAutoAdvancePreference] = useState<AutoAdvancePreference>(
    () =>
      typeof window !== "undefined"
        ? readAutoAdvancePreference(window.localStorage, autoAdvanceKey)
        : { ...DEFAULT_AUTO_ADVANCE_PREFERENCE },
  );
  const [autoAdvanceLocalApprovals, setAutoAdvanceLocalApprovals] = useState<
    readonly AnalysisGateId[]
  >([]);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const inProgressRef = useRef<HTMLElement | null>(null);
  const requestAbortRef = useRef<AbortController | null>(null);
  const prevSelectedRef = useRef<string | null>(selected?.id ?? null);

  useEffect(() => {
    setAutoAdvancePreference(
      typeof window !== "undefined"
        ? readAutoAdvancePreference(window.localStorage, autoAdvanceKey)
        : { ...DEFAULT_AUTO_ADVANCE_PREFERENCE },
    );
  }, [autoAdvanceKey]);

  const updateAutoAdvancePreference = (next: AutoAdvancePreference) => {
    setAutoAdvancePreference(next);
    if (typeof window !== "undefined") {
      writeAutoAdvancePreference(window.localStorage, autoAdvanceKey, next);
    }
  };

  const catalog = knowledgeBase.catalog;
  const catalogLoading = knowledgeBase.isLoading || (!catalog && !knowledgeBase.isError);
  const stageDocIds = useMemo(
    () =>
      (catalog?.stageDocs ?? [])
        .map((doc) => doc.docId)
        .filter((docId): docId is string => Boolean(docId)),
    [catalog],
  );

  useEffect(() => {
    let cancelled = false;
    if (stageDocIds.length === 0) {
      setDocDetailsLoading(false);
      setDocErrors([]);
      return;
    }
    setDocDetailsLoading(true);
    void Promise.all(
      stageDocIds.map(async (docId) => {
        try {
          const detail = (await api.getDoc(docId)) as {
            content?: unknown;
            updatedAt?: unknown;
            updated_at?: unknown;
          };
          return [
            docId,
            {
              content: typeof detail?.content === "string" ? detail.content : "",
              updatedAt:
                typeof detail?.updatedAt === "string"
                  ? detail.updatedAt
                  : typeof detail?.updated_at === "string"
                    ? detail.updated_at
                    : null,
            },
          ] as const;
        } catch {
          return [docId, null] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setDocDetails((current) => {
        const next = { ...current };
        for (const [docId, detail] of entries) {
          if (detail) next[docId] = detail;
          else delete next[docId];
        }
        return next;
      });
      setDocErrors(entries.filter(([, detail]) => !detail).map(([docId]) => docId));
      setDocDetailsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [stageDocIds, docDetailsReload]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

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
  const focusSelectedRow = reviewRequirementId
    ? (allRequirements.find((row) => row.id === reviewRequirementId) ?? selectedRow ?? null)
    : selectedRow;
  const autoAdvanceRequirement = useMemo(() => {
    if (selectedRow) return selectedRow;
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      const wanted = turns[index]?.artifactQuery?.requirementId;
      if (!wanted) continue;
      const found = allRequirements.find(
        (row) => row.id.toUpperCase() === wanted.toUpperCase(),
      );
      if (found) return found;
    }
    return null;
  }, [selectedRow, turns, allRequirements]);
  const autoAdvanceIssueId = autoAdvanceRequirement?.issueId ?? null;
  const autoAdvanceBaseApprovedGates = useMemo<readonly string[]>(() => {
    if (!autoAdvanceRequirement) return [];
    const nextGate = nextGateForStatus(autoAdvanceRequirement.statusKey);
    if (!nextGate) return [...ANALYSIS_GATE_SEQUENCE];
    const index = ANALYSIS_GATE_SEQUENCE.indexOf(nextGate);
    return index > 0 ? [...ANALYSIS_GATE_SEQUENCE.slice(0, index)] : [];
  }, [autoAdvanceRequirement]);
  const autoAdvanceApprovedGates = useMemo(
    () =>
      Array.from(
        new Set<string>([...autoAdvanceBaseApprovedGates, ...autoAdvanceLocalApprovals]),
      ),
    [autoAdvanceBaseApprovedGates, autoAdvanceLocalApprovals],
  );
  const autoAdvanceState = useMemo(
    () =>
      deriveAutoAdvanceState({
        preference: autoAdvancePreference,
        hasRequirement: Boolean(autoAdvanceRequirement),
        timelineStatus: "ready",
        approvedGates: autoAdvanceApprovedGates,
      }),
    [autoAdvancePreference, autoAdvanceRequirement, autoAdvanceApprovedGates],
  );
  useEffect(() => {
    setAutoAdvanceLocalApprovals([]);
  }, [selectedRowId, autoAdvanceIssueId]);

  const queryClient = useQueryClient();
  const baseSplitTrees = useMemo(
    () => buildSplitTrees(allRequirements, catalog),
    [allRequirements, catalog],
  );
  const splitRootParentIds = useMemo(
    () =>
      Array.from(
        new Set(
          baseSplitTrees
            .map((root) => (root.requirement.issueId || root.requirement.id || "").trim())
            .filter(Boolean),
        ),
      ).sort(),
    [baseSplitTrees],
  );
  const childrenByParentsQuery = useQuery(
    childrenByParentsOptions(wsId, splitRootParentIds, queryClient),
  );
  const childProgressQuery = useQuery(childIssueProgressOptions(wsId));
  const splitChildrenLoadState = useMemo<Readonly<Record<string, SplitChildrenLoadState>>>(() => {
    const state: Record<string, SplitChildrenLoadState> = {};
    if (splitRootParentIds.length === 0) return state;
    const pending = childrenByParentsQuery.isPending || childrenByParentsQuery.isFetching;
    const failed = childrenByParentsQuery.isError;
    const progress = childProgressQuery.data;
    for (const root of baseSplitTrees) {
      const issueRef = (root.requirement.issueId || root.requirement.id || "").trim();
      const total = progress?.get(issueRef)?.total ?? 0;
      if (total > 0 && pending) state[root.requirement.id] = "loading";
      else if (total > 0 && failed) state[root.requirement.id] = "error";
    }
    return state;
  }, [
    baseSplitTrees,
    splitRootParentIds.length,
    childrenByParentsQuery.isPending,
    childrenByParentsQuery.isFetching,
    childrenByParentsQuery.isError,
    childProgressQuery.data,
  ]);
  const splitTrees = useMemo(
    () => buildSplitTrees(allRequirements, catalog, childrenByParentsQuery.data),
    [allRequirements, catalog, childrenByParentsQuery.data],
  );
  const recentEpicRows = useMemo(
    () => analysisRows.filter((row) => parentRequirementIdOf(row, allRequirements) === null),
    [analysisRows, allRequirements],
  );
  const parentRequirementId = useMemo(
    () => (selectedRow ? parentRequirementIdOf(selectedRow, allRequirements) : null),
    [allRequirements, selectedRow],
  );
  const focusSelectedRowId = focusSelectedRow?.id ?? null;
  const studioEpicNode = useMemo(() => {
    if (!focusSelectedRowId) return null;
    return splitTrees.find((tree) => tree.requirement.id === focusSelectedRowId) ?? null;
  }, [splitTrees, focusSelectedRowId]);

  useEffect(() => {
    setContextView("evidence");
    setLocateRequest(null);
    setAgentPrompt(null);
  }, [selectedRowId]);

  useEffect(() => {
    const nextId = selected?.id ?? null;
    if (nextId && nextId !== prevSelectedRef.current) {
      setActiveCategory(null);
      setLastSession({ kind: "studio", requirementId: nextId });
      setSidebarOpen(false);
    }
    prevSelectedRef.current = nextId;
  }, [selected?.id]);

  const gateTodos = useMemo(() => gateQueue(analysisRows), [analysisRows]);
  const pendingKnowledge = useMemo(() => pendingKnowledgeQueue(catalog), [catalog]);
  const unresolvedOq = useMemo(() => unresolvedQuestionQueue(catalog), [catalog]);
  const summary = useMemo(() => docsCatalogSummary(catalog), [catalog]);

  const knowledgeDocIds = useMemo(
    () =>
      Array.from(
        new Set(
          (catalog?.knowledge ?? []).flatMap((category) =>
            category.documents.map((doc) => doc.id),
          ),
        ),
      ),
    [catalog],
  );
  useEffect(() => {
    if (view !== "pending") return;
    if (knowledgeDocIds.length === 0) {
      setKnowledgeDocUpdatedAt((current) =>
        Object.keys(current).length === 0 ? current : {},
      );
      return;
    }
    let cancelled = false;
    void Promise.all(
      knowledgeDocIds.map(async (docId) => {
        try {
          const detail = (await api.getDoc(docId)) as {
            updatedAt?: unknown;
            updated_at?: unknown;
          };
          const updatedAt =
            typeof detail?.updatedAt === "string"
              ? detail.updatedAt
              : typeof detail?.updated_at === "string"
                ? detail.updated_at
                : null;
          return [docId, updatedAt] as const;
        } catch {
          return [docId, null] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setKnowledgeDocUpdatedAt((current) => {
        let changed = Object.keys(current).length !== entries.length;
        for (const [docId, updatedAt] of entries) {
          if (current[docId] !== updatedAt) changed = true;
        }
        if (!changed) return current;
        return Object.fromEntries(entries);
      });
    });
    return () => {
      cancelled = true;
    };
  }, [knowledgeDocIds, view]);

  const knowledgeWaitingSince = useMemo(() => {
    const map: Record<string, string | null> = {};
    if (!catalog) return map;
    for (const category of catalog.knowledge) {
      let latest: string | null = null;
      for (const doc of category.documents) {
        const value = knowledgeDocUpdatedAt[doc.id];
        if (
          typeof value === "string" &&
          Number.isFinite(Date.parse(value)) &&
          (!latest || Date.parse(value) > Date.parse(latest))
        ) {
          latest = value;
        }
      }
      for (const entry of category.entries) map[entry.id] = latest;
    }
    return map;
  }, [catalog, knowledgeDocUpdatedAt]);

  const gateTimelineTargets = useMemo(
    () =>
      gateTodos.map((todo) => {
        const requirement = allRequirements.find(
          (row) => row.id.toUpperCase() === todo.id.toUpperCase(),
        );
        return { todo, issueId: requirement?.issueId ?? null };
      }),
    [gateTodos, allRequirements],
  );
  const gateTimelineIssueIds = useMemo(() => {
    const ids = new Set<string>();
    for (const target of gateTimelineTargets) {
      if (target.issueId) ids.add(target.issueId);
    }
    return Array.from(ids);
  }, [gateTimelineTargets]);
  const gateTimelineQueries = useQueries({
    queries:
      view === "pending"
        ? gateTimelineIssueIds.map((issueId) => ({
            ...issueTimelineOptions(issueId),
            enabled: true,
          }))
        : [],
  });
  const gateTimelineData = gateTimelineQueries.map((query) => query.data);
  const gateWaitingSince = useMemo(() => {
    const map: Record<string, string | null> = {};
    const commentsByIssue = new Map<string, readonly { content?: string | null; created_at?: string | null }[]>();
    gateTimelineIssueIds.forEach((issueId, index) => {
      commentsByIssue.set(
        issueId,
        (gateTimelineData[index] ?? []) as {
          content?: string | null;
          created_at?: string | null;
        }[],
      );
    });
    gateTimelineTargets.forEach(({ todo, issueId }) => {
      const comments = issueId ? (commentsByIssue.get(issueId) ?? []) : [];
      map[todo.id] = deriveGateWaitingSince(todo.gate, comments);
    });
    return map;
  }, [gateTimelineIssueIds, gateTimelineTargets, gateTimelineData]);

  const pendingDecisions = useMemo(
    () =>
      buildPendingDecisions({
        catalog,
        requirements: allRequirements,
        gateTodos,
        pendingKnowledge,
        unresolvedOq,
        dismissed: handledPendingKeys,
        gateWaitingSince,
        knowledgeWaitingSince,
        precheckProblems: pendingPrecheckFailures,
      }),
    [
      catalog,
      allRequirements,
      gateTodos,
      pendingKnowledge,
      unresolvedOq,
      handledPendingKeys,
      gateWaitingSince,
      knowledgeWaitingSince,
      pendingPrecheckFailures,
    ],
  );
  const pendingCounts = useMemo(
    () => pendingDecisionCounts(pendingDecisions),
    [pendingDecisions],
  );
  const artifactIndex = useMemo(
    () =>
      buildArtifactIndex({
        catalog,
        requirements: allRequirements,
        docDetails,
        docErrors,
        docLoading: docDetailsLoading,
      }),
    [catalog, allRequirements, docDetails, docErrors, docDetailsLoading],
  );
  const categoryCountsById = useMemo(
    () => buildDocsIndexCounts(artifactIndex, pendingCounts.total),
    [artifactIndex, pendingCounts.total],
  );
  const searchIndex = useMemo(
    () =>
      catalog
        ? buildDocsSearchIndex({
            catalog,
            requirements: allRequirements,
            docDetails,
          })
        : null,
    [catalog, allRequirements, docDetails],
  );
  const workshopDocs = useMemo(() => workshopDocsFromCatalog(catalog), [catalog]);
  const docMetas = useWorkshopDocMetas(workshopDocs);
  const workshopItems = useMemo(
    () => workshopQueue(workshopDocs, docMetas),
    [workshopDocs, docMetas],
  );
  const catalogErrorText = knowledgeBase.isError ? errorText(knowledgeBase.error) : "";

  const continueData = useMemo(() => {
    if (!lastSession) return null;
    if (lastSession.kind === "studio") {
      const row =
        selected?.id === lastSession.requirementId
          ? selected
          : projectRowsFind(projectRequirements, requirements, lastSession.requirementId);
      const artifacts: ContinueArtifactRow[] = catalog
        ? catalog.stageDocs
            .filter((doc) => stageDocMatchesRequirement(doc, lastSession.requirementId))
            .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0))
            .slice(0, 1)
            .map((doc) => ({
              title: doc.docTitle,
              meta: `${doc.category || "阶段文档"} · ${
                doc.revision === null ? "revision 未知" : `revision ${doc.revision}`
              }`,
              category: doc.category || "阶段文档",
            }))
        : [];
      return continueSummary(lastSession, {
        requirementTitle: row?.title ?? null,
        artifacts,
      });
    }
    if (lastSession.kind === "workshop") {
      const first = workshopItems[0];
      return continueSummary(lastSession, {
        requirementTitle: null,
        artifacts: first
          ? [
              {
                title: first.title,
                meta: `${first.status} · ${
                  first.revision === null ? "revision 未知" : `revision ${first.revision}`
                }`,
                category: first.category || "阶段文档",
              },
            ]
          : [],
      });
    }
    const first = catalog?.stageDocs[0];
    return continueSummary(lastSession, {
      requirementTitle: null,
      artifacts: first
        ? [
            {
              title: first.docTitle,
              meta: `${first.category || "阶段文档"} · ${
                first.revision === null ? "revision 未知" : `revision ${first.revision}`
              }`,
              category: first.category || "阶段文档",
            },
          ]
        : [],
    });
  }, [lastSession, selected, projectRequirements, requirements, catalog, workshopItems]);

  const guidanceStarterCards = useMemo(
    () =>
      starterCards({
        hasLastSession: Boolean(continueData),
        hasRequirement: allRequirements.length > 0,
      }),
    [continueData, allRequirements.length],
  );
  const primaryAction = useMemo(
    () =>
      derivePrimaryAction({
        hasLastSession: Boolean(continueData),
        hasRequirement: allRequirements.length > 0,
      }),
    [continueData, allRequirements.length],
  );
  const runPrimaryAction = () => {
    if (primaryAction.id === "continue") {
      resumeLastSession();
      return;
    }
    if (primaryAction.id === "newRequirement") {
      openNewCandidate();
      return;
    }
    setComposerText("");
    composerRef.current?.focus();
  };
  const shellViewOutsideReview = (): DocsShellView =>
    view === "studio" || view === "workshop" || view === "library" ? "home" : view;

  const ensureFocusReview = (entryKey: string | null = null) => {
    setFocusReview((current) =>
      current ?? { returnView: shellViewOutsideReview(), entryKey, nonce: 1 },
    );
  };

  const enterFocusReviewForRequirement = useCallback((requirementId: string) => {
    setFocusReview((current) =>
      current ?? { returnView: "home", entryKey: null, nonce: 1 },
    );
    setReviewRequirementId(requirementId);
    setStudioMode("analysis");
    setContextView("evidence");
    setView("studio");
    setActiveCategory(null);
    setContextOpen(false);
    setSidebarOpen(false);
    setLastSession({ kind: "studio", requirementId });
  }, []);

  const autoFocusKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (initialView !== "review" || !selectedRow) return;
    const key = `${project.id}:${selectedRow.id}`;
    if (autoFocusKeyRef.current === key) return;
    autoFocusKeyRef.current = key;
    enterFocusReviewForRequirement(selectedRow.id);
  }, [initialView, selectedRow, project.id, enterFocusReviewForRequirement]);

  const openStudioForRequirement = (
    requirementId: string,
    options: { contextOpen?: boolean } = {},
  ) => {
    ensureFocusReview();
    setReviewRequirementId(requirementId);
    setStudioMode("analysis");
    setContextView("evidence");
    setView("studio");
    setActiveCategory(null);
    setContextOpen(options.contextOpen ?? false);
    setSidebarOpen(false);
    setLastSession({ kind: "studio", requirementId });
  };

  const selectRequirementForStudio = (requirementId: string) => {
    onSelectRequirement(requirementId);
    openStudioForRequirement(requirementId);
  };

  const openSplitDoc = (docId: string, category: "PRD" | "UED") => {
    setStageCategory(category);
    openStageDoc(docId);
  };

  const requestSplitArtifact = (node: RequirementSplitNode, kind: "prd" | "ued") => {
    onSelectRequirement(node.requirement.id);
    setStudioMode("analysis");
    setContextView("evidence");
    ensureFocusReview();
    setReviewRequirementId(node.requirement.id);
    setView("studio");
    setActiveCategory(null);
    setContextOpen(true);
    setArtifactRequest((previous) => ({
      requirementId: node.requirement.id,
      kind,
      nonce: (previous?.nonce ?? 0) + 1,
    }));
  };

  const openSplitTrace = (requirementId: string) => {
    selectRequirementForStudio(requirementId);
  };

  const openStageWork = (category: StageDocCategory | "全部", activeId?: DocsCategoryId) => {
    ensureFocusReview();
    setStageCategory(category);
    setLibraryTab("stageDocs");
    if (view === "studio" || view === "workshop") setLibraryReturnWork(view);
    setView("library");
    setActiveCategory(activeId ?? categoryIdForStage(category));
    setLastSession({ kind: "library" });
    setContextOpen(false);
    setSidebarOpen(false);
  };

  const openKnowledgeWork = (
    categoryKey?: string | null,
    activeId: DocsCategoryId | null = "knowledge",
  ) => {
    ensureFocusReview();
    setKnowledgeCategoryKey(categoryKey ?? null);
    setLibraryTab("knowledge");
    if (view === "studio" || view === "workshop") setLibraryReturnWork(view);
    setView("library");
    setActiveCategory(activeId);
    setLastSession({ kind: "library" });
    setContextOpen(false);
    setSidebarOpen(false);
    onOpenKnowledge?.(categoryKey ?? null);
  };

  const openResearchEntry = (
    _kind: "knowledge" | "oq",
    entryId: string,
    categoryKey: string | null,
  ) => {
    onOpenResearchWorkbench({ entryId, categoryKey });
  };

  const openNewCandidate = () => {
    setSidebarOpen(false);
    onOpenResearchWorkbench({ zone: "output" });
  };

  const openPendingEntry = (kind: "knowledge" | "oq", entryId: string) => {
    if (!selectedRow) {
      openKnowledgeWork(categoryForEntry(catalog, entryId)?.key ?? null);
      return;
    }
    ensureFocusReview();
    setReviewRequirementId(selectedRow.id);
    setStudioMode("analysis");
    setView("studio");
    setActiveCategory(null);
    setContextView("evidence");
    setContextOpen(true);
    setSidebarOpen(false);
    setLocateRequest((previous) => ({
      kind,
      id: entryId,
      nonce: (previous?.nonce ?? 0) + 1,
    }));
  };

  const askAgentFromEvidence = (text: string) => {
    if (selectedRow) setReviewRequirementId(selectedRow.id);
    ensureFocusReview();
    setStudioMode("analysis");
    setView("studio");
    setActiveCategory(null);
    setContextView("evidence");
    setContextOpen(true);
    setAgentPrompt((previous) => ({ text, nonce: (previous?.nonce ?? 0) + 1 }));
  };

  const openEvidenceTab = () => {
    if (selectedRow) setReviewRequirementId(selectedRow.id);
    ensureFocusReview();
    setStudioMode("analysis");
    setView("studio");
    setActiveCategory(null);
    setContextView("evidence");
    setContextOpen(true);
  };

  const openStageDoc = (docId: string) => {
    ensureFocusReview();
    setSelectedDocId(docId);
    setLibraryTab("stageDocs");
    if (view === "studio" || view === "workshop") setLibraryReturnWork(view);
    setView("library");
    setActiveCategory(categoryIdForStage(stageCategory));
    setLastSession({ kind: "library" });
    setContextOpen(false);
    setSidebarOpen(false);
    onOpenStageDoc?.(docId);
  };

  const openWorkshopWork = () => {
    ensureFocusReview();
    setView("workshop");
    setActiveCategory(null);
    setContextOpen(false);
    setSidebarOpen(false);
    setLastSession({ kind: "workshop" });
  };

  const openWorkshopFromLibrary = (
    category: StageDocCategory | "全部",
    requirementId: string | null,
  ) => {
    ensureFocusReview();
    setView("workshop");
    setActiveCategory(null);
    setContextOpen(false);
    setSidebarOpen(false);
    setLastSession({ kind: "workshop" });
    setWorkshopContextView("preview");
    setWorkshopEntryRequest((previous) => ({
      nonce: (previous?.nonce ?? 0) + 1,
      docId: null,
      stageCategory: category === "全部" ? null : category,
      requirementId,
    }));
  };

  useEffect(() => {
    if (view !== "workshop") {
      setWorkshopEntryRequest((current) => (current ? null : current));
    }
  }, [view]);

  const startNewConversation = () => {
    setView("home");
    setFocusReview(null);
    setReviewRequirementId(null);
    setActiveCategory(null);
    setTurns([]);
    setOnlyArtifacts(false);
    setComposerText("");
    setComposerError(null);
    setReferences([]);
    setSourcePickerOpen(false);
    setContextOpen(false);
    setSidebarOpen(false);
    setLocatedArtifact(null);
  };

  const locateArtifact = (ref: InlineArtifactRef, locateId: string | null = null) => {
    setLocatedArtifact((previous) => ({
      ref,
      locateId,
      nonce: (previous?.nonce ?? 0) + 1,
    }));
    setSearchOpen(false);
    setSidebarOpen(false);
    setContextOpen(false);
  };

  const selectCategory = (id: DocsCategoryId) => {
    if (view === "studio" || view === "workshop") setLibraryReturnWork(view);
    setFocusReview(null);
    setReviewRequirementId(null);
    setContextOpen(false);
    setSidebarOpen(false);
    setActiveCategory(id);
    if (id === "pending") {
      setView("pending");
      return;
    }
    setView("index");
  };

  const enterLibraryForCategory = (category: DocsCategoryId) => {
    if (category === "knowledge") {
      openKnowledgeWork(knowledgeCategoryKey, "knowledge");
      return;
    }
    const stageCategoryForIndex: StageDocCategory | "全部" =
      category === "prd"
        ? "PRD"
        : category === "ued"
          ? "UED"
          : category === "contract"
            ? "契约与决策"
            : "全部";
    const activeId: DocsCategoryId =
      category === "prd" || category === "ued" || category === "contract"
        ? category
        : "stage-docs";
    openStageWork(stageCategoryForIndex, activeId);
  };

  const openIndexArtifactInLibrary = (entry: ArtifactIndexEntry) => {
    if (entry.kind === "knowledge" && entry.ref.entryId) {
      openKnowledgeWork(
        categoryForEntry(catalog, entry.ref.entryId)?.key ?? null,
        "knowledge",
      );
      return;
    }
    if (!entry.ref.docId) return;
    const doc = catalog?.stageDocs.find((candidate) => candidate.docId === entry.ref.docId);
    const stageCategoryForDoc: StageDocCategory | "全部" =
      doc && (STAGE_DOC_CATEGORIES as readonly string[]).includes(doc.category)
        ? (doc.category as StageDocCategory)
        : "全部";
    setStageCategory(stageCategoryForDoc);
    openStageDoc(entry.ref.docId);
  };

  const openIndexEntry = (entry: ArtifactIndexEntry) => {
    if (entry.requirementId) {
      onSelectRequirement(entry.requirementId);
      setLastSession({ kind: "studio", requirementId: entry.requirementId });
    }
    setView("home");
    setActiveCategory(null);
    locateArtifact(entry.ref, null);
  };

  const openIndexThread = (thread: MixedListThread) => {
    if (thread.requirementId) {
      onSelectRequirement(thread.requirementId);
      setLastSession({ kind: "studio", requirementId: thread.requirementId });
    }
    setView("home");
    setActiveCategory(null);
    setSearchOpen(false);
    setSidebarOpen(false);
  };

  const openSearchResult = (result: DocsSearchResult) => {
    if (result.requirementId) {
      onSelectRequirement(result.requirementId);
      setLastSession({ kind: "studio", requirementId: result.requirementId });
    }
    setView("home");
    setActiveCategory(null);
    locateArtifact(result.ref, result.locateId);
  };

  const openArtifactFocusReview = (ref: InlineArtifactRef) => {
    const returnView = shellViewOutsideReview();
    setSidebarOpen(false);
    setActiveCategory(null);
    if (ref.kind === "knowledge") {
      const categoryKey = ref.entryId
        ? (categoryForEntry(catalog, ref.entryId)?.key ?? null)
        : null;
      const requirementId =
        ref.relatedRequirements.find((id) =>
          allRequirements.some((row) => row.id === id),
        ) ?? null;
      setFocusReview((current) => ({
        returnView,
        entryKey: ref.key,
        nonce: (current?.nonce ?? 0) + 1,
      }));
      setReviewRequirementId(requirementId);
      setKnowledgeCategoryKey(categoryKey);
      setLibraryTab("knowledge");
      setView("library");
      setContextOpen(false);
      setLastSession({ kind: "library" });
      return;
    }
    if (ref.kind === "stage-doc") {
      const category = (STAGE_DOC_CATEGORIES as readonly string[]).includes(ref.category)
        ? (ref.category as StageDocCategory)
        : "全部";
      const requirementId =
        ref.relatedRequirements.find((id) =>
          allRequirements.some((row) => row.id === id),
        ) ?? null;
      setFocusReview((current) => ({
        returnView,
        entryKey: ref.key,
        nonce: (current?.nonce ?? 0) + 1,
      }));
      setReviewRequirementId(requirementId);
      setStageCategory(category);
      setSelectedDocId(ref.docId);
      setLibraryTab("stageDocs");
      setView("library");
      setContextOpen(false);
      setLastSession({ kind: "library" });
      if (ref.docId) onOpenStageDoc?.(ref.docId);
      return;
    }
    const requirementId =
      ref.relatedRequirements.find((id) =>
        allRequirements.some((row) => row.id === id),
      ) ??
      selectedRow?.id ??
      null;
    setFocusReview((current) => ({
      returnView,
      entryKey: ref.key,
      nonce: (current?.nonce ?? 0) + 1,
    }));
    setReviewRequirementId(requirementId);
    setStudioMode("analysis");
    setContextView("evidence");
    setView("studio");
    setContextOpen(true);
    if (requirementId) setLastSession({ kind: "studio", requirementId });
  };

  const exitFocusReview = () => {
    const back = focusReview?.returnView ?? "home";
    setFocusReview(null);
    setReviewRequirementId(null);
    setContextOpen(false);
    setView(back === "studio" || back === "workshop" || back === "library" ? "home" : back);
  };

  const switchReviewWork = (work: DocsWorkType) => {
    setView(work);
    setActiveCategory(null);
    if (work === "studio") {
      if (!reviewRequirementId && selectedRow) setReviewRequirementId(selectedRow.id);
      setStudioMode("analysis");
      setContextView("evidence");
      setContextOpen(true);
    } else if (work === "workshop") {
      setWorkshopContextView("preview");
      setContextOpen(true);
    } else {
      setContextOpen(false);
    }
  };

  useEffect(() => {
    if (!focusReview) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      const back = focusReview.returnView;
      setFocusReview(null);
      setReviewRequirementId(null);
      setContextOpen(false);
      setView(back === "studio" || back === "workshop" || back === "library" ? "home" : back);
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [focusReview]);

  const selectLibraryTab = (tab: LibraryTab) => {
    setLibraryTab(tab);
    if (tab === "knowledge") setActiveCategory("knowledge");
    else setActiveCategory(categoryIdForStage(stageCategory));
  };

  const selectStageCategory = (category: StageDocCategory | "全部") => {
    setStageCategory(category);
    setActiveCategory(categoryIdForStage(category));
  };

  const selectKnowledgeCategoryKey = (key: string) => {
    setKnowledgeCategoryKey(key);
    setActiveCategory("knowledge");
  };

  const toggleReference = (label: string) => {
    setReferences((current) =>
      current.includes(label)
        ? current.filter((entry) => entry !== label)
        : [...current, label],
    );
  };

  const addDroppedReferences = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragActive(false);
    const files = event.dataTransfer?.files;
    if (!files) return;
    const names = Array.from(files)
      .map((file) => file.name?.trim())
      .filter((name): name is string => Boolean(name))
      .map((name) => `文件：${name}`);
    if (names.length === 0) return;
    setReferences((current) => [...new Set([...current, ...names])]);
  };

  const requirementIdForMessage = (raw: string): string | null => {
    const match = /\b(REQ-[A-Z0-9]+)\b/i.exec(raw);
    if (match?.[1]) {
      const wanted = match[1].toUpperCase();
      const row = allRequirements.find((candidate) => candidate.id.toUpperCase() === wanted);
      return row?.id ?? wanted;
    }
    return selectedRow?.id ?? null;
  };

  const requestAssistant = async (
    message: string,
    intent: DocsIntent,
    route: DocsIntentRoute,
  ) => {
    const controller = new AbortController();
    requestAbortRef.current = controller;
    setSending(true);
    const artifactQuery = {
      requirementId: requirementIdForMessage(message),
      intent,
      message,
    };
    const appendInterrupted = () => {
      setTurns((previous) => [
        ...previous,
        {
          id: nextShellTurnId(),
          role: "assistant",
          text: "",
          unavailable: DOCS_COPY.autoAdvance.interruptedNotice,
          route,
          intent,
          retryText: message,
        },
      ]);
    };
    try {
      const reply =
        intent === "workshop"
          ? await askWorkshopAssistant({
              projectId: project.id,
              message,
              signal: controller.signal,
            })
          : await askDocsAssistant({
              projectId: project.id,
              message,
              signal: controller.signal,
            });
      if (controller.signal.aborted) {
        appendInterrupted();
        return;
      }
      if (reply.available) {
        setTurns((previous) => [
          ...previous,
          { id: nextShellTurnId(), role: "assistant", text: reply.reply, route, intent, artifactQuery },
        ]);
        setActionToast({
          tone: "success",
          message: DOCS_COPY.guidance.toast.sent,
          next: DOCS_COPY.guidance.toast.next,
          onNext: () => {
            setActionToast(null);
            composerRef.current?.focus();
          },
        });
      } else {
        setTurns((previous) => [
          ...previous,
          {
            id: nextShellTurnId(),
            role: "assistant",
            text: "",
            unavailable: DOCS_COPY.shell.assistantUnavailable(reply.reason),
            route,
            intent,
            retryText: message,
          },
        ]);
      }
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        appendInterrupted();
        return;
      }
      setTurns((previous) => [
        ...previous,
        {
          id: nextShellTurnId(),
          role: "assistant",
          text: "",
          unavailable: DOCS_COPY.shell.assistantFailed(errorText(error)),
          route,
          intent,
          retryText: message,
        },
      ]);
    } finally {
      if (requestAbortRef.current === controller) requestAbortRef.current = null;
      setSending(false);
    }
  };

  const submitTurn = async (overrideText?: string) => {
    if (sending) return;
    const raw = (overrideText ?? composerText).trim();
    if (!raw) {
      setComposerError(DOCS_COPY.shell.composerEmpty);
      return;
    }
    const message = references.length
      ? `${raw}\n引用来源：${references.join("、")}`
      : raw;
    const userTurn: DocsShellTurn = {
      id: nextShellTurnId(),
      role: "user",
      text: raw,
      ...(references.length ? { references: [...references] } : {}),
    };
    if (overrideText === undefined) {
      setComposerText("");
      setReferences([]);
    }
    setComposerError(null);
    setSourcePickerOpen(false);
    const boundaryKind = detectDocsBoundaryIntent(raw);
    if (boundaryKind) {
      const boundaryRoute = docsBoundaryRoute(boundaryKind);
      setTurns((previous) => [
        ...previous,
        userTurn,
        {
          id: nextShellTurnId(),
          role: "assistant",
          text: "",
          boundary: boundaryRoute.description,
          route: boundaryRoute,
          intent: "research",
        },
      ]);
      return;
    }
    const intent = classifyDocsIntent(raw);
    const route = routeForIntent(intent);
    setTurns((previous) => [...previous, userTurn]);
    await requestAssistant(message, intent, route);
  };

  const retryAssistant = async (retryText: string) => {
    if (sending) return;
    const intent = classifyDocsIntent(retryText);
    await requestAssistant(retryText, intent, routeForIntent(intent));
  };

  const openRouteTarget = (route: DocsIntentRoute) => {
    if (route.target === "research") {
      setSidebarOpen(false);
      onOpenResearchWorkbench(route.researchTarget ?? {});
      return;
    }
    if (route.target === "studio") {
      if (selectedRow) {
        openStudioForRequirement(selectedRow.id, { contextOpen: false });
      } else {
        ensureFocusReview();
        setReviewRequirementId(null);
        setStudioMode("analysis");
        setContextView("evidence");
        setView("studio");
        setActiveCategory(null);
        setContextOpen(false);
        setSidebarOpen(false);
      }
    } else if (route.target === "workshop") {
      openWorkshopWork();
    } else {
      openStageWork("全部", "stage-docs");
    }
  };

  const resumeLastSession = () => {
    if (!lastSession) return;
    if (lastSession.kind === "studio") {
      if (selected?.id !== lastSession.requirementId) {
        onSelectRequirement(lastSession.requirementId);
      }
      openStudioForRequirement(lastSession.requirementId);
    } else if (lastSession.kind === "workshop") {
      openWorkshopWork();
    } else {
      openStageWork(stageCategory, categoryIdForStage(stageCategory));
    }
  };

  const pauseAutoAdvance = () => {
    updateAutoAdvancePreference({ ...autoAdvancePreference, paused: true });
    const controller = requestAbortRef.current;
    if (controller) {
      requestAbortRef.current = null;
      controller.abort();
    }
  };

  const resumeAutoAdvance = () => {
    updateAutoAdvancePreference({ ...autoAdvancePreference, paused: false });
  };

  const toggleAutoAdvance = () => {
    updateAutoAdvancePreference({
      ...autoAdvancePreference,
      enabled: !autoAdvancePreference.enabled,
    });
  };

  const openPendingFromAutoAdvance = () => {
    setFocusReview(null);
    setView("pending");
    setActiveCategory("pending");
    setContextOpen(false);
    setSidebarOpen(false);
  };

  const renderAutoAdvanceBar = () => {
    const { phase, stopGate, gateTitle } = autoAdvanceState;
    const stateTitle =
      phase === "paused"
        ? DOCS_COPY.autoAdvance.pausedTitle
        : phase === "disabled"
          ? DOCS_COPY.autoAdvance.disabledTitle
          : phase === "completed"
            ? DOCS_COPY.autoAdvance.completedTitle
            : phase === "waiting_human" && gateTitle
              ? DOCS_COPY.autoAdvance.waitingTitle(gateTitle)
              : DOCS_COPY.autoAdvance.heading;
    const detail =
      phase === "idle"
        ? DOCS_COPY.autoAdvance.idleDetail
        : phase === "loading"
          ? DOCS_COPY.autoAdvance.loadingDetail
          : phase === "unavailable"
            ? DOCS_COPY.autoAdvance.unavailableFallback
            : phase === "completed"
              ? DOCS_COPY.autoAdvance.completedDetail
              : phase === "paused"
                ? gateTitle
                  ? DOCS_COPY.autoAdvance.pausedDetail(gateTitle)
                  : DOCS_COPY.autoAdvance.pausedNoGate
                : phase === "disabled"
                  ? gateTitle
                    ? DOCS_COPY.autoAdvance.disabledDetail(gateTitle)
                    : DOCS_COPY.autoAdvance.disabledNoGate
                  : gateTitle
                    ? DOCS_COPY.autoAdvance.preparingDetail(gateTitle)
                    : DOCS_COPY.autoAdvance.idleDetail;
    return (
      <section
        aria-label={DOCS_COPY.autoAdvance.barLabel}
        data-auto-advance-bar
        data-auto-advance-phase={phase}
        data-auto-advance-stop-gate={stopGate ?? undefined}
        data-auto-advance-enabled={autoAdvancePreference.enabled ? "true" : "false"}
        data-auto-advance-paused={autoAdvancePreference.paused ? "true" : "false"}
        className="shrink-0 border-t bg-muted/20 px-4 py-2 sm:px-6"
      >
        <div className="mx-auto grid w-full max-w-3xl min-w-0 gap-1">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
              {phase === "loading" ? (
                <LoaderCircle
                  className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : phase === "unavailable" ? (
                <AlertCircle
                  className="size-3.5 shrink-0 text-destructive"
                  aria-hidden="true"
                />
              ) : (
                <Sparkles className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
              )}
              <p
                data-auto-advance-title
                className="min-w-0 break-words text-caption font-medium text-foreground"
              >
                {DOCS_COPY.autoAdvance.heading}
              </p>
              {stateTitle !== DOCS_COPY.autoAdvance.heading ? (
                <p
                  data-auto-advance-state
                  className={cn(
                    "break-words text-caption font-medium",
                    phase === "unavailable" ? "text-destructive" : "text-foreground",
                  )}
                >
                  {stateTitle}
                </p>
              ) : null}
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {stopGate ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-auto-advance-pending-entry
                  aria-label={DOCS_COPY.autoAdvance.pendingEntryAria}
                  onClick={openPendingFromAutoAdvance}
                  className={focusRing()}
                >
                  {DOCS_COPY.autoAdvance.pendingEntry}
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant={autoAdvancePreference.enabled ? "brandSubtle" : "outline"}
                role="switch"
                aria-checked={autoAdvancePreference.enabled}
                aria-label={DOCS_COPY.autoAdvance.toggleAria}
                data-auto-advance-toggle
                onClick={toggleAutoAdvance}
                className={focusRing()}
              >
                {autoAdvancePreference.enabled
                  ? DOCS_COPY.autoAdvance.statusOn
                  : DOCS_COPY.autoAdvance.statusOff}
              </Button>
              {sending ? (
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  data-auto-advance-interrupt
                  onClick={pauseAutoAdvance}
                  className={focusRing()}
                >
                  {DOCS_COPY.autoAdvance.interruptAction}
                </Button>
              ) : autoAdvancePreference.paused ? (
                <Button
                  type="button"
                  size="xs"
                  variant="brand"
                  data-auto-advance-resume
                  onClick={resumeAutoAdvance}
                  className={focusRing()}
                >
                  {DOCS_COPY.autoAdvance.resumeAction}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="xs"
                  variant="brand"
                  data-auto-advance-pause
                  onClick={pauseAutoAdvance}
                  className={focusRing()}
                >
                  {DOCS_COPY.autoAdvance.pauseAction}
                </Button>
              )}
            </div>
          </div>
          {phase === "unavailable" ? (
            <div className="grid gap-0.5">
              <p
                data-auto-advance-detail
                role="alert"
                className="break-words text-caption text-destructive"
              >
                {detail}
              </p>
              {autoAdvanceState.stopGate ? (
                <p
                  data-auto-advance-human-gate
                  className="break-words text-caption text-muted-foreground"
                >
                  {DOCS_COPY.autoAdvance.humanGateNotice}
                </p>
              ) : null}
            </div>
          ) : (
            <details
              data-auto-advance-explanation
              className="min-w-0 text-caption text-muted-foreground"
            >
              <summary
                className={cn(
                  "inline-flex cursor-pointer items-center rounded-md hover:text-foreground",
                  focusRing(),
                )}
              >
                {DOCS_COPY.autoAdvance.explainToggle}
              </summary>
              <div className="mt-1 grid gap-0.5">
                <p
                  data-auto-advance-detail
                  className="break-words text-caption text-muted-foreground"
                >
                  {detail}
                </p>
                {autoAdvanceState.stopGate ? (
                  <p
                    data-auto-advance-human-gate
                    className="break-words text-caption text-muted-foreground"
                  >
                    {DOCS_COPY.autoAdvance.humanGateNotice}
                  </p>
                ) : null}
              </div>
            </details>
          )}
        </div>
      </section>
    );
  };

  const catalogState = {
    catalog,
    loading: catalogLoading,
    error: knowledgeBase.isError,
    errorText: catalogErrorText,
    onRetry: knowledgeBase.refresh,
  };

  const viewTitle =
    view === "home"
      ? DOCS_COPY.shell.workbenchTitle
      : view === "pending"
        ? DOCS_COPY.shell.viewPending
        : view === "index"
          ? DOCS_CATEGORY_LABELS[activeCategory ?? "all"]
          : DOCS_COPY.focusReview.title;

  const composerPlaceholder =
    view === "home"
      ? allRequirements.length === 0
        ? DOCS_COPY.shell.homeComposerPlaceholderNoRequirement
        : DOCS_COPY.shell.homeComposerPlaceholder
      : view === "pending"
        ? DOCS_COPY.shell.pendingComposerPlaceholder
        : DOCS_COPY.shell.indexComposerPlaceholder;

  const renderConversationTurns = () =>
    turns.length > 0 ? (
      <div
        data-conversation-stream
        aria-label="对话流"
        className="mx-auto grid w-full max-w-3xl gap-3"
      >
        <div
          data-conversation-toolbar
          className="flex min-w-0 flex-wrap items-center justify-between gap-2"
        >
          {onlyArtifacts ? (
            <p className="min-w-0 break-words text-caption text-muted-foreground">
              {DOCS_COPY.shell.onlyArtifactsCollapsed(turns.length)}
            </p>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant={onlyArtifacts ? "brand" : "outline"}
            data-only-artifacts-toggle
            aria-pressed={onlyArtifacts}
            aria-label={
              onlyArtifacts ? DOCS_COPY.shell.timelineCollapse : DOCS_COPY.shell.timelineExpand
            }
            onClick={() => setOnlyArtifacts((value) => !value)}
            className={cn(focusRing())}
          >
            {DOCS_COPY.shell.onlyArtifacts}
          </Button>
        </div>
        {turns.map((turn) =>
          turn.role === "user" ? (
            <div
              key={turn.id}
              data-turn="user"
              {...(onlyArtifacts ? { "data-turn-compact": "true" } : {})}
              className={
                onlyArtifacts
                  ? "flex min-w-0 items-start gap-2 rounded-lg border border-dashed bg-muted/20 px-2.5 py-1.5"
                  : "flex justify-end"
              }
            >
              {onlyArtifacts ? (
                <>
                  <span
                    className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-caption text-muted-foreground">
                      {DOCS_COPY.shell.userLabel}
                    </p>
                    <p
                      data-turn-timeline
                      title={turn.text}
                      className="line-clamp-1 break-words text-caption text-foreground"
                    >
                      {summarizeTurnForTimeline(turn.text)}
                    </p>
                    {turn.references && turn.references.length > 0 ? (
                      <p
                        data-turn-refs
                        className="mt-0.5 truncate text-caption text-muted-foreground"
                      >
                        {DOCS_COPY.shell.referencesLine(turn.references)}
                      </p>
                    ) : null}
                  </div>
                </>
              ) : (
                <div className="max-w-[90%] rounded-xl border bg-muted/40 px-3 py-2">
                  <p className="whitespace-pre-wrap break-words text-label text-foreground">
                    {turn.text}
                  </p>
                  {turn.references && turn.references.length > 0 ? (
                    <p className="mt-1 break-words text-caption text-muted-foreground">
                      {DOCS_COPY.shell.referencesLine(turn.references)}
                    </p>
                  ) : null}
                </div>
              )}
            </div>
          ) : (
            <div
              key={turn.id}
              data-turn="assistant"
              {...(onlyArtifacts ? { "data-turn-compact": "true" } : {})}
              className="grid min-w-0 gap-2"
            >
              {onlyArtifacts ? (
                <div className="flex min-w-0 items-start gap-2 rounded-lg border border-dashed bg-muted/20 px-2.5 py-1.5">
                  <span
                    className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-caption text-muted-foreground">
                      {turn.boundary
                        ? DOCS_COPY.shell.boundaryLabel
                        : DOCS_COPY.shell.assistantLabel}
                    </p>
                    {turn.boundary ? (
                      <p
                        data-boundary-notice
                        data-turn-timeline
                        title={turn.boundary}
                        className="line-clamp-1 break-words text-caption text-foreground"
                      >
                        {turn.boundary}
                      </p>
                    ) : turn.unavailable ? (
                      <p
                        role="alert"
                        data-turn-timeline
                        className="break-words text-caption text-destructive"
                      >
                        {turn.unavailable}
                      </p>
                    ) : (
                      <p
                        data-turn-timeline
                        title={turn.text}
                        className="line-clamp-1 break-words text-caption text-foreground"
                      >
                        {summarizeTurnForTimeline(turn.text)}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2">
                  <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                    <Sparkles className="size-3.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1 rounded-xl border bg-card px-3 py-2">
                    <p className="text-caption text-muted-foreground">
                      {turn.boundary
                        ? DOCS_COPY.shell.boundaryLabel
                        : DOCS_COPY.shell.assistantLabel}
                    </p>
                    {turn.boundary ? (
                      <p
                        data-boundary-notice
                        className="mt-1 whitespace-pre-wrap break-words text-label text-foreground"
                      >
                        {turn.boundary}
                      </p>
                    ) : turn.unavailable ? (
                      <div role="alert" className="mt-1 grid gap-1.5 text-caption text-destructive">
                        <p className="break-words">{turn.unavailable}</p>
                        {turn.retryText ? (
                          <div>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={sending}
                              data-retry-assistant
                              onClick={() => void retryAssistant(turn.retryText!)}
                            >
                              {DOCS_COPY.shell.assistantRetry}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <p className="mt-1 whitespace-pre-wrap break-words text-label text-foreground">
                        {turn.text}
                      </p>
                    )}
                  </div>
                </div>
              )}
              {turn.route ? (
                <div
                  data-route-card={turn.route.target}
                  className="ml-9 flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed bg-background px-3 py-1.5"
                >
                  <div className="min-w-0">
                    <p className="text-caption font-medium text-foreground">{turn.route.title}</p>
                    <p className="break-words text-caption text-muted-foreground">
                      {turn.route.description}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-route-action={turn.route.target}
                    onClick={() => openRouteTarget(turn.route!)}
                  >
                    {turn.route.nextStepAction}
                  </Button>
                </div>
              ) : null}
              {turn.artifactQuery && !turn.unavailable && turn.text ? (
                <InlineArtifactStream
                  wsId={wsId}
                  projectId={project.id}
                  catalog={catalog}
                  catalogLoading={catalogLoading}
                  catalogError={knowledgeBase.isError}
                  catalogErrorText={catalogErrorText}
                  onRetryCatalog={knowledgeBase.refresh}
                  requirements={allRequirements}
                  requirementId={turn.artifactQuery.requirementId}
                  intent={turn.artifactQuery.intent}
                  message={turn.artifactQuery.message}
                  onChanged={onChanged}
                  onFocusReview={openArtifactFocusReview}
                  onEnterFocusReview={(requirementId) =>
                    selectRequirementForStudio(requirementId)
                  }
                  onGateApproved={(gateId) =>
                    setAutoAdvanceLocalApprovals((current) =>
                      current.includes(gateId) ? current : [...current, gateId],
                    )
                  }
                />
              ) : null}
            </div>
          ),
        )}
        {sending ? (
          <p
            role="status"
            data-assistant-sending
            className="ml-9 flex items-center gap-1.5 text-caption text-muted-foreground"
          >
            <LoaderCircle
              className="size-3.5 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            {DOCS_COPY.shell.assistantSending}
          </p>
        ) : null}
      </div>
    ) : null;

  const epicProgressMeta = (row: WorkbenchRequirement) => {
    const node = findSplitNode(splitTrees, row.id);
    if (!node) return null;
    const { presentation } = node;
    return (
      <span
        data-progress-epic-meta={row.id}
        className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground"
      >
        <Badge variant="outline">{presentation.stageLabel}</Badge>
        {presentation.gate ? (
          <span>
            {DOCS_COPY.epicSelector.gate(presentation.gate.title, presentation.gate.kind)}
          </span>
        ) : null}
        {presentation.nextActionLabel ? (
          <span>{DOCS_COPY.epicSelector.nextAction(presentation.nextActionLabel)}</span>
        ) : null}
        {node.children.length > 0 ? (
          <span>{DOCS_COPY.epicSelector.childCount(node.children.length)}</span>
        ) : null}
      </span>
    );
  };

  const renderHome = () => (
    <section
      aria-label={DOCS_COPY.shell.viewHome}
      data-home-view
      className="mx-auto grid w-full max-w-3xl gap-6"
    >
      {turns.length === 0 ? (
        <>
      <div data-home-hero className="grid justify-items-center gap-2 py-4 text-center">
        <span className="inline-flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <Sparkles className="size-5" aria-hidden="true" />
        </span>
        <h2 className="break-words font-heading text-title font-semibold">
          {allRequirements.length === 0
            ? DOCS_COPY.shell.homeTitleNoRequirement
            : DOCS_COPY.shell.homeTitle}
        </h2>
        <p className="max-w-xl text-body text-muted-foreground">
          {allRequirements.length === 0
            ? DOCS_COPY.shell.homeHintNoRequirement
            : DOCS_COPY.shell.homeHint}
        </p>
        <Button type="button" size="sm" data-home-primary onClick={runPrimaryAction}>
          {primaryAction.label}
        </Button>
      </div>

      <details data-home-more className="rounded-xl border bg-card px-3 py-2 text-caption text-muted-foreground">
        <summary className={cn("cursor-pointer font-medium text-foreground", focusRing())}>
          {DOCS_COPY.guidance.more}
        </summary>
        <div className="mt-2 grid gap-2">
      <CockpitHomeGuidance
        cards={guidanceStarterCards}
        onStarter={(id) => {
          if (id === "continue") resumeLastSession();
          else if (id === "newRequirement") {
            const firstRequirement =
              inProgressRef.current?.querySelector<HTMLButtonElement>(
                "[data-progress-requirement]",
              ) ?? null;
            if (firstRequirement) {
              if (typeof inProgressRef.current?.scrollIntoView === "function") {
                inProgressRef.current.scrollIntoView({ block: "nearest" });
              }
              firstRequirement.focus();
              return;
            }
            const first = recentEpicRows[0] ?? analysisRows[0] ?? allRequirements[0];
            if (first) selectRequirementForStudio(first.id);
            else openNewCandidate();
          } else openWorkshopWork();
        }}
      />
      <div
        role="group"
        aria-label={DOCS_COPY.shell.suggestionLabel}
        data-home-suggestions
        className="flex min-w-0 max-w-full flex-wrap justify-center gap-2"
      >
        {DOCS_COPY.shell.suggestions.map((suggestion) => (
          <button
            key={suggestion.text}
            type="button"
            data-suggestion={suggestion.text}
            disabled={sending}
            title={suggestion.text}
            onClick={() => void submitTurn(suggestion.prompt)}
            className={cn(
              "min-w-0 max-w-full whitespace-normal break-words rounded-md border bg-card px-3 py-1.5 text-label text-foreground transition-colors duration-150",
              "hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-60",
              focusRing(),
              "motion-reduce:transition-none",
            )}
          >
            {suggestion.text}
          </button>
        ))}
      </div>

      <div
        role="group"
        aria-label={DOCS_COPY.shell.quickActionsLabel}
        data-home-quick-actions
        className="flex flex-wrap items-center justify-center gap-2"
      >
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-quick-action="new-candidate"
          title={DOCS_COPY.shell.newCandidateHint}
          onClick={openNewCandidate}
        >
          <Plus className="size-3.5" aria-hidden="true" />
          {DOCS_COPY.shell.quickNewCandidate}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-quick-action="workshop"
          onClick={openWorkshopWork}
        >
          {DOCS_COPY.shell.quickWorkshop}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-quick-action="library"
          onClick={() => openStageWork("全部", "stage-docs")}
        >
          {DOCS_COPY.shell.quickLibrary}
        </Button>
      </div>
        <CockpitHomeTeaching
          onStartTour={openTour}
          onBoundary={() => onOpenResearchWorkbench({ zone: "output" })}
        />
        </div>
      </details>

      {continueData ? (
        <section
          aria-label={DOCS_COPY.shell.continueTitle}
          data-continue-last
          className="grid gap-2 rounded-xl border bg-card p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-label font-semibold">{DOCS_COPY.shell.continueTitle}</h3>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-continue-action
              onClick={resumeLastSession}
            >
              {DOCS_COPY.shell.continueOpen}
            </Button>
          </div>
          <p className="break-words text-label font-medium text-foreground">
            {continueData.title}
          </p>
          <p className="text-caption text-muted-foreground">{continueData.subtitle}</p>
          {continueData.artifact ? (
            <div
              data-continue-artifact
              className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border bg-background px-2.5 py-2"
            >
              <Badge variant="outline" className="shrink-0">
                {continueData.artifact.category}
              </Badge>
              <span className="min-w-0 flex-1 break-words text-label">
                {continueData.artifact.title}
              </span>
              <span className="text-caption text-muted-foreground">
                {continueData.artifact.meta}
              </span>
            </div>
          ) : null}
        </section>
      ) : null}

      {recentEpicRows.length > 0 || workshopItems.length > 0 ? (
        <section
          ref={inProgressRef}
          aria-label={DOCS_COPY.shell.inProgressTitle}
          data-home-in-progress
          className="grid gap-3"
        >
          <h3 className="text-label font-semibold">{DOCS_COPY.shell.inProgressTitle}</h3>
          {recentEpicRows.length > 0 ? (
            <div className="grid gap-1.5">
              <h4 className="text-caption font-medium text-muted-foreground">
                {DOCS_COPY.shell.inProgressRequirements}
              </h4>
              <ul className="grid gap-1.5">
                {recentEpicRows.map((row) => (
                  <li key={row.id}>
                    <button
                      type="button"
                      data-progress-requirement={row.id}
                      onClick={() => selectRequirementForStudio(row.id)}
                      className={cn(
                        "flex w-full min-w-0 flex-col gap-0.5 rounded-lg border bg-card px-3 py-2 text-left text-label transition-colors duration-150",
                        "hover:bg-muted/40",
                        focusRing(),
                        "motion-reduce:transition-none",
                      )}
                    >
                      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="shrink-0">
                          {DOCS_COPY.epicSelector.badge}
                        </Badge>
                        <span className="break-words font-medium">
                          <span className="mr-1 font-mono text-caption text-muted-foreground">
                            {row.id}
                          </span>
                          {row.title}
                        </span>
                      </span>
                      <span className="text-caption text-muted-foreground">
                        {workbenchSliceLabel("docs", row)}
                      </span>
                      {epicProgressMeta(row)}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {workshopItems.length > 0 ? (
            <div className="grid gap-1.5">
              <h4 className="text-caption font-medium text-muted-foreground">
                {DOCS_COPY.shell.inProgressWorkshop}
              </h4>
              <ul className="grid gap-1.5">
                {workshopItems.map((doc) => (
                  <li key={doc.docId}>
                    <button
                      type="button"
                      data-progress-workshop={doc.docId}
                      onClick={openWorkshopWork}
                      className={cn(
                        "flex w-full min-w-0 flex-col gap-0.5 rounded-lg border bg-card px-3 py-2 text-left text-label transition-colors duration-150",
                        "hover:bg-muted/40",
                        focusRing(),
                        "motion-reduce:transition-none",
                      )}
                    >
                      <span className="break-words font-medium">{doc.title}</span>
                      <span className="break-words text-caption text-muted-foreground">
                        {DOCS_COPY.workshopProgressMeta(doc.status, doc.revision)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}
        </>
      ) : null}
    </section>
  );

  const catalogForbidden = knowledgeBase.isError && (() => {
    const status = errorStatus(knowledgeBase.error);
    return status === 401 || status === 403;
  })();

  const rememberHandledPending = (key: string) => {
    setHandledPendingKeys((current) => {
      if (current.has(key)) return current;
      const next = new Set(current);
      next.add(key);
      return next;
    });
  };

  const rememberPendingPrecheckBlocked = (key: string, problems: readonly string[]) => {
    setPendingPrecheckFailures((current) => {
      const existing = current[key];
      if (
        existing &&
        existing.length === problems.length &&
        existing.every((value, index) => value === problems[index])
      ) {
        return current;
      }
      return { ...current, [key]: [...problems] };
    });
  };

  const renderPending = () => (
    <section
      aria-label={DOCS_COPY.shell.pendingTitle}
      data-pending-view
      className="mx-auto grid w-full max-w-3xl gap-4"
    >
      <div className="min-w-0">
        <h2 className="font-heading text-title-sm font-semibold">
          {DOCS_COPY.pending.headerTitle}
          <span
            data-pending-total
            className="ml-2 text-caption text-muted-foreground"
          >
            {DOCS_COPY.shell.pendingCountLabel(pendingCounts.total)}
          </span>
        </h2>
        <p className="mt-1 text-caption text-muted-foreground">
          {DOCS_COPY.shell.pendingSubtitle}
        </p>
      </div>

      {pendingDecisions.length > 0 ? (
        <p
          data-pending-summary
          className="flex min-w-0 items-start gap-2 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-caption text-foreground"
        >
          <Sparkles className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0 break-words">
            {DOCS_COPY.pending.summary(
              pendingCounts.gate,
              pendingCounts.knowledge,
              pendingCounts.oq,
            )}
          </span>
        </p>
      ) : null}

      {locatedJump && catalog ? (
        <section
          data-pending-locate={locatedJump.ref.key}
          aria-label={DOCS_COPY.pending.locateTitle(locatedJump.label)}
          className="grid gap-2 rounded-xl border bg-background p-3"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 break-words text-label font-medium">
              {DOCS_COPY.pending.locateTitle(locatedJump.label)}
            </p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-pending-locate-close
              onClick={() => setLocatedJump(null)}
            >
              {DOCS_COPY.pending.locateClose}
            </Button>
          </div>
          <InlineArtifactPreview
            wsId={wsId}
            projectId={project.id}
            catalog={catalog}
            ref={locatedJump.ref}
            requirements={allRequirements}
            locateId={locatedJump.locateId}
            onChanged={onChanged}
            onRefreshCatalog={knowledgeBase.refresh}
            onFocusReview={openArtifactFocusReview}
          />
        </section>
      ) : null}

      {catalogLoading ? (
        <div data-pending-state="loading">
          <QueueState loading text={DOCS_COPY.shell.pendingCatalogLoading} />
        </div>
      ) : catalogForbidden ? (
        <div data-pending-state="forbidden">
          <QueueState destructive text={DOCS_COPY.pending.forbidden} />
        </div>
      ) : knowledgeBase.isError ? (
        <div data-pending-state="error">
          <QueueState
            destructive
            text={`${DOCS_COPY.shell.pendingCatalogFailed}${catalogErrorText}`}
            onRetry={knowledgeBase.refresh}
          />
        </div>
      ) : (
        <>
          {pendingDecisions.length > 0 ? (
            <PendingDecisionBoard
              decisions={pendingDecisions}
              artifactIndex={artifactIndex}
              onOpenArtifact={openIndexEntry}
              wsId={wsId}
              projectId={project.id}
              catalog={catalog}
              requirements={allRequirements}
              onRefreshCatalog={knowledgeBase.refresh}
              onChanged={onChanged}
              onHandled={(key) => {
                rememberHandledPending(key);
                setActionToast({
                  tone: "success",
                  message: DOCS_COPY.guidance.toast.signed,
                  next: DOCS_COPY.guidance.toast.next,
                  onNext: () => {
                    setActionToast(null);
                    openPendingFromAutoAdvance();
                  },
                });
              }}
              onJump={setLocatedJump}
              onOpenRequirement={selectRequirementForStudio}
              onOpenKnowledge={(categoryKey) => openKnowledgeWork(categoryKey)}
              onOpenEntry={openPendingEntry}
              onOpenResearch={openResearchEntry}
              onPrecheckBlocked={rememberPendingPrecheckBlocked}
            />
          ) : (
            <div
              data-pending-empty
              className="grid justify-items-center gap-2 rounded-xl border border-dashed p-6 text-center"
            >
              <p className="text-label font-medium text-foreground">
                {DOCS_COPY.shell.pendingEmptyTitle}
              </p>
              <p className="text-caption text-muted-foreground">{DOCS_COPY.shell.pendingEmptyHint}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-pending-empty-new-candidate
                  title={DOCS_COPY.shell.newCandidateHint}
                  onClick={openNewCandidate}
                >
                  {DOCS_COPY.shell.quickNewCandidate}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={openWorkshopWork}>
                  {DOCS_COPY.shell.quickWorkshop}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-pending-empty-ai
                  onClick={startNewConversation}
                >
                  {DOCS_COPY.pending.emptyAi}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );

  const renderIndex = () => {
    const category =
      activeCategory && activeCategory !== "pending" ? activeCategory : "all";
    const threads = buildMixedListThreads(artifactIndex, category);
    return (
      <CategoryIndexView
        category={category}
        threads={threads}
        counts={categoryCountsById}
        loading={catalogLoading}
        error={knowledgeBase.isError}
        errorText={catalogErrorText}
        onRetry={knowledgeBase.refresh}
        onSelectFilter={selectCategory}
        onOpenArtifact={openIndexEntry}
        onOpenThread={openIndexThread}
        onOpenArtifactInLibrary={openIndexArtifactInLibrary}
        onEnterLibrary={() => enterLibraryForCategory(category)}
        onOpenSearch={() => setSearchOpen(true)}
      />
    );
  };

  const renderReviewWorkspaces = () => (
    <>
      {view === "studio" ? (
        <div
          className={cn(
            "grid min-w-0 gap-4",
            contextOpen && "xl:grid-cols-[minmax(0,1fr)_360px]",
          )}
        >
          <StudioWorkspace
            wsId={wsId}
            project={project}
            catalogState={catalogState}
            selectedRow={focusSelectedRow}
            parentRequirementId={parentRequirementId}
            hasSelection={Boolean(focusSelectedRow)}
            analysisRows={analysisRows}
            prd={prd}
            studioMode={studioMode}
            onSelectStudioMode={setStudioMode}
            artifactRequest={artifactRequest}
            onChanged={onChanged}
            onOpenWorkbench={onOpenWorkbench}
            onOpenResearchWorkbench={onOpenResearchWorkbench}
            onOpenStageDoc={openStageDoc}
            onOpenKnowledge={openKnowledgeWork}
            onOpenEvidenceTab={openEvidenceTab}
            agentPrompt={agentPrompt}
            epicNode={studioEpicNode}
            epicChildrenLoadState={
              focusSelectedRowId ? splitChildrenLoadState[focusSelectedRowId] : undefined
            }
            onOpenEpicPicker={() => setEpicPickerOpen(true)}
            onSelectRequirement={selectRequirementForStudio}
            onOpenSplitDoc={openSplitDoc}
            onRequestSplitArtifact={requestSplitArtifact}
            onOpenSplitTrace={openSplitTrace}
            analysisSelectionHint={
              focusSelectedRow ? null : (
                <div data-studio-choose-requirement className="grid justify-items-center gap-2">
                  <p className="text-label font-medium text-foreground">
                    {DOCS_COPY.shell.chooseRequirementTitle}
                  </p>
                  <p className="text-caption text-muted-foreground">
                    {DOCS_COPY.shell.chooseRequirementHint}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-studio-new-candidate
                    title={DOCS_COPY.shell.newCandidateHint}
                    onClick={() => onOpenResearchWorkbench({ zone: "output" })}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    {DOCS_COPY.shell.quickNewCandidate}
                  </Button>
                  {analysisRows.length > 0 ? (
                    <ul className="grid gap-1.5 sm:grid-cols-2">
                      {analysisRows.map((row) => (
                        <li key={row.id}>
                          <button
                            type="button"
                            data-studio-requirement={row.id}
                            onClick={() => selectRequirementForStudio(row.id)}
                            className={cn(
                              "flex w-full min-w-0 flex-col gap-0.5 rounded-lg border bg-card px-3 py-2 text-left text-label",
                              "hover:bg-muted/40",
                              focusRing(),
                              "motion-reduce:transition-none",
                            )}
                          >
                            <span className="break-words font-medium">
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
                  ) : null}
                </div>
              )
            }
          />
          {contextOpen ? (
            <ContextPanel
              wsId={wsId}
              projectId={project.id}
              work="studio"
              selectedRow={focusSelectedRow}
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
              onOpenResearch={openResearchEntry}
              onAskAgent={askAgentFromEvidence}
              locateRequest={locateRequest}
              contextView={contextView}
              onSelectContextView={setContextView}
              workshopSnapshot={workshopSnapshot}
              workshopContextView={workshopContextView}
              onSelectWorkshopContextView={setWorkshopContextView}
            />
          ) : null}
        </div>
      ) : null}

      {view === "workshop" ? (
        <div
          className={cn(
            "grid min-w-0 gap-4",
            contextOpen && "xl:grid-cols-[minmax(0,1fr)_360px]",
          )}
        >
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
                  onOpenResearchWorkbench={onOpenResearchWorkbench}
                  initialSession={workshopSnapshot}
                  entryRequest={workshopEntryRequest}
                  onWorkspaceStateChange={setWorkshopSnapshot}
                />
              )}
            </CatalogContent>
          </section>
          {contextOpen ? (
            <ContextPanel
              wsId={wsId}
              projectId={project.id}
              work="workshop"
              selectedRow={focusSelectedRow}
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
              onOpenResearch={openResearchEntry}
              onAskAgent={askAgentFromEvidence}
              locateRequest={locateRequest}
              contextView={contextView}
              onSelectContextView={setContextView}
              workshopSnapshot={workshopSnapshot}
              workshopContextView={workshopContextView}
              onSelectWorkshopContextView={setWorkshopContextView}
            />
          ) : null}
        </div>
      ) : null}

      {view === "library" ? (
        <LibraryWorkspace
          wsId={wsId}
          project={project}
          catalogState={catalogState}
          libraryTab={libraryTab}
          onSelectLibraryTab={selectLibraryTab}
          returnWork={libraryReturnWork}
          onReturnToWork={() => {
            if (libraryReturnWork === "studio") {
              setView("studio");
              setActiveCategory(null);
            } else if (libraryReturnWork === "workshop") {
              openWorkshopWork();
            }
          }}
          onOpenWorkshop={() =>
            openWorkshopFromLibrary(stageCategory, focusSelectedRow?.id ?? null)
          }
          stageCategory={stageCategory}
          onSelectStageCategory={selectStageCategory}
          selectedDocId={selectedDocId}
          onSelectDocId={setSelectedDocId}
          knowledgeCategoryKey={knowledgeCategoryKey}
          onSelectKnowledgeCategoryKey={selectKnowledgeCategoryKey}
          onRefreshCatalog={knowledgeBase.refresh}
          onChanged={onChanged}
          onOpenRequirement={selectRequirementForStudio}
          onOpenResearch={(categoryKey, entryId) =>
            onOpenResearchWorkbench({ categoryKey, entryId })
          }
        />
      ) : null}
    </>
  );

  const locatedArtifactNode =
    locatedArtifact && catalog ? (
      <section
        data-conversation-locate={locatedArtifact.ref.key}
        aria-label={DOCS_COPY.shell.searchLocatedTitle(locatedArtifact.ref.title)}
        className="grid w-full gap-2 rounded-xl border bg-background p-3"
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 break-words text-label font-medium text-foreground">
            {DOCS_COPY.shell.searchLocatedTitle(locatedArtifact.ref.title)}
          </p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-conversation-locate-close
            onClick={() => setLocatedArtifact(null)}
          >
            {DOCS_COPY.shell.searchLocatedClose}
          </Button>
        </div>
        {locatedArtifact.locateId ? (
          <p data-conversation-locate-target className="text-caption text-muted-foreground">
            {DOCS_COPY.shell.searchLocateHint(locatedArtifact.locateId)}
          </p>
        ) : null}
        <InlineArtifactPreview
          key={`${locatedArtifact.ref.key}:${locatedArtifact.nonce}`}
          wsId={wsId}
          projectId={project.id}
          catalog={catalog}
          ref={locatedArtifact.ref}
          requirements={allRequirements}
          locateId={locatedArtifact.locateId}
          onChanged={onChanged}
          onRefreshCatalog={knowledgeBase.refresh}
          onFocusReview={openArtifactFocusReview}
        />
      </section>
    ) : null;

  if (view === "home" && !focusReview) {
    const chatProgressRows = recentEpicRows.map((row) => ({
      id: row.id,
      title: row.title,
      slice: workbenchSliceLabel("docs", row),
      progress: epicProgressMeta(row),
    }));
    const chatWorkshopRows = workshopItems.map((doc) => ({
      docId: doc.docId,
      title: doc.title,
      meta: DOCS_COPY.workshopProgressMeta(doc.status, doc.revision),
    }));
    const chatMaterials = (catalog?.materials ?? []).map((material) => ({
      key: material.materialId || material.docId || material.name,
      label: `${material.materialId} ${material.name}`.trim(),
    }));
    return (
      <div
        data-docs-workbench
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card text-foreground"
      >
        <DocsChatShell
          wsId={wsId}
          project={project}
          requirementId={selectedRowId}
          requirementIssueId={selectedRow?.issueId ?? null}
          initialScenario={initialScenario}
          deliverableRequirementIds={deliverableRequirementIds}
          deliverablePendingRequirementIds={deliverablePendingRequirementIds}
          historyCount={categoryCountsById.all}
          knowledgeCount={categoryCountsById.knowledge}
          pendingCount={pendingCounts.total}
          progressRows={chatProgressRows}
          workshopRows={chatWorkshopRows}
          materials={chatMaterials}
          renderScenarioArtifact={({ scenarioId, suggestions }) =>
            scenarioId === "split" && selectedRow && !locatedArtifact ? (
              <DocsSplitArtifactPanel
                wsId={wsId}
                requirement={selectedRow}
                catalog={catalog}
                suggestions={suggestions}
                onChanged={onChanged}
              />
            ) : null
          }
          artifactContent={
            locatedArtifactNode ??
            (selectedRow ? (
              <DocsArtifactPanel
                wsId={wsId}
                requirement={selectedRow}
                catalog={catalog}
                pendingCount={pendingCounts.total}
                onOpenPending={() => selectCategory("pending")}
                onChanged={onChanged}
                onRefreshCatalog={knowledgeBase.refresh}
              />
            ) : undefined)
          }
          onSelectRequirement={selectRequirementForStudio}
          onOpenHistory={() => selectCategory("all")}
          onOpenKnowledge={() => openKnowledgeWork(null, "knowledge")}
          onOpenPending={() => selectCategory("pending")}
          onOpenWorkshop={openWorkshopWork}
          onOpenSearch={() => setSearchOpen(true)}
          onReplayTour={openTour}
          onOpenNewCandidate={openNewCandidate}
          selectedRequirement={
            selectedRow ? { id: selectedRow.id, title: selectedRow.title } : null
          }
          focusReviewHighlight={Boolean(selectedRow) && initialView !== "review"}
          onOpenFocusReview={(requirementId) => selectRequirementForStudio(requirementId)}
          tour={
            tourOpen ? (
              <GuideOverlay
                open={tourOpen}
                onClose={closeTour}
                storage={typeof window === "undefined" ? null : window.localStorage}
              />
            ) : null
          }
        />
        <GlobalSearchDialog
          open={searchOpen}
          index={searchIndex}
          catalogLoading={catalogLoading}
          catalogError={knowledgeBase.isError}
          catalogErrorText={catalogErrorText}
          onRetryCatalog={knowledgeBase.refresh}
          detailsLoading={docDetailsLoading}
          detailsFailedCount={docErrors.length}
          onRetryDetails={() => setDocDetailsReload((value) => value + 1)}
          onClose={() => setSearchOpen(false)}
          onOpenResult={openSearchResult}
        />
        <EpicPickerDialog
          open={epicPickerOpen}
          trees={splitTrees}
          selectedId={selectedRowId}
          onSelect={(requirementId) => selectRequirementForStudio(requirementId)}
          onClose={() => setEpicPickerOpen(false)}
        />
      </div>
    );
  }

  return (
    <div
      data-docs-workbench
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card text-foreground"
    >
      <div className="relative flex min-h-0 min-w-0 flex-1">
        {sidebarOpen ? (
          <button
            type="button"
            aria-label={DOCS_COPY.shell.closeSidebar}
            className="absolute inset-0 z-30 bg-foreground/20 min-[1100px]:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        ) : null}
        <DocsCategorySidebar
          activeCategory={activeCategory}
          counts={categoryCountsById}
          onSelectCategory={selectCategory}
          onNewConversation={startNewConversation}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenNewCandidate={openNewCandidate}
          open={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          selectedRequirementId={selectedRowId}
          splitTrees={splitTrees}
          splitChildrenLoadState={splitChildrenLoadState}
          onSelectRequirement={selectRequirementForStudio}
          onOpenSplitDoc={openSplitDoc}
          onRequestSplitArtifact={requestSplitArtifact}
          onOpenSplitTrace={openSplitTrace}
          onOpenEpicPicker={() => setEpicPickerOpen(true)}
          onReplayTour={openTour}
        />

        <main
          data-focus-review={focusReview ? "true" : undefined}
          data-focus-review-work={focusReview ? view : undefined}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {focusReview ? (
            <header
              data-focus-review-header
              className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-background px-4 py-2.5 sm:px-6"
            >
              <div className="grid min-w-0 flex-1 gap-0.5">
                <p
                  data-focus-review-title
                  className="break-words text-label font-semibold text-foreground"
                >
                  {DOCS_COPY.focusReview.title}
                </p>
                <p className="break-words text-caption text-muted-foreground">
                  {DOCS_COPY.focusReview.hint}
                </p>
              </div>
              <div
                role="group"
                aria-label={DOCS_COPY.focusReview.workTabsLabel}
                className="flex min-w-0 flex-wrap items-center gap-1.5"
              >
                {(["studio", "workshop", "library"] as const).map((work) => (
                  <Button
                    key={work}
                    type="button"
                    size="xs"
                    variant={view === work ? "brand" : "outline"}
                    data-focus-review-work={work}
                    aria-pressed={view === work}
                    onClick={() => switchReviewWork(work)}
                  >
                    {DOCS_COPY.workTypes[work]}
                  </Button>
                ))}
              </div>
              {view === "studio" || view === "workshop" ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-context-toggle
                  aria-expanded={contextOpen}
                  onClick={() => setContextOpen((value) => !value)}
                >
                  {DOCS_COPY.shell.contextToggle}
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-focus-review-exit
                onClick={exitFocusReview}
              >
                {DOCS_COPY.focusReview.exit}
              </Button>
            </header>
          ) : (
            <header
            data-shell-toolbar
            className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-background px-4 py-2.5 sm:px-6"
          >
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-sidebar-toggle
              aria-expanded={sidebarOpen}
              aria-label={DOCS_COPY.shell.openSidebar}
              className="min-[1100px]:hidden"
              onClick={() => setSidebarOpen((value) => !value)}
            >
              {DOCS_COPY.shell.openSidebar}
            </Button>
            <p className="min-w-0 flex-1 truncate text-label font-medium" data-shell-title>
              {viewTitle}
            </p>
            <TourReplayButton
              onClick={openTour}
              label="?"
              ariaLabel={DOCS_COPY.guidance.tourHelpAria}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-open-search
            onClick={() => setSearchOpen(true)}
          >
              <Search aria-hidden="true" />
              {DOCS_COPY.shell.quickSearch}
            </Button>
          </header>
          )}

          <div
            data-main-scroll
            className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 sm:px-6"
          >
            {focusReview ? (
              <div data-focus-review-content className="mx-auto grid w-full max-w-7xl gap-4">
                {tourOpen ? (
                  <div data-docs-tour-slot className="w-full">
                    <GuideOverlay
                      open={tourOpen}
                      onClose={closeTour}
                      storage={typeof window === "undefined" ? null : window.localStorage}
                    />
                  </div>
                ) : null}
                {renderReviewWorkspaces()}
              </div>
            ) : (
            <>
            {tourOpen ? (
              <div data-docs-tour-slot className="mb-4 w-full">
                <GuideOverlay
                  open={tourOpen}
                  onClose={closeTour}
                  storage={typeof window === "undefined" ? null : window.localStorage}
                />
              </div>
            ) : null}
            {locatedArtifact && catalog ? (
              <div className="mx-auto mb-4 w-full max-w-3xl">{locatedArtifactNode}</div>
            ) : null}

            {turns.length > 0 ? (
              <>
                <div
                  data-home-divider
                  className="mb-3 flex min-w-0 items-center gap-2 text-caption text-muted-foreground"
                >
                  <span className="h-px min-w-0 flex-1 bg-border" aria-hidden="true" />
                  <span>{DOCS_COPY.shell.conversationDivider}</span>
                  <span className="h-px min-w-0 flex-1 bg-border" aria-hidden="true" />
                </div>
                <div className="mb-4">{renderConversationTurns()}</div>
              </>
            ) : null}

            {view === "home" ? renderHome() : null}
            {view === "pending" ? renderPending() : null}
            {view === "index" ? renderIndex() : null}

            </>
            )}
          </div>

          {!focusReview ? (
            <>
          {allRequirements.length > 0 || turns.length > 0 ? renderAutoAdvanceBar() : null}

          {actionToast ? (
            <div className="mx-auto w-full max-w-3xl px-4 pt-2 sm:px-6">
              <ActionToast
                tone={actionToast.tone}
                message={actionToast.message}
                next={actionToast.next}
                onNext={actionToast.onNext}
              />
            </div>
          ) : null}

          <form
            aria-label={DOCS_COPY.shell.composerLabel}
            data-ai-composer
            onSubmit={(event) => {
              event.preventDefault();
              void submitTurn();
            }}
            onDragOver={(event) => {
              event.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={addDroppedReferences}
            className={cn(
              "shrink-0 border-t bg-background px-4 py-3 sm:px-6",
              dragActive ? "bg-primary/5" : undefined,
            )}
          >
            <div className="mx-auto grid w-full max-w-3xl gap-2">
              {references.length > 0 ? (
                <div
                  aria-label={DOCS_COPY.shell.referencesLabel}
                  className="flex flex-wrap gap-1.5"
                >
                  {references.map((label) => (
                    <span
                      key={label}
                      className="inline-flex min-w-0 items-center gap-1 rounded-full border bg-muted/40 px-2 py-0.5 text-caption"
                    >
                      <span className="min-w-0 break-words">
                        {DOCS_COPY.shell.attachmentChip(label)}
                      </span>
                      <button
                        type="button"
                        aria-label={DOCS_COPY.shell.removeReference(label)}
                        onClick={() => toggleReference(label)}
                        className={cn("rounded-md px-1 text-muted-foreground", focusRing())}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}

              {sourcePickerOpen ? (
                <div
                  role="group"
                  aria-label={DOCS_COPY.shell.sourcePickerLabel}
                  className="grid max-h-40 gap-1.5 overflow-y-auto rounded-xl border bg-card p-2"
                >
                  {(catalog?.materials ?? []).length === 0 ? (
                    <p className="px-1 py-1 text-caption text-muted-foreground">
                      {DOCS_COPY.shell.addSourceEmpty}
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {(catalog?.materials ?? []).map((material) => {
                        const label = `${material.materialId} ${material.name}`.trim();
                        const active = references.includes(label);
                        return (
                          <button
                            key={material.materialId || material.name || material.docId}
                            type="button"
                            data-material-option={material.materialId || material.name}
                            aria-pressed={active}
                            onClick={() => toggleReference(label)}
                            className={cn(
                              "rounded-md border px-2.5 py-1 text-caption transition-colors duration-150",
                              active ? "border-primary/40 bg-primary/5 font-medium" : "bg-background",
                              focusRing(),
                              "motion-reduce:transition-none",
                            )}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null}

              <ContextualComposer
                examples={contextualExamples(selectedRow?.title ?? null)}
                disabled={sending}
                onPick={(text) => {
                  setComposerText(text);
                  setComposerError(null);
                  composerRef.current?.focus();
                }}
              />

              <div
                className={cn(
                  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl border bg-card p-2",
                  dragActive ? "border-primary/50" : undefined,
                )}
              >
                <Textarea
                  ref={composerRef}
                  aria-label={DOCS_COPY.shell.composerLabel}
                  value={composerText}
                  onChange={(event) => {
                    setComposerText(event.target.value);
                    if (composerError) setComposerError(null);
                  }}
                  rows={2}
                  placeholder={composerPlaceholder}
                  className="min-h-10 min-w-0 w-full resize-none border-0 bg-transparent text-label shadow-none"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={sending}
                  aria-label={
                    sending ? DOCS_COPY.shell.composerSendingAria : DOCS_COPY.shell.composerSendAria
                  }
                  className="shrink-0"
                  data-composer-send
                >
                  {sending ? (
                    <LoaderCircle
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  ) : (
                    <Send aria-hidden="true" />
                  )}
                  {sending ? DOCS_COPY.shell.composerSending : DOCS_COPY.shell.composerSend}
                </Button>
              </div>

              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-add-source
                  aria-expanded={sourcePickerOpen}
                  onClick={() => setSourcePickerOpen((value) => !value)}
                >
                  <Plus aria-hidden="true" />
                  {DOCS_COPY.shell.addSource}
                </Button>
                {dragActive ? (
                  <span className="text-caption text-muted-foreground">
                    {DOCS_COPY.shell.dropHint}
                  </span>
                ) : null}
                {composerError ? (
                  <p role="alert" className="text-caption text-destructive">
                    {composerError}
                  </p>
                ) : null}
              </div>
            </div>
          </form>
            </>
          ) : null}
        </main>
      </div>
      <GlobalSearchDialog
        open={searchOpen}
        index={searchIndex}
        catalogLoading={catalogLoading}
        catalogError={knowledgeBase.isError}
        catalogErrorText={catalogErrorText}
        onRetryCatalog={knowledgeBase.refresh}
        detailsLoading={docDetailsLoading}
        detailsFailedCount={docErrors.length}
        onRetryDetails={() => setDocDetailsReload((value) => value + 1)}
        onClose={() => setSearchOpen(false)}
        onOpenResult={openSearchResult}
      />
      <EpicPickerDialog
        open={epicPickerOpen}
        trees={splitTrees}
        selectedId={selectedRowId}
        onSelect={(requirementId) => selectRequirementForStudio(requirementId)}
        onClose={() => setEpicPickerOpen(false)}
      />
    </div>
  );
}

function projectRowsFind(
  projectRequirements: readonly WorkbenchRequirement[] | undefined,
  requirements: readonly WorkbenchRequirement[],
  requirementId: string,
): WorkbenchRequirement | null {
  return (
    projectRequirements?.find((row) => row.id === requirementId) ??
    requirements.find((row) => row.id === requirementId) ??
    null
  );
}

interface CatalogViewState {
  catalog: DocsCatalog | null;
  loading: boolean;
  error: boolean;
  errorText: string;
  onRetry: () => void;
}

interface DocsCategorySidebarProps {
  activeCategory: DocsCategoryId | null;
  counts: Readonly<Record<DocsCategoryId, number>>;
  onSelectCategory: (id: DocsCategoryId) => void;
  onNewConversation: () => void;
  onOpenSearch: () => void;
  onOpenNewCandidate: () => void;
  open: boolean;
  onClose: () => void;
  selectedRequirementId: string | null;
  splitTrees: readonly RequirementSplitNode[];
  splitChildrenLoadState?: Readonly<Record<string, SplitChildrenLoadState>>;
  onSelectRequirement: (requirementId: string) => void;
  onOpenSplitDoc: (docId: string, category: "PRD" | "UED") => void;
  onRequestSplitArtifact: (node: RequirementSplitNode, kind: "prd" | "ued") => void;
  onOpenSplitTrace: (requirementId: string) => void;
  onOpenEpicPicker: () => void;
  onReplayTour: () => void;
}

function DocsCategorySidebar({
  activeCategory,
  counts,
  onSelectCategory,
  onNewConversation,
  onOpenSearch,
  onOpenNewCandidate,
  open,
  onClose,
  selectedRequirementId,
  splitTrees,
  splitChildrenLoadState,
  onSelectRequirement,
  onOpenSplitDoc,
  onRequestSplitArtifact,
  onOpenSplitTrace,
  onOpenEpicPicker,
  onReplayTour,
}: DocsCategorySidebarProps) {
  const scopedSplitTrees = useMemo(
    () => scopeSplitTrees(splitTrees, selectedRequirementId),
    [splitTrees, selectedRequirementId],
  );
  const selectorTrees = useMemo(() => {
    const shownRootIds = new Set(scopedSplitTrees.map((tree) => tree.requirement.id));
    return splitTrees.filter((tree) => !shownRootIds.has(tree.requirement.id));
  }, [splitTrees, scopedSplitTrees]);
  return (
    <aside
      aria-label={DOCS_COPY.shell.sidebarLabel}
      data-category-sidebar
      className={cn(
        "min-h-0 w-60 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-card p-3",
        open ? "fixed inset-y-0 left-0 z-40 flex shadow-xl" : "hidden",
        "min-[1100px]:static min-[1100px]:z-auto min-[1100px]:flex min-[1100px]:shadow-none",
      )}
    >
      <div className="flex items-center justify-between gap-2 min-[1100px]:hidden">
        <span className="text-label font-semibold">{DOCS_COPY.shell.sidebarLabel}</span>
        <Button type="button" size="xs" variant="outline" onClick={onClose}>
          {DOCS_COPY.shell.closeSidebar}
        </Button>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-new-conversation
        onClick={onNewConversation}
        className="justify-center"
      >
        <Plus aria-hidden="true" />
        {DOCS_COPY.shell.newConversation}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-open-search-sidebar
        onClick={onOpenSearch}
        className="justify-center"
      >
        <Search aria-hidden="true" />
        <span className="min-w-0 flex-1 text-left">{DOCS_COPY.shell.quickSearch}</span>
        <span className="shrink-0 font-mono text-caption text-muted-foreground">
          {DOCS_COPY.shell.quickSearchShortcut}
        </span>
      </Button>
      <nav aria-label={DOCS_COPY.shell.categoryNavLabel} className="grid gap-0.5">
        {DOCS_CATEGORY_ENTRIES.map((entry) => {
          const active = activeCategory === entry.id;
          const count = counts[entry.id];
          return (
            <button
              key={entry.id}
              type="button"
              data-category={entry.id}
              aria-pressed={active}
              aria-label={`${entry.label} ${count}`}
              onClick={() => onSelectCategory(entry.id)}
              className={cn(
                "flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5 text-left text-label transition-colors duration-150",
                "hover:bg-muted/40",
                focusRing(),
                "motion-reduce:transition-none",
                active
                  ? "border-primary/40 bg-primary/5 font-medium text-foreground"
                  : "border-transparent bg-background text-muted-foreground",
              )}
            >
              <span className="min-w-0 flex-1 break-words">{entry.label}</span>
              <span
                data-category-count={entry.id}
                className={cn(
                  "inline-flex min-w-5 shrink-0 items-center justify-center rounded-full px-1 text-caption tabular-nums",
                  active ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
                )}
              >
                {count}
              </span>
            </button>
          );
        })}
      </nav>
      {selectorTrees.length > 0 || scopedSplitTrees.length === 0 ? (
        <EpicSelector
          trees={selectorTrees}
          selectedId={selectedRequirementId}
          onSelect={onSelectRequirement}
          onOpenAll={onOpenEpicPicker}
        />
      ) : null}
      <SplitTreeSection
        trees={scopedSplitTrees}
        selectedId={selectedRequirementId}
        onSelect={onSelectRequirement}
        onOpenDoc={onOpenSplitDoc}
        onRequestArtifact={onRequestSplitArtifact}
        onOpenTrace={onOpenSplitTrace}
        childrenLoadState={splitChildrenLoadState}
      />
      <div className="mt-auto grid gap-2 border-t pt-3">
        <TourReplayButton
          onClick={onReplayTour}
          label={DOCS_COPY.guidance.tourReplayCorner}
          ariaLabel={DOCS_COPY.guidance.tourHelpAria}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-action="new-candidate"
          title={DOCS_COPY.shell.newCandidateHint}
          onClick={onOpenNewCandidate}
        >
          <Plus aria-hidden="true" />
          {DOCS_COPY.shell.newCandidateAction}
        </Button>
      </div>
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
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
  onOpenResearchWorkbench: (target: ResearchWorkbenchTarget) => void;
  onOpenStageDoc: (docId: string) => void;
  onOpenKnowledge: (categoryKey?: string | null) => void;
  onOpenEvidenceTab: () => void;
  agentPrompt?: { text: string; nonce: number } | null;
  analysisSelectionHint?: ReactNode;
  epicNode: RequirementSplitNode | null;
  epicChildrenLoadState?: SplitChildrenLoadState;
  onOpenEpicPicker: () => void;
  onSelectRequirement: (requirementId: string) => void;
  onOpenSplitDoc: (docId: string, category: "PRD" | "UED") => void;
  onRequestSplitArtifact: (node: RequirementSplitNode, kind: "prd" | "ued") => void;
  onOpenSplitTrace: (requirementId: string) => void;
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
  onChanged,
  onOpenWorkbench,
  onOpenResearchWorkbench,
  onOpenStageDoc,
  onOpenKnowledge,
  onOpenEvidenceTab,
  agentPrompt,
  analysisSelectionHint,
  epicNode,
  epicChildrenLoadState,
  onOpenEpicPicker,
  onSelectRequirement,
  onOpenSplitDoc,
  onRequestSplitArtifact,
  onOpenSplitTrace,
}: StudioWorkspaceProps) {
  const epicSelected = Boolean(selectedRow && epicNode);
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
        {!hasSelection ? analysisSelectionHint : null}
      </div>
    </div>
  );

  const body = !selectedRow ? (
    emptyState
  ) : (
    <CatalogContent {...catalogState}>
      {(readyCatalog) =>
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
            onOpenResearchWorkbench={onOpenResearchWorkbench}
            onOpenStageDoc={onOpenStageDoc}
            onOpenKnowledge={onOpenKnowledge}
            onOpenEvidenceTab={onOpenEvidenceTab}
            agentPrompt={agentPrompt}
          />
        )
      }
    </CatalogContent>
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
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
              {epicSelected ? (
                <Badge variant="outline" className="shrink-0">
                  {DOCS_COPY.epicSelector.badge}
                </Badge>
              ) : null}
              <p className="break-words">
                {DOCS_COPY.studioWorkMeta(selectedRow.id, selectedRow.status)}
              </p>
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {epicSelected ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-epic-switch
              onClick={onOpenEpicPicker}
            >
              {DOCS_COPY.epicWorkspace.switchEpic}
            </Button>
          ) : null}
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
          {selectedRow ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-open-collab
              onClick={() =>
                onOpenWorkbench(selectedRow.href ?? selectedRow.issueId ?? selectedRow.id)
              }
            >
              {DOCS_COPY.analysisOpenCollab}
            </Button>
          ) : null}
        </div>
      </header>

      {epicSelected && epicNode ? (
        <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0">{body}</div>
          <EpicOutputPanel
            epic={epicNode}
            childrenLoadState={epicChildrenLoadState}
            onSelect={onSelectRequirement}
            onOpenDoc={onOpenSplitDoc}
            onRequestArtifact={onRequestSplitArtifact}
            onOpenTrace={onOpenSplitTrace}
          />
        </div>
      ) : (
        body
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
  onOpenResearch: (categoryKey: string | null, entryId?: string | null) => void;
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
  onOpenResearch,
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
              onOpenResearch={onOpenResearch}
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
  onOpenResearch: (
    kind: "knowledge" | "oq",
    entryId: string,
    categoryKey: string | null,
  ) => void;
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
  onOpenResearch,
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
    <section
      role="region"
      aria-label={DOCS_COPY.shell.contextPanelTitle}
      data-context-panel
      className="flex min-w-0 flex-col gap-4 rounded-xl border bg-muted/20 p-3"
    >
      <h2 className="font-heading text-title-sm font-semibold">
        {DOCS_COPY.shell.contextPanelTitle}
      </h2>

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
            onOpenResearch={onOpenResearch}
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
    </section>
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
  onOpenResearch,
}: {
  catalog: DocsCatalog;
  categoryKey: string | null;
  onSelectCategoryKey: (key: string) => void;
  onOpenResearch: (categoryKey: string | null, entryId?: string | null) => void;
}) {
  const categories = catalog.knowledge;
  const active: DocsKnowledgeCategory | null =
    categories.find((category) => category.key === categoryKey) ?? categories[0] ?? null;
  const questions = useMemo(() => openQuestions(catalog), [catalog]);

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-heading text-title-sm font-semibold">{DOCS_COPY.knowledgeTitle}</h2>
          <p className="mt-1 text-caption text-muted-foreground">{DOCS_COPY.knowledgeHint}</p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-knowledge-open-research
          onClick={() => onOpenResearch(active?.key ?? null, null)}
        >
          {DOCS_COPY.knowledgeOpenResearch}
        </Button>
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
                  onClick={() => onSelectCategoryKey(category.key)}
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
                    data-knowledge-category-research={active.key}
                    onClick={() => onOpenResearch(active.key, null)}
                  >
                    {DOCS_COPY.knowledgeCategoryResearch}
                  </Button>
                </div>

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
                              data-knowledge-research={entry.id}
                              aria-label={`${DOCS_COPY.knowledgeOpenResearch} ${entry.id}`}
                              onClick={() => onOpenResearch(active.key, entry.id)}
                            >
                              {DOCS_COPY.knowledgeOpenResearch}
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
