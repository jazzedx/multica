"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { paths } from "@multica/core/paths";
import { MAX_FILE_SIZE } from "@multica/core/constants/upload";
import { docCommentsOptions, docTreeOptions, useCreateDoc, useUpdateDoc } from "@multica/core/docs";
import { useCreateIssue, useUpdateIssue } from "@multica/core/issues";
import { issueWorkflowListOptions, workflowMiddleKeys } from "@multica/core/issue-workflows";
import { labelListOptions } from "@multica/core/labels/queries";
import { propertyListOptions } from "@multica/core/properties/queries";
import { projectDetailOptions } from "@multica/core/projects/queries";
import type { CreateDocRequest, IssuePriority, IssueProperty, IssuePropertyValues, Project } from "@multica/core/types";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  AtSign,
  Ban,
  BookOpen,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  Clock,
  FileText,
  FolderGit,
  Info,
  LoaderCircle,
  Lock,
  MessageSquare,
  Paperclip,
  Plus,
  Search,
  Workflow,
  X,
} from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@multica/ui/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@multica/ui/components/ui/sheet";
import { Switch } from "@multica/ui/components/ui/switch";
import { cn } from "@multica/ui/lib/utils";
import type { ContractRecord, OmacRequirementContext } from "@multica/custom-omac/model";
import { useOptionalNavigation } from "@multica/views/navigation";
import { useAssistantAgent } from "../assistant-picker";
import { requirementProgress } from "../model";
import {
  REQUIREMENT_SOURCES,
  withSourceTrace,
  requirementPropertyValues,
  resolveRequirementLabels,
  resolveRequirementProperties,
  type RequirementSource,
} from "../../model";
import { RequirementBoard } from "./requirement-board";
import { RequirementDetailPanel, type RequirementConfirmationInput } from "./requirement-detail";
import {
  CONFIRMER_PROPERTY_NAME,
  CONFIRMER_ROLES,
  REQUIREMENT_STATE_PROPERTY_NAME,
  REQUIREMENT_STATES,
  REQUIREMENT_PRIORITIES,
  confirmerOf,
  confirmerOptionId,
  filterRequirements,
  hasRequirementProperties,
  requirementStateOf,
  requirementStateOptionId,
  requirementsLinkedToEntry,
  sectionEditPatch,
  transitionPatch,
  type RequirementFilter,
  type RequirementSectionField,
  type RequirementState,
} from "./requirement-model";
import type { RequirementPrdSource } from "../requirement-context";
import {
  REQUIREMENT_VIEW_PARAMS,
  requirementOriginLabel,
  workbenchSliceLabel,
  workbenchUrl,
  type RequirementViewKey,
  type WorkbenchRequirement,
} from "../workbench-model";
import {
  askWorkbenchAssistant,
  extractKnowledgeDrafts,
  fetchAttachmentExtractedText,
  fetchProjectKnowledgeBase,
  requestConfirmationSheet,
  writeKnowledgeEntry,
  type WorkbenchAssistantRequestContext,
} from "./api";
import {
  GAP_QUESTION_PRIORITY_LABELS,
  GAP_QUESTION_TYPE_LABELS,
  RESEARCH_COPY,
} from "./copy";
import {
  detectResearchDocsBoundIntent,
  researchDocsRedirect,
  type ResearchDocsRedirect,
} from "./routing";
import {
  KNOWLEDGE_ENTRY_STATUSES,
  MAX_AUTO_ATTACHMENT_TEXT_CHARS,
  PRIORITY_OPTIONS,
  RESEARCH_DOMAINS,
  allocateDraftEntriesForMaterials,
  appendSearchableText,
  applyMaterialSelection,
  attachmentMediaKind,
  assistantTraceComment,
  buildDraftConflictDiff,
  buildEntryConflictDiff,
  buildNewGapOpenQuestion,
  buildSuggestedQuestionOpenQuestion,
  buildUpdatedGapOpenQuestion,
  candidateInitialStatus,
  chunkMaterialIds,
  constraintMetaForEntry,
  deriveMaterialName,
  domainEntries,
  domainForCategoryKey,
  entryEvidenceQuote,
  entryReviewState,
  entrySourceCapsule,
  evidenceForEntry,
  filterResearchMaterials,
  flowStepsForEntry,
  hasKnowledgeEntry,
  hasResolvableMaterialAttachment,
  isAutoExtractableAttachment,
  isLockedEntry,
  isMaterialExtracted,
  isPlainTextAttachment,
  isRevisionConflict,
  isOpenQuestion,
  knowledgeLinkedToMaterial,
  matchesResearchFilter,
  materialAttachmentHref,
  materialAttachmentId,
  materialDisplayName,
  materialDocTitle,
  materialHasExtractionSource,
  materialTypeForFile,
  nextKnowledgeId,
  nextMaterialId,
  normalizeMaterialIdList,
  orderEntriesPendingFirst,
  parseMaterialAttachments,
  parseModuleContent,
  parseStoredDraftEntries,
  replaceMaterialSearchableText,
  researchDraftStorageKey,
  researchEntryChangeKind,
  researchFilterCounts,
  serializeDraftEntries,
  researchStats,
  resolveGapQuestionWriteTarget,
  resolveResearchContext,
  ruleTripleForEntry,
  shouldCollapseEntryBody,
  splitIdField,
  suggestedQuestionKey,
  todayISO,
  toggleMaterialSelection,
  type AssistantCitation,
  type DraftKnowledgeEntry,
  type DraftMaterialInput,
  type EntryChangeInfo,
  type EntryConflictDiff,
  type EntryReviewState,
  type GapQuestion,
  type KnowledgeBaseCategory,
  type KnowledgeBaseEntry,
  type KnowledgeBaseMaterial,
  type KnowledgeEntryAction,
  type KnowledgeEntryDraft,
  type MaterialAttachment,
  type ProjectKnowledgeBase,
  type ResearchChangeFilter,
  type ResearchDomain,
  type ResearchDomainKey,
  type ResolvedResearchContext,
  type SuggestedQuestion,
  type WorkbenchAssistantReply,
  type WorkbenchAssistantResult,
} from "./model";
import { useKnowledgeBaseChanges, useProjectKnowledgeBase } from "./use-knowledge-base";
import { requirementSpecDocs, researchDeliverableDocs } from "./deliverable-model";
import { ResearchDeliverablePanel } from "./research-deliverable";
import { ImportProjectResourcesDialog } from "./import-resources-dialog";
import { buildResearchOverview } from "./overview-model";
import { ResearchOverview, type ResearchOverviewZoneOptions } from "./research-overview";
import { GapPanel } from "./gap-panel";
import { RequirementSpecPanel } from "./research-deliverable-spec";
import { ResearchZoneRail } from "./research-zone-rail";
import { KnowledgeDirectory, type KnowledgeViewKey } from "./knowledge-directory";
import { KnowledgeIndex } from "./knowledge-index";
import { KnowledgeLint } from "./knowledge-lint";
import { KnowledgePage } from "./knowledge-page";
import { CanvasHeader, KnowledgeNav, useIsWideKnowledge } from "./knowledge-nav";
import { ReviewQueue } from "./review-queue";
import { ReviewHistory } from "./review-history";
import { ConflictArbitration } from "./conflict-arbitration";
import {
  applyReviewDecision,
  buildAcceptPayload,
  buildArbitrationPayload,
  buildCandidateFacts,
  buildMarkConflictPayload,
  conflictProposals,
  emptyReviewStore,
  mergeCandidateFacts,
  migrateLegacyDrafts,
  parseStoredReviewStore,
  pendingProposalCount,
  pendingProposals,
  researchReviewStorageKey,
  serializeReviewStore,
  type ArbitrationDecisionCode,
  type ProposalProposed,
  type ReviewStore,
} from "./review-model";
import {
  buildBacklinkIndex,
  buildPageCatalog,
  FLOW_STAGES,
  KNOWLEDGE_SECONDARY_TYPES,
  pageState,
  type PageRef,
} from "./knowledge-model";
import {
  groupMaterialsBy,
  isMaterialParseReady,
  parseMaterialMeta,
  splitMaterialParagraphs,
  type MaterialAggregateMode,
  type MaterialParseStatus,
} from "./evidence-model";
import {
  recoverInterruptedMaterials,
  retryMaterialParse,
  runMaterialPipeline,
  supplementMaterialBody,
  type MaterialPipelineIo,
  type PipelineCreateInput,
} from "./evidence-pipeline";
import { uploadAttachmentWithProgress } from "./media-upload";
import { evidenceHref, formatEvidenceRef, parseEvidenceParams, parseEvidenceRef, refFromCitation, resolveEvidenceRef, type EvidenceRef } from "./evidence-references";
import { EvidenceReferenceCard } from "./evidence-reference-card";
import { MaterialParagraphs } from "./material-paragraphs";
import {
  isResearchLayerZone,
  parseResearchZoneFilter,
  researchZoneParam,
  resolveResearchZone,
  type ResearchZoneId,
} from "./zones";

type CanvasView = "cards" | "graph";
type ChangeFilter = ResearchChangeFilter;
/** 仅决定打开投递弹窗时的初始焦点：粘贴文本聚焦正文，上传文件聚焦附件按钮。 */
type DeliverMode = "text" | "file";
type ArbitrateDecisionCode = "adopt_new" | "keep_existing" | "merge_branch";
interface ArbitrateInput {
  decision?: string;
  decisionCode?: ArbitrateDecisionCode;
  entry?: KnowledgeEntryDraft;
}

type MaterialStatusFilter = "all" | "failed" | "parsing" | "importing" | "ready";

/** True while a CJK input method is composing, so Enter / Escape belong to the IME. */
function isImeComposingKey(event: {
  readonly nativeEvent?: { readonly isComposing?: boolean };
  readonly keyCode?: number;
}): boolean {
  return event.nativeEvent?.isComposing === true || event.keyCode === 229;
}

/** Build the pipeline io from the workbench's doc mutations and the api client. */
function createEvidenceIo(options: {
  wsId: string;
  updateDoc: (input: { id: string; baseRevision: number; content: string; title?: string; message: string }) => Promise<unknown>;
  createDoc?: (input: CreateDocRequest) => Promise<{ id?: string; revision?: number }>;
  onProgress?: MaterialPipelineIo["onProgress"];
}): MaterialPipelineIo {
  return {
    uploadFile: async (file, uploadOptions) => {
      const attachment = await uploadAttachmentWithProgress(file, {
        wsId: options.wsId,
        signal: uploadOptions?.signal,
        onProgress: uploadOptions?.onProgress,
      });
      const plainText = isPlainTextAttachment(file.name) ? await readPlainTextFile(file) : "";
      return {
        id: attachment.id,
        name: attachment.name || file.name,
        url: attachment.url,
        ...(plainText ? { text: plainText } : {}),
      };
    },
    extractText: (attachmentId, workspaceId, extractOptions) =>
      fetchAttachmentExtractedText(attachmentId, workspaceId, extractOptions?.signal),
    deleteDoc: async (docId) => {
      const client = api as typeof api & { deleteDoc?: (id: string) => Promise<unknown> };
      if (typeof client.deleteDoc !== "function") throw new Error("deleteDoc unavailable");
      await client.deleteDoc(docId);
    },
    readDoc: async (docId) => {
      const doc = await api.getDoc(docId);
      return { revision: doc.revision, content: doc.content };
    },
    updateDoc: (input) => options.updateDoc(input),
    createDoc: (input) =>
      options.createDoc ? options.createDoc(input) : Promise.reject(new Error("createDoc unavailable")),
    now: () => new Date().toISOString(),
    onProgress: options.onProgress,
  };
}

function materialMatchesStatus(
  material: KnowledgeBaseMaterial,
  filter: MaterialStatusFilter,
): boolean {
  if (filter === "all") return true;
  const status = parseMaterialMeta(material).status;
  if (filter === "failed") return status === "解析失败";
  if (filter === "parsing") return status === "解析中";
  if (filter === "importing") return status === "导入中";
  return status === "已解析";
}

export type ResearchAgentIntent = "auto" | "extract_drafts" | "gap_questions";
export type ResearchAgentTimeouts = Partial<Record<ResearchAgentIntent, number>>;

/**
 * Client-side timeout budget per assistant intent. It is intentionally longer
 * than the server's 5-minute agent-run deadline so a structured server timeout
 * or an upstream failure arrives first, while a hung connection still ends.
 */
export const RESEARCH_AGENT_REQUEST_TIMEOUTS: Record<ResearchAgentIntent, number> = {
  auto: 330_000,
  extract_drafts: 330_000,
  gap_questions: 330_000,
};

function entryToDraft(entry: KnowledgeBaseEntry): KnowledgeEntryDraft {
  return {
    id: entry.id,
    title: entry.title,
    content: entry.content,
    condition: entry.condition,
    action: entry.action,
    exception: entry.exception,
    flowSteps: entry.flowSteps,
    flowException: entry.flowException,
    constraintCategory: entry.constraintCategory,
    constraintImpact: entry.constraintImpact,
    source: entry.source,
    relatedRequirements: [...entry.relatedRequirements],
    status: entry.status || "待确认",
    secondaryType: entry.secondaryType,
    flowStage: entry.flowStage,
    keyPoints: [...(entry.keyPoints ?? [])],
    details: entry.details,
    evidenceRefs: [...(entry.evidenceRefs ?? [])],
    owner: entry.owner,
    updatedAt: entry.updatedAt,
    changeLog: [...(entry.changeLog ?? [])],
  };
}

function reviewStateLabel(state: EntryReviewState): string | null {
  if (state === "conflict") return RESEARCH_COPY.conflictBadge;
  if (state === "added") return RESEARCH_COPY.reviewAdded;
  if (state === "revised") return RESEARCH_COPY.reviewRevised;
  return null;
}

interface EvidenceTarget {
  materialId?: string;
  entryId?: string;
  entryTitle?: string;
  label?: string;
  quote?: string;
  start?: number;
  end?: number;
}

interface CanvasEntry {
  entry: KnowledgeBaseEntry;
  category: KnowledgeBaseCategory;
  domain: ResearchDomain;
}

interface EntryGroup {
  key: string;
  domain: ResearchDomain;
  rows: CanvasEntry[];
}

interface CandidateSeed {
  title: string;
  description: string;
  materials: string[];
  evidenceRefs?: string[];
  knowledge: string[];
}

const CORE_RESEARCH_DOMAINS = RESEARCH_DOMAINS.filter((domain) => domain.key !== "other");
const OTHER_DOMAIN = RESEARCH_DOMAINS.find((domain) => domain.key === "other")!;

const CONFLICT_DOMAIN: ResearchDomain = {
  key: "mod",
  code: "OQ",
  title: RESEARCH_COPY.oqGroupTitle,
  categoryKeys: [],
};

function gapQuestionKey(question: GapQuestion): string {
  return `${question.existingOqId ?? "new"}:${question.title}`;
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function oversizedFileName(files: File[]): string | null {
  return files.find((file) => file.size > MAX_FILE_SIZE)?.name ?? null;
}

async function readPlainTextFile(file: File): Promise<string> {
  if (!isPlainTextAttachment(file.name)) return "";
  try {
    if (typeof file.text === "function") return (await file.text()).trim();
    return await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result.trim() : "");
      reader.onerror = () => resolve("");
      reader.readAsText(file);
    });
  } catch {
    return "";
  }
}

function clipAttachmentText(text: string, remaining: number): string {
  return Array.from(text).slice(0, remaining).join("");
}

/**
 * Reads newly uploaded attachments into 可检索文本: plain-text files in the
 * browser, Office/PDF documents through the server extractor.
 */
async function readStoredAttachmentText(
  attachment: MaterialAttachment,
  wsId: string,
  cache: Map<string, string>,
): Promise<string> {
  if (!isAutoExtractableAttachment(attachment.name)) return "";
  const attachmentId = materialAttachmentId(attachment.url);
  if (!attachmentId) return "";
  const cached = cache.get(attachmentId);
  if (cached !== undefined) return cached;
  let text = "";
  try {
    if (isPlainTextAttachment(attachment.name)) {
      text = (await api.getAttachmentTextContent(attachmentId, { workspaceId: wsId })).text.trim();
    } else {
      text = (await fetchAttachmentExtractedText(attachmentId, wsId)).trim();
    }
  } catch {
    return "";
  }
  cache.set(attachmentId, text);
  return text;
}

async function readStoredAttachmentsText(
  attachments: readonly MaterialAttachment[],
  wsId: string,
  cache: Map<string, string>,
): Promise<string> {
  let remaining = MAX_AUTO_ATTACHMENT_TEXT_CHARS;
  let combined = "";
  for (const attachment of attachments) {
    if (remaining <= 0) break;
    const text = await readStoredAttachmentText(attachment, wsId, cache);
    if (!text) continue;
    const clipped = clipAttachmentText(text, remaining);
    if (!clipped) continue;
    combined = appendSearchableText(combined, clipped);
    remaining -= Array.from(clipped).length;
  }
  return combined;
}

function readStoredPendingDrafts(storageKey: string): DraftKnowledgeEntry[] {
  if (typeof window === "undefined") return [];
  try {
    return parseStoredDraftEntries(window.localStorage.getItem(storageKey));
  } catch {
    return [];
  }
}

function writeStoredPendingDrafts(
  storageKey: string,
  drafts: readonly DraftKnowledgeEntry[],
): void {
  if (typeof window === "undefined") return;
  try {
    if (drafts.length === 0) window.localStorage.removeItem(storageKey);
    else window.localStorage.setItem(storageKey, serializeDraftEntries(drafts));
  } catch {
    // Storage unavailable (private mode/quota): keep drafts in memory.
  }
}

function readStoredReviewStore(storageKey: string): ReviewStore {
  if (typeof window === "undefined") return emptyReviewStore();
  try {
    return parseStoredReviewStore(window.localStorage.getItem(storageKey));
  } catch {
    return emptyReviewStore();
  }
}

function writeStoredReviewStore(storageKey: string, store: ReviewStore): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey, serializeReviewStore(store));
  } catch {
    // Storage unavailable (private mode/quota): keep the queue in memory.
  }
}

/** Current operator display name; falls back to a neutral label when auth is unavailable. */
function reviewActorName(): string {
  try {
    const store = useAuthStore as unknown as {
      getState?: () => { user?: { name?: string | null; email?: string | null } | null };
    };
    const user = store.getState?.()?.user;
    const name = (user?.name ?? user?.email ?? "").trim();
    return name || RESEARCH_COPY.review.actorFallback;
  } catch {
    return RESEARCH_COPY.review.actorFallback;
  }
}

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

const inputClass =
  "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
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

function StatePanel({
  text,
  tone,
  loading,
  action,
  title,
}: {
  text?: string;
  tone?: "destructive";
  loading?: boolean;
  action?: React.ReactNode;
  title?: string;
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
        {title ? <p className="text-title-sm font-semibold text-foreground">{title}</p> : null}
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

function ErrorLine({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

function EntryStatusBadge({
  entry,
  change,
}: {
  entry: KnowledgeBaseEntry;
  change?: EntryChangeInfo | null;
}) {
  if (pageState(entry, change) === "有冲突") {
    return (
      <Badge
        variant="outline"
        data-status-tone="conflict"
        className="border-warning/60 bg-warning/15 text-foreground"
      >
        {RESEARCH_COPY.knowledge.pageState.conflict}
      </Badge>
    );
  }
  const locked = isLockedEntry(entry);
  const deprecated = entry.status === "已废弃";
  const pending = !locked && !deprecated;
  return (
    <Badge
      variant={locked ? "secondary" : "outline"}
      data-status-tone={locked ? "confirmed" : deprecated ? "deprecated" : "pending"}
      className={cn(
        pending && "border-warning/50 bg-warning/10 text-foreground",
        deprecated && "text-muted-foreground",
      )}
    >
      {locked ? RESEARCH_COPY.lockedBadge : entry.status || RESEARCH_COPY.knowledgePendingBadge}
    </Badge>
  );
}

export interface ResearchWorkbenchProps {
  wsId: string;
  slug: string;
  project: Project;
  candidates: readonly WorkbenchRequirement[];
  /** Full project requirement pool; falls back to `candidates` when omitted. */
  projectRequirements?: readonly WorkbenchRequirement[];
  selected: WorkbenchRequirement | null;
  contracts: readonly ContractRecord[];
  prd: RequirementPrdSource | null;
  requirementContext: OmacRequirementContext | null;
  onSelectRequirement: (requirementId: string) => void;
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
  agentTimeouts?: ResearchAgentTimeouts;
}

export function ResearchWorkbench({
  wsId,
  slug,
  project,
  candidates,
  projectRequirements,
  selected,
  contracts,
  onSelectRequirement,
  onChanged,
  onOpenWorkbench,
  agentTimeouts,
}: ResearchWorkbenchProps) {
  const navigation = useOptionalNavigation();
  const knowledgeBase = useProjectKnowledgeBase(wsId, project.id);
  const rawCatalog = knowledgeBase.catalog;
  const [liveMaterialState, setLiveMaterialState] = useState<
    Record<
      string,
      {
        status: MaterialParseStatus;
        progress: number;
        error?: string;
        terminal?: boolean;
        material?: KnowledgeBaseMaterial;
      }
    >
  >({});
  const importTasksRef = useRef(new Map<string, { controller: AbortController }>());
  const [deliverSeedFiles, setDeliverSeedFiles] = useState<File[]>([]);
  useEffect(() => {
    const tasks = importTasksRef.current;
    return () => {
      for (const task of tasks.values()) task.controller.abort();
      tasks.clear();
    };
  }, []);
  useEffect(() => {
    if (!rawCatalog) return;
    setLiveMaterialState((current) => {
      let changed = false;
      const next = { ...current };
      for (const [key, live] of Object.entries(current)) {
        if (!live.terminal) continue;
        const material = rawCatalog.materials.find(
          (item) => item.materialId.trim().toUpperCase() === key,
        );
        if (!material) {
          if (!live.material) {
            delete next[key];
            changed = true;
          }
          continue;
        }
        if (parseMaterialMeta(material).status === live.status) {
          delete next[key];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [rawCatalog]);
  const catalog = useMemo(() => {
    if (!rawCatalog || Object.keys(liveMaterialState).length === 0) return rawCatalog;
    let changed = false;
    const materials = rawCatalog.materials.map((material) => {
      const live = liveMaterialState[material.materialId.trim().toUpperCase()];
      if (!live) return material;
      changed = true;
      const liveMaterial = live.material;
      return {
        ...material,
        ...(liveMaterial
          ? {
              docId: liveMaterial.docId ?? material.docId,
              attachments:
                liveMaterial.attachments.length > 0
                  ? liveMaterial.attachments
                  : material.attachments,
              searchableText: liveMaterial.searchableText || material.searchableText,
            }
          : {}),
        parseStatus: live.status,
        parseProgress: live.progress,
        parseError: live.error ?? "",
      };
    });
    const seen = new Set(materials.map((material) => material.materialId.trim().toUpperCase()));
    for (const [key, live] of Object.entries(liveMaterialState)) {
      if (seen.has(key) || !live.material) continue;
      changed = true;
      materials.push({
        ...live.material,
        parseStatus: live.status,
        parseProgress: live.progress,
        parseError: live.error ?? "",
      });
    }
    return changed ? { ...rawCatalog, materials } : rawCatalog;
  }, [rawCatalog, liveMaterialState]);
  const evidenceUpdateDoc = useUpdateDoc();
  const evidenceCreateDoc = useCreateDoc();
  const [aggregateMode, setAggregateMode] = useState<MaterialAggregateMode>("material");
  const [materialStatusFilter, setMaterialStatusFilter] = useState<MaterialStatusFilter>("all");
  const [focusAnchor, setFocusAnchor] = useState<string | null>(null);
  const evidenceParams = useMemo(
    () => parseEvidenceParams(navigation?.searchParams ?? null),
    [navigation?.searchParams],
  );
  const evidenceRecoveredRef = useRef(new Set<string>());
  const assistant = useAssistantAgent({
    wsId,
    requirementKey: selected?.issueId ?? selected?.id ?? project.id,
    kind: "research_question",
    compact: true,
  });
  const changesState = useKnowledgeBaseChanges(wsId, project.id, Boolean(catalog?.exists));
  const changeEntries = changesState?.entries;
  const entryChanges = useMemo(() => changeEntries ?? {}, [changeEntries]);

  const [activeDomain, setActiveDomain] = useState<ResearchDomainKey | "all">("all");
  const [focusMaterialId, setFocusMaterialId] = useState<string | null>(null);
  const [zone, setZone] = useState<ResearchZoneId>(() =>
    resolveResearchZone({
      zone: navigation?.searchParams.get("zone") ?? null,
      entry: navigation?.searchParams.get("entry") ?? null,
      category: navigation?.searchParams.get("category") ?? null,
    }).zone,
  );
  // The canvas still speaks research / output / deliverable; the zone above
  // decides which of the six areas is on screen.
  const canvasMode: "research" | "output" | "deliverable" =
    zone === "requirements" ? "output" : zone === "deliverables" ? "deliverable" : "research";
  // The evidence/knowledge zones keep the legacy nav tree and the assistant
  // rail; the other zones use a two-column rail + canvas layout.
  const showNavTree = isResearchLayerZone(zone);
  const [view, setView] = useState<CanvasView>("cards");
  const [diffEnabled, setDiffEnabled] = useState(false);
  const [filter, setFilter] = useState<ChangeFilter>("all");
  const [navQuery, setNavQuery] = useState("");
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [knowledgeView, setKnowledgeView] = useState<KnowledgeViewKey>("pages");
  const [detailTab, setDetailTab] = useState<"detail" | "assistant">("assistant");
  const [detailSheetOpen, setDetailSheetOpen] = useState(false);
  const [dirOpen, setDirOpen] = useState(false);
  const isWideKnowledge = useIsWideKnowledge();
  const listScrollRef = useRef<HTMLDivElement>(null);
  const reqViewParam = navigation?.searchParams.get("reqView")?.trim().toLowerCase() || "";
  const [reqView, setReqView] = useState<RequirementViewKey>(() =>
    (REQUIREMENT_VIEW_PARAMS as readonly string[]).includes(reqViewParam)
      ? (reqViewParam as RequirementViewKey)
      : "list",
  );
  const [previewMaterialId, setPreviewMaterialId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<{ category: KnowledgeBaseCategory; entry?: KnowledgeBaseEntry } | null>(null);
  // Quality-panel jumps land keyboard focus on a concrete control: the evidence
  // refs field of the editor, or the arbitration group of a conflicted page.
  const [editorFocusField, setEditorFocusField] = useState<string | null>(null);
  const [focusArbitrateTick, setFocusArbitrateTick] = useState(0);
  useEffect(() => {
    if (!editing || !editorFocusField) return;
    const field = document.getElementById(editorFocusField);
    if (!(field instanceof HTMLElement)) return;
    field.focus();
    setEditorFocusField(null);
  }, [editing, editorFocusField]);
  useEffect(() => {
    if (focusArbitrateTick === 0) return;
    const target = document.querySelector("[data-arbitrate-group] button");
    if (target instanceof HTMLElement) target.focus();
  }, [focusArbitrateTick]);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeSheetDoc, setNoticeSheetDoc] = useState<{
    notice: string;
    docId: string;
    docTitle: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [focusDropTick, setFocusDropTick] = useState(0);
  const [deliverOpen, setDeliverOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [deliverSeedNote, setDeliverSeedNote] = useState("");
  const [deliverMode, setDeliverMode] = useState<DeliverMode>("text");
  const [deliverStatus, setDeliverStatus] = useState<string | null>(null);
  const [delivering, setDelivering] = useState(false);
  useEffect(() => {
    if (!deliverStatus) return;
    const timer = setTimeout(() => setDeliverStatus(null), 5000);
    return () => clearTimeout(timer);
  }, [deliverStatus]);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const deliverTriggerRef = useRef<HTMLElement | null>(null);
  const deliverWasOpenRef = useRef(false);
  const [selectedMaterialIds, setSelectedMaterialIds] = useState<string[]>([]);
  const [referencedMaterialIds, setReferencedMaterialIds] = useState<string[]>([]);
  const [evidenceTarget, setEvidenceTarget] = useState<EvidenceTarget | null>(null);
  const [candidateSeed, setCandidateSeed] = useState<CandidateSeed | null>(null);
  const [extractingMaterialIds, setExtractingMaterialIds] = useState<readonly string[]>([]);
  const extractingMaterialKeysRef = useRef(new Set<string>());
  const extractTasksRef = useRef(
    new Map<string, { controller: AbortController; canceled: boolean; timedOut: boolean }>(),
  );
  const mountedRef = useRef(true);
  const [extractFailure, setExtractFailure] = useState<{
    material: DraftMaterialInput;
    notice: string;
  } | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    const tasks = extractTasksRef.current;
    return () => {
      mountedRef.current = false;
      for (const task of tasks.values()) {
        task.controller.abort();
      }
      tasks.clear();
    };
  }, []);
  const reviewStorageKey = researchReviewStorageKey(wsId, project.id);
  const [reviewKeyState, setReviewKeyState] = useState(reviewStorageKey);
  const [reviewStore, setReviewStore] = useState<ReviewStore>(() => readStoredReviewStore(reviewStorageKey));
  if (reviewKeyState !== reviewStorageKey) {
    setReviewKeyState(reviewStorageKey);
    setReviewStore(readStoredReviewStore(reviewStorageKey));
  }
  const reviewStoreRef = useRef(reviewStore);
  reviewStoreRef.current = reviewStore;
  useEffect(() => {
    writeStoredReviewStore(reviewStorageKey, reviewStore);
  }, [reviewStorageKey, reviewStore]);
  const reviewActor = useMemo(() => reviewActorName(), []);
  const pendingReviewCount = useMemo(() => pendingProposalCount(reviewStore), [reviewStore]);
  const conflictReviewProposals = useMemo(() => conflictProposals(reviewStore), [reviewStore]);
  const conflictReviewCount = conflictReviewProposals.length;
  const reviewPendingProposals = useMemo(() => pendingProposals(reviewStore), [reviewStore]);
  const [historyOpen, setHistoryOpen] = useState(false);

  const extractMaterialKnowledge = async (material: DraftMaterialInput) => {
    const materialId = material.materialId.trim();
    const key = materialId.toUpperCase();
    if (!materialId || extractingMaterialKeysRef.current.has(key)) return;
    const catalogMaterial = catalog?.materials.find(
      (item) => item.materialId.trim().toUpperCase() === key,
    );
    if (catalogMaterial && !isMaterialParseReady(catalogMaterial)) {
      setNotice(RESEARCH_COPY.evidence.notReadyToExtract);
      return;
    }
    if (!materialHasExtractionSource(material)) {
      setNotice(RESEARCH_COPY.materialExtractNoText);
      return;
    }
    setExtractFailure(null);
    extractingMaterialKeysRef.current.add(key);
    setExtractingMaterialIds(Array.from(extractingMaterialKeysRef.current));
    const controller = new AbortController();
    const task = { controller, canceled: false, timedOut: false };
    extractTasksRef.current.set(key, task);
    const timer = setTimeout(() => {
      task.timedOut = true;
      controller.abort();
    }, agentTimeouts?.extract_drafts ?? RESEARCH_AGENT_REQUEST_TIMEOUTS.extract_drafts);
    try {
      const result = await extractKnowledgeDrafts({
        projectId: project.id,
        materialIds: [materialId],
        agentId: assistant.agentId ?? undefined,
        signal: controller.signal,
      });
      if (!mountedRef.current) return;
      if (!result.available) {
        const failureNotice = `${RESEARCH_COPY.materialExtractUnavailable}${result.reason}`;
        setNotice(failureNotice);
        setExtractFailure({ material, notice: failureNotice });
        return;
      }
      if (result.entries.length === 0) {
        setNotice(RESEARCH_COPY.materialExtractEmpty);
        return;
      }
      const fresh = await fetchProjectKnowledgeBase(project.id);
      const now = new Date().toISOString();
      const current = reviewStoreRef.current;
      const decided = new Set(current.decidedFingerprints);
      const built = buildCandidateFacts({
        material,
        drafts: result.entries,
        existing: current.candidates,
        decided,
        startIndex: current.counters.candidate,
        now,
      });
      if (built.facts.length === 0) {
        setNotice(RESEARCH_COPY.review.toastExtractedNone);
        return;
      }
      const nextCandidates = [...current.candidates, ...built.facts];
      const merged = mergeCandidateFacts({
        candidates: nextCandidates,
        catalog: fresh,
        decided,
        existingProposals: current.proposals,
        startIndex: current.counters.proposal,
        now,
      });
      const decidedProposals = current.proposals.filter((proposal) => proposal.status !== "待审核");
      const nextStore: ReviewStore = {
        ...current,
        candidates: nextCandidates,
        proposals: [...merged.proposals, ...decidedProposals],
        counters: { ...current.counters, candidate: built.nextIndex, proposal: merged.nextIndex },
      };
      reviewStoreRef.current = nextStore;
      setReviewStore(nextStore);
      setZone("knowledge");
      setKnowledgeView("review");
      setActiveDomain("all");
      setFilter("all");
      setNavQuery("");
      setSelectedEntryId(null);
      setNotice(
        `${RESEARCH_COPY.review.toastExtracted(built.facts.length, merged.proposals.length)}${
          built.skipped > 0 ? RESEARCH_COPY.review.toastExtractedSkipped(built.skipped) : ""
        }`,
      );
      if (navigation) {
        navigation.push(
          workbenchUrl(slug, "research", {
            project: project.id,
            req: selected?.id ?? null,
            zone: "knowledge",
            knowledgeView: "review",
          }),
        );
      }
    } catch (error) {
      if (!mountedRef.current) return;
      if (task.canceled) {
        setNotice(RESEARCH_COPY.materialExtractCanceled);
        setExtractFailure(null);
        return;
      }
      const failureNotice = task.timedOut
        ? RESEARCH_COPY.materialExtractTimeout
        : `${RESEARCH_COPY.materialExtractFailed}${errorText(error)}`;
      setNotice(failureNotice);
      setExtractFailure({ material, notice: failureNotice });
    } finally {
      clearTimeout(timer);
      extractTasksRef.current.delete(key);
      extractingMaterialKeysRef.current.delete(key);
      if (mountedRef.current) {
        setExtractingMaterialIds(Array.from(extractingMaterialKeysRef.current));
      }
    }
  };
  const cancelMaterialExtraction = (materialId: string) => {
    const key = materialId.trim().toUpperCase();
    const task = extractTasksRef.current.get(key);
    if (!task) return;
    task.canceled = true;
    task.controller.abort();
  };

  const draftStorageKey = researchDraftStorageKey(wsId, project.id);
  const [draftStorageKeyState, setDraftStorageKeyState] = useState(draftStorageKey);
  const [pendingDrafts, setPendingDrafts] = useState<DraftKnowledgeEntry[]>(() =>
    readStoredPendingDrafts(draftStorageKey),
  );
  if (draftStorageKeyState !== draftStorageKey) {
    setDraftStorageKeyState(draftStorageKey);
    setPendingDrafts(readStoredPendingDrafts(draftStorageKey));
  }
  useEffect(() => {
    writeStoredPendingDrafts(draftStorageKey, pendingDrafts);
  }, [draftStorageKey, pendingDrafts]);
  // Legacy `research.drafts` entries (from before the review queue existed)
  // move into the review store once per project, then the old key is cleared.
  const legacyMigrationRef = useRef<string | null>(null);
  useEffect(() => {
    if (!catalog) return;
    const marker = `${draftStorageKey}||${reviewStorageKey}`;
    if (legacyMigrationRef.current === marker) return;
    legacyMigrationRef.current = marker;
    const legacy = readStoredPendingDrafts(draftStorageKey);
    if (legacy.length === 0) return;
    const knownIds = new Set<string>();
    for (const category of catalog.knowledge) {
      for (const entry of category.entries) knownIds.add(entry.id.trim().toUpperCase());
    }
    const pendingLegacy = legacy.filter((draft) => !knownIds.has(draft.id.trim().toUpperCase()));
    if (pendingLegacy.length === 0) return;
    const now = new Date().toISOString();
    const current = reviewStoreRef.current;
    const decided = new Set(current.decidedFingerprints);
    const knownFingerprints = new Set(current.candidates.map((fact) => fact.fingerprint));
    const migrated = migrateLegacyDrafts(pendingLegacy, [], now, current.counters.candidate);
    const freshFacts = migrated.candidates.filter(
      (fact) => !knownFingerprints.has(fact.fingerprint) && !decided.has(fact.fingerprint),
    );
    if (freshFacts.length === 0) {
      setPendingDrafts([]);
      return;
    }
    const nextCandidates = [...current.candidates, ...freshFacts];
    const merged = mergeCandidateFacts({
      candidates: nextCandidates,
      catalog,
      decided,
      existingProposals: current.proposals,
      startIndex: current.counters.proposal,
      now,
    });
    const decidedProposals = current.proposals.filter((proposal) => proposal.status !== "待审核");
    const nextStore: ReviewStore = {
      ...current,
      candidates: nextCandidates,
      proposals: [...merged.proposals, ...decidedProposals],
      counters: { ...current.counters, candidate: migrated.nextIndex, proposal: merged.nextIndex },
    };
    reviewStoreRef.current = nextStore;
    setReviewStore(nextStore);
    setPendingDrafts([]);
    setNotice(RESEARCH_COPY.review.toastLegacyMigrated(freshFacts.length));
  }, [catalog, draftStorageKey, reviewStorageKey]);
  useEffect(() => {
    if (!catalog) return;
    const knownIds = new Set<string>();
    for (const category of catalog.knowledge) {
      for (const entry of category.entries) knownIds.add(entry.id.trim().toUpperCase());
    }
    if (knownIds.size === 0) return;
    setPendingDrafts((current) => {
      const next = current.filter((draft) => !knownIds.has(draft.id.trim().toUpperCase()));
      return next.length === current.length ? current : next;
    });
  }, [catalog]);

  const stats = useMemo(() => researchStats(catalog, entryChanges), [catalog, entryChanges]);
  const propertyDefinitionsQuery = useQuery(propertyListOptions(wsId));
  const propertyDefinitions = useMemo(
    () => (propertyDefinitionsQuery.data ?? []) as IssueProperty[],
    [propertyDefinitionsQuery.data],
  );
  const fullProjectRequirements = projectRequirements ?? candidates;

  // One extra doc-tree read feeds the overview's "最近更新"; it stays off the
  // network unless the overview is on screen.
  const overviewDocTree = useQuery({
    ...docTreeOptions(wsId),
    enabled: Boolean(catalog) && zone === "overview",
  });
  const overview = useMemo(() => {
    const docUpdatedAt: Record<string, string> = {};
    for (const doc of overviewDocTree.data?.docs ?? []) docUpdatedAt[doc.id] = doc.updatedAt;
    return buildResearchOverview({
      catalog,
      changes: entryChanges,
      candidates,
      docUpdatedAt,
      pendingReviewCount,
    });
  }, [catalog, entryChanges, candidates, overviewDocTree.data, pendingReviewCount]);
  const zoneCounts = useMemo(
    () => ({
      materials: catalog?.materials.length ?? 0,
      knowledge: overview.knowledgeCount,
      requirements: candidates.length,
      deliverables:
        requirementSpecDocs(catalog).length + researchDeliverableDocs(catalog).length,
    }),
    [catalog, overview.knowledgeCount, candidates.length],
  );
  const canvasEntries = useMemo<CanvasEntry[]>(() => {
    if (!catalog) return [];
    const result: CanvasEntry[] = [];
    for (const domain of CORE_RESEARCH_DOMAINS) {
      for (const row of domainEntries(catalog, domain.key)) {
        result.push({ entry: row.entry, category: row.category, domain });
      }
    }
    return result;
  }, [catalog]);

  const otherRows = useMemo<CanvasEntry[]>(() => {
    if (!catalog) return [];
    return domainEntries(catalog, "other").map((row) => ({
      entry: row.entry,
      category: row.category,
      domain: OTHER_DOMAIN,
    }));
  }, [catalog]);

  const openQuestionRows = useMemo<CanvasEntry[]>(() => {
    if (!catalog) return [];
    const category = catalog.knowledge.find((item) => item.prefix.toUpperCase() === "OQ");
    if (!category) return [];
    return category.entries.map((entry) => ({
      entry,
      category,
      domain: RESEARCH_DOMAINS[2]!,
    }));
  }, [catalog]);

  const allEntryIds = useMemo(
    () => [...canvasEntries, ...otherRows].map((row) => row.entry.id),
    [canvasEntries, otherRows],
  );
  const hasAnyEntries = canvasEntries.length > 0 || otherRows.length > 0;

  const selectedRow = useMemo(
    () => [...canvasEntries, ...otherRows].find((row) => row.entry.id === selectedEntryId) ?? null,
    [canvasEntries, otherRows, selectedEntryId],
  );

  const matchesQuery = (entry: KnowledgeBaseEntry, category: KnowledgeBaseCategory, query: string) =>
    !query ||
    [entry.id, entry.title, entry.content, entry.source, category.title].join(" ").toLowerCase().includes(query);

  const matchesFilter = (entry: KnowledgeBaseEntry) =>
    matchesResearchFilter(entry, entryChanges[entry.id] ?? null, filter);

  const query = navQuery.trim().toLowerCase();

  // The scoped set reflects navigation (domain / focused material / search)
  // but not the change-filter. Both the visible cards and the per-filter
  // capsule counts derive from it, so selecting a filter never shifts counts.
  const scopedRows = useMemo(() => {
    let rows: CanvasEntry[];
    if (activeDomain === "other") {
      rows = otherRows;
    } else if (activeDomain === "all") {
      rows = focusMaterialId ? canvasEntries : [...canvasEntries, ...otherRows];
    } else {
      rows = canvasEntries.filter((row) => row.domain.key === activeDomain);
    }
    if (focusMaterialId) {
      rows = rows.filter(
        (row) =>
          row.entry.sourceMaterialIds.includes(focusMaterialId) ||
          row.entry.source.includes(focusMaterialId),
      );
    }
    return rows.filter((row) => matchesQuery(row.entry, row.category, query));
  }, [canvasEntries, otherRows, activeDomain, focusMaterialId, query]);

  const scopedConflictRows = useMemo(
    () => openQuestionRows.filter((row) => matchesQuery(row.entry, row.category, query)),
    [openQuestionRows, query],
  );

  const visibleRows = useMemo(
    () => scopedRows.filter((row) => matchesFilter(row.entry)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scopedRows, filter, entryChanges],
  );

  const conflictRows = useMemo(
    () => scopedConflictRows.filter((row) => matchesFilter(row.entry)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scopedConflictRows, filter, entryChanges],
  );

  // Open questions are a global list: they only render alongside the full
  // canvas (no domain or material focus), so the filter counts below must use
  // the exact same scope or a capsule can advertise rows that never render.
  const groups = useMemo<EntryGroup[]>(() => {
    const result: EntryGroup[] = CORE_RESEARCH_DOMAINS.map((domain) => ({
      key: domain.key,
      domain,
      rows: orderEntriesPendingFirst(
        visibleRows.filter((row) => row.domain.key === domain.key),
      ),
    })).filter((group) => group.rows.length > 0);
    if (activeDomain === "other") {
      const rows = orderEntriesPendingFirst(
        visibleRows.filter((row) => row.domain.key === "other"),
      );
      if (rows.length > 0) result.push({ key: "other", domain: OTHER_DOMAIN, rows });
    }
    if (conflictRows.length > 0 && activeDomain === "all" && !focusMaterialId) {
      result.push({
        key: "conflict",
        domain: CONFLICT_DOMAIN,
        rows: orderEntriesPendingFirst(conflictRows),
      });
    }
    return result;
  }, [visibleRows, conflictRows, activeDomain, focusMaterialId]);

  const scopedEntries = useMemo(
    () => scopedRows.map((row) => row.entry),
    [scopedRows],
  );
  const changedCount = useMemo(
    () =>
      scopedEntries.filter((entry) =>
        ["added", "revised", "conflict"].includes(researchEntryChangeKind(entry, entryChanges[entry.id])),
      ).length,
    [scopedEntries, entryChanges],
  );
  const filterCounts = useMemo(
    () => researchFilterCounts(scopedEntries, entryChanges),
    [scopedEntries, entryChanges],
  );

  const focusMaterial = useMemo(
    () => catalog?.materials.find((material) => material.materialId === focusMaterialId) ?? null,
    [catalog, focusMaterialId],
  );

  const goDocsAnalysis = (requirementId?: string | null) => {
    if (!navigation) return;
    navigation.push(workbenchUrl(slug, "docs", { project: project.id, req: requirementId ?? null }));
  };

  const locateEntryDoc = async (category: KnowledgeBaseCategory, entryId: string) => {
    for (const summary of category.documents) {
      const doc = await api.getDoc(summary.id);
      if (hasKnowledgeEntry(doc.content, entryId)) return doc;
    }
    const first = category.documents[0];
    if (!first) throw new Error(RESEARCH_COPY.knowledgeEntryDocMissing);
    return api.getDoc(first.id);
  };

  const writeEntry = async (
    category: KnowledgeBaseCategory,
    draft: KnowledgeEntryDraft,
    message: string,
    confirmOverwrite = false,
  ) => {
    const target = await locateEntryDoc(category, draft.id);
    await writeKnowledgeEntry({
      projectId: project.id,
      categoryKey: category.key,
      docId: target.id,
      baseRevision: target.revision,
      action: "upsert",
      entry: draft,
      ...(confirmOverwrite ? { confirmOverwrite: true } : {}),
      message,
    });
    knowledgeBase.refresh();
  };

  const writeEntryAction = async (
    category: KnowledgeBaseCategory,
    entryId: string,
    action: KnowledgeEntryAction,
    message: string,
    extra: {
      decision?: string;
      decisionCode?: ArbitrateDecisionCode;
      entry?: KnowledgeEntryDraft;
    } = {},
  ) => {
    const target = await locateEntryDoc(category, entryId);
    await writeKnowledgeEntry({
      projectId: project.id,
      categoryKey: category.key,
      docId: target.id,
      baseRevision: target.revision,
      action,
      entryId,
      ...(extra.decision !== undefined ? { decision: extra.decision } : {}),
      ...(extra.decisionCode !== undefined ? { decisionCode: extra.decisionCode } : {}),
      ...(extra.entry !== undefined ? { entry: extra.entry } : {}),
      message,
    });
    knowledgeBase.refresh();
  };

  const saveEntry = async (draft: KnowledgeEntryDraft) => {
    if (!editing || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await writeEntry(
        editing.category,
        draft,
        `${editing.entry ? "编辑" : "新增"}调研资产 ${draft.id}`,
        editing.entry ? isLockedEntry(editing.entry) : false,
      );
      setNotice(RESEARCH_COPY.entrySaved(draft.id));
      setSelectedEntryId(draft.id);
      setEditing(null);
    } catch (error) {
      setNotice(`${RESEARCH_COPY.entrySaveFailed}${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const toggleLock = async (row: CanvasEntry) => {
    if (busy) return;
    const locked = isLockedEntry(row.entry);
    setBusy(true);
    try {
      await writeEntryAction(
        row.category,
        row.entry.id,
        locked ? "unconfirm" : "confirm",
        `${locked ? "解除锁定" : "锁定资产"} ${row.entry.id}`,
      );
      setNotice(`${locked ? RESEARCH_COPY.unlockAction : RESEARCH_COPY.lockedBadge} ${row.entry.id}`);
    } catch (error) {
      setNotice(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const arbitrate = async (row: CanvasEntry, input: string | ArbitrateInput) => {
    if (busy) return;
    const spec: ArbitrateInput = typeof input === "string" ? { decision: input } : input;
    const decision =
      spec.decision ??
      (spec.decisionCode === "adopt_new"
        ? RESEARCH_COPY.conflictAdoptNew
        : spec.decisionCode === "keep_existing"
          ? RESEARCH_COPY.conflictKeepExisting
          : RESEARCH_COPY.conflictMerge);
    setBusy(true);
    try {
      await writeEntryAction(
        row.category,
        row.entry.id,
        "arbitrate",
        `裁决冲突 ${row.entry.id}：${decision}`,
        {
          decision,
          decisionCode: spec.decisionCode,
          entry: spec.entry,
        },
      );
      setNotice(`${RESEARCH_COPY.conflictResolved}${decision}`);
    } catch (error) {
      setNotice(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const ignoreEntry = async (row: CanvasEntry) => {
    if (busy) return;
    setBusy(true);
    try {
      await writeEntryAction(
        row.category,
        row.entry.id,
        "deprecate",
        `忽略调研资产 ${row.entry.id}`,
      );
      setNotice(RESEARCH_COPY.cardIgnored(row.entry.id));
    } catch (error) {
      setNotice(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const exportSheet = async () => {
    if (!catalog || busy || !hasAnyEntries) return;
    setBusy(true);
    try {
      const result = await requestConfirmationSheet(project.id, false);
      const message = RESEARCH_COPY.exportSheetReady(result.docTitle);
      setNotice(message);
      setNoticeSheetDoc(
        result.docId ? { notice: message, docId: result.docId, docTitle: result.docTitle } : null,
      );
      knowledgeBase.refresh();
    } catch (error) {
      setNoticeSheetDoc(null);
      setNotice(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const lockAndPush = async () => {
    if (!catalog || busy || stats.locked === 0) return;
    setBusy(true);
    try {
      const result = await requestConfirmationSheet(project.id, true);
      const message = RESEARCH_COPY.lockAndPushDone(result.entryCount || stats.locked, result.docTitle);
      setNotice(message);
      setNoticeSheetDoc(
        result.docId ? { notice: message, docId: result.docId, docTitle: result.docTitle } : null,
      );
      knowledgeBase.refresh();
    } catch (error) {
      setNoticeSheetDoc(null);
      setNotice(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const startMaterialImport = (input: PipelineCreateInput) => {
    const key = input.materialId.trim().toUpperCase();
    const previous = importTasksRef.current.get(key);
    if (previous) previous.controller.abort();
    const controller = new AbortController();
    importTasksRef.current.set(key, { controller });
    setDelivering(true);
    const placeholder: KnowledgeBaseMaterial = {
      docId: null,
      docTitle: materialDocTitle(input.materialId, input.name),
      revision: null,
      materialId: input.materialId,
      name: input.name,
      materialType: input.materialType,
      source: input.source,
      collectedAt: input.collectedAt,
      relatedRequirements: input.relatedRequirements ?? [],
      status: "待处理",
      sourceDocIds: [],
      searchableText: input.note,
      attachments: [],
      issues: [],
      extracted: false,
      extractedEntryIds: [],
      parseStatus: "导入中",
      parseProgress: 0,
      parseError: "",
      originalSource: "导入",
      ...(input.fallbackSpeaker ? { speaker: input.fallbackSpeaker } : {}),
    };
    setLiveMaterialState((current) => ({
      ...current,
      [key]: { status: "导入中", progress: 0, material: placeholder },
    }));
    const baseIo = createEvidenceIo({
      wsId: input.wsId,
      updateDoc: (docInput) => evidenceUpdateDoc.mutateAsync(docInput),
      createDoc: (docInput) => evidenceCreateDoc.mutateAsync(docInput),
      onProgress: (_materialId, status, progress, error) => {
        setLiveMaterialState((current) => {
          const previousState = current[key];
          return {
            ...current,
            [key]: {
              ...(previousState ?? { status, progress }),
              status,
              progress,
              error: error ?? "",
            },
          };
        });
      },
    });
    const io: MaterialPipelineIo = {
      ...baseIo,
      createDoc: async (docInput) => {
        const created = await baseIo.createDoc(docInput);
        if (created?.id) {
          setLiveMaterialState((current) => {
            const previousState = current[key];
            const previousMaterial = previousState?.material;
            if (!previousState || !previousMaterial) return current;
            return {
              ...current,
              [key]: {
                ...previousState,
                material: { ...previousMaterial, docId: created.id ?? previousMaterial.docId },
              },
            };
          });
        }
        return created;
      },
      uploadFile: async (file, options) => {
        const attachment = await baseIo.uploadFile(file, options);
        setLiveMaterialState((current) => {
          const previousState = current[key];
          const previousMaterial = previousState?.material;
          if (!previousState || !previousMaterial) return current;
          const attachments = previousMaterial.attachments.some(
            (item) => item.name === attachment.name && item.url === attachment.url,
          )
            ? previousMaterial.attachments
            : [...previousMaterial.attachments, { name: attachment.name, url: attachment.url }];
          return {
            ...current,
            [key]: {
              ...previousState,
              material: { ...previousMaterial, attachments },
            },
          };
        });
        return attachment;
      },
    };
    void runMaterialPipeline(io, input, { signal: controller.signal })
      .then((result) => {
        if (importTasksRef.current.get(key)?.controller === controller) {
          importTasksRef.current.delete(key);
        }
        if (importTasksRef.current.size === 0) setDelivering(false);
        if (result.docId === null) {
          setLiveMaterialState((current) => {
            if (!(key in current)) return current;
            const next = { ...current };
            delete next[key];
            return next;
          });
        } else {
          setLiveMaterialState((current) => {
            const previousState = current[key];
            const previousMaterial = previousState?.material;
            return {
              ...current,
              [key]: {
                ...(previousState ?? { status: result.status, progress: result.progress }),
                status: result.status,
                progress: result.progress,
                error: result.error,
                terminal: true,
                ...(previousMaterial
                  ? {
                      material: {
                        ...previousMaterial,
                        docId: result.docId ?? previousMaterial.docId,
                        searchableText: result.text || previousMaterial.searchableText,
                      },
                    }
                  : {}),
              },
            };
          });
        }
        knowledgeBase.refresh();
        if (result.canceled) return;
        if (result.docId === null) {
          setDeliverStatus(`${RESEARCH_COPY.dropFailed}${result.error}`);
          return;
        }
        handleMaterialCreated(result.materialId);
        setDeliverStatus(
          result.status === "已解析" && result.text
            ? RESEARCH_COPY.dropDone(result.materialId)
            : RESEARCH_COPY.dropDoneNeedsText(result.materialId),
        );
        if (result.status === "已解析" && result.text) {
          void extractMaterialKnowledge({
            materialId: result.materialId,
            searchableText: result.text,
            relatedRequirements: [],
          });
        }
      })
      .catch((error) => {
        if (importTasksRef.current.get(key)?.controller === controller) {
          importTasksRef.current.delete(key);
        }
        if (importTasksRef.current.size === 0) setDelivering(false);
        setLiveMaterialState((current) => {
          if (!(key in current)) return current;
          const next = { ...current };
          delete next[key];
          return next;
        });
        knowledgeBase.refresh();
        setDeliverStatus(`${RESEARCH_COPY.dropFailed}${errorText(error)}`);
      });
  };

  const cancelMaterialImport = (materialId: string) => {
    const key = materialId.trim().toUpperCase();
    importTasksRef.current.get(key)?.controller.abort();
  };

  const resetLiveMaterialState = (materialId: string) => {
    const key = materialId.trim().toUpperCase();
    setLiveMaterialState((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const handleFilesDropped = (files: File[]) => {
    if (files.length === 0) return;
    if (!deliverOpen) {
      deliverTriggerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setDeliverMode("file");
      setDeliverSeedNote("");
      setDeliverOpen(true);
      setFocusDropTick((tick) => tick + 1);
    }
    setDeliverSeedFiles(files);
  };

  const openDeliver = (mode: DeliverMode = "text", trigger?: HTMLElement | null, seedNote = "") => {
    if (deliverOpen) {
      if (trigger) deliverTriggerRef.current = trigger;
      setDeliverOpen(false);
      return;
    }
    deliverTriggerRef.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setDeliverMode(mode === "file" ? "file" : "text");
    setDeliverSeedNote(seedNote);
    setDeliverOpen(true);
    setFocusDropTick((tick) => tick + 1);
  };

  useEffect(() => {
    if (deliverWasOpenRef.current && !deliverOpen) {
      const trigger = deliverTriggerRef.current;
      if (trigger && document.contains(trigger)) trigger.focus();
    }
    deliverWasOpenRef.current = deliverOpen;
  }, [deliverOpen]);

  const toggleMaterialSelected = (materialId: string, selected: boolean) => {
    setSelectedMaterialIds((current) => toggleMaterialSelection(current, materialId, selected));
  };

  const selectMaterials = (materialIds: readonly string[], selected: boolean) => {
    setSelectedMaterialIds((current) => applyMaterialSelection(current, materialIds, selected));
  };

  const removeContextMaterial = (materialId: string) => {
    const wanted = materialId.trim().toUpperCase();
    const same = (id: string) => id.trim().toUpperCase() === wanted;
    setSelectedMaterialIds((current) => current.filter((id) => !same(id)));
    setReferencedMaterialIds((current) => current.filter((id) => !same(id)));
    if (focusMaterialId && same(focusMaterialId)) setFocusMaterialId(null);
    const material = catalog?.materials.find((item) => same(item.materialId));
    if (material?.docId && material.docId === previewMaterialId) setPreviewMaterialId(null);
  };

  const addContextMaterial = (materialId: string) => {
    const normalized = materialId.trim().toUpperCase();
    if (!normalized) return;
    if (selectedMaterialIds.some((id) => id.trim().toUpperCase() === normalized)) return;
    setReferencedMaterialIds((current) => normalizeMaterialIdList([...current, normalized]));
  };

  const openEvidenceMaterial = (materialId: string, options: { quote?: string; start?: number; end?: number; label?: string } = {}) => {
    const normalized = materialId.trim().toUpperCase();
    const material = catalog?.materials.find((item) => item.materialId.trim().toUpperCase() === normalized);
    setEvidenceTarget({
      materialId: normalized,
      label: options.label ?? material?.materialId ?? normalized,
      quote: options.quote,
      start: options.start,
      end: options.end,
    });
  };

  const openEvidenceEntry = (entry: KnowledgeBaseEntry) => {
    const match = entryEvidenceQuote(catalog, entry);
    setEvidenceTarget({
      entryId: entry.id,
      entryTitle: entry.title,
      label: entry.id,
      materialId: match?.materialId,
      quote: match?.quote,
    });
  };

  const resolvedContext = useMemo(
    () =>
      resolveResearchContext({
        selectedMaterialIds,
        referencedMaterialIds,
        previewMaterialId: focusMaterial?.materialId ?? null,
      }),
    [selectedMaterialIds, referencedMaterialIds, focusMaterial],
  );

  const selectConflicts = () => {
    setZone("knowledge");
    setFilter("conflict");
    setActiveDomain("all");
    setFocusMaterialId(null);
    setSelectedEntryId(null);
  };

  const selectOutput = () => {
    setZone("requirements");
    setFocusMaterialId(null);
    setFilter("all");
  };

  const selectDeliverable = () => {
    setZone("deliverables");
    setFocusMaterialId(null);
    setFilter("all");
    setSelectedEntryId(null);
  };

  const confirmedRequirementIds = useMemo(
    () =>
      fullProjectRequirements
        .filter((requirement) => {
          const state = requirementStateOf(requirement, propertyDefinitions);
          return state === "已确认" || state === "已排期";
        })
        .map((requirement) => requirement.id.trim())
        .filter(Boolean),
    [fullProjectRequirements, propertyDefinitions],
  );

  const openDocsForRequirementSpec = (requirementIds: readonly string[]) => {
    if (!navigation || requirementIds.length === 0) return;
    navigation.push(
      workbenchUrl(slug, "docs", {
        project: project.id,
        req: requirementIds[0] ?? null,
        scenario: "prd",
        reqs: requirementIds.join(","),
      }),
    );
  };

  const openRequirementDoc = (firstRequirementId: string | null) => {
    if (!navigation) return;
    navigation.push(
      workbenchUrl(slug, "docs", {
        project: project.id,
        req: firstRequirementId,
        scenario: "prd",
      }),
    );
  };

  const selectMaterial = (material: KnowledgeBaseMaterial) => {
    setZone((current) =>
      current === "knowledge" || current === "materials" ? current : "materials",
    );
    setFocusMaterialId(material.materialId);
    setActiveDomain("all");
    setView("cards");
    setFilter("all");
    setSelectedEntryId(null);
    setPreviewMaterialId(material.docId ?? previewMaterialId);
  };

  const selectDomain = (key: ResearchDomainKey | "all") => {
    setZone("knowledge");
    setActiveDomain(key);
    setFocusMaterialId(null);
    setSelectedEntryId(null);
    setFilter("all");
  };

  const selectEntry = (row: CanvasEntry) => {
    setSelectedEntryId(row.entry.id);
    const evidence = catalog ? evidenceForEntry(catalog, row.entry) : [];
    setPreviewMaterialId(evidence[0]?.docId ?? null);
  };

  const selectEntryById = (entryId: string) => {
    const row = [...canvasEntries, ...otherRows].find((item) => item.entry.id === entryId);
    if (row) selectEntry(row);
  };

  const locateEntry = (entryId: string) => {
    const wanted = entryId.trim().toUpperCase();
    const row = [...canvasEntries, ...otherRows].find(
      (item) => item.entry.id.trim().toUpperCase() === wanted,
    );
    setZone("knowledge");
    setView("cards");
    setActiveDomain("all");
    setFocusMaterialId(null);
    setFilter("all");
    setNavQuery("");
    setSelectedEntryId(row?.entry.id ?? entryId.trim());
    if (row) {
      const evidence = catalog ? evidenceForEntry(catalog, row.entry) : [];
      setPreviewMaterialId(evidence[0]?.docId ?? null);
    }
  };

  const knowledgePages = useMemo<PageRef[]>(
    () => (catalog ? buildPageCatalog(catalog) : []),
    [catalog],
  );
  const knowledgeBacklinks = useMemo(
    () => buildBacklinkIndex(knowledgePages),
    [knowledgePages],
  );
  const selectedKnowledgePage =
    selectedEntryId && zone === "knowledge"
      ? knowledgePages.find((page) => page.id === selectedEntryId) ?? null
      : null;
  const selectedKnowledgePageId = selectedKnowledgePage?.id ?? null;
  useEffect(() => {
    if (!selectedKnowledgePageId) return;
    setDetailTab("detail");
    if (!isWideKnowledge) setDetailSheetOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKnowledgePageId]);
  useEffect(() => {
    if (isWideKnowledge) {
      setDirOpen(false);
      setDetailSheetOpen(false);
    }
  }, [isWideKnowledge]);
  useEffect(() => {
    const el = listScrollRef.current;
    if (el) el.scrollTop = 0;
  }, [filter, activeDomain, navQuery, knowledgeView]);
  const conflictEntryId = (selectedEntryId ?? "").trim().toUpperCase();
  const conflictProposal = knowledgeView === "conflict"
    ? conflictReviewProposals.find(
        (proposal) => (proposal.target.entryId ?? "").toUpperCase() === conflictEntryId,
      ) ?? null
    : null;
  const conflictPage =
    knowledgeView === "conflict" && conflictEntryId
      ? knowledgePages.find((page) => page.id === conflictEntryId) ?? null
      : null;
  const selectKnowledgePage = (entryId: string) => {
    const page = knowledgePages.find((item) => item.id === entryId);
    if (!page) return;
    setZone("knowledge");
    setKnowledgeView("pages");
    setFocusMaterialId(null);
    setFilter("all");
    setNavQuery("");
    setActiveDomain("all");
    setSelectedEntryId(page.id);
    setCollapsed((prev) => ({ ...prev, [page.categoryKey]: false }));
    lastLocateRef.current = "||knowledge||";
    if (navigation) {
      navigation.push(
        workbenchUrl(slug, "research", {
          project: project.id,
          req: selected?.id ?? null,
          zone: "knowledge",
          page: page.id,
        }),
      );
    }
  };
  const switchKnowledgeView = (next: KnowledgeViewKey) => {
    setZone("knowledge");
    setKnowledgeView(next);
    lastLocateRef.current = `||knowledge|${next === "pages" ? "" : next}`;
    if (navigation) {
      navigation.push(
        workbenchUrl(slug, "research", {
          project: project.id,
          req: selected?.id ?? null,
          zone: "knowledge",
          page:
            next === "pages"
              ? selectedKnowledgePage?.id ?? null
              : next === "conflict"
                ? selectedEntryId ?? null
                : null,
          knowledgeView: next === "pages" ? null : next,
        }),
      );
    }
  };
  const knowledgePageAction = async (
    page: PageRef,
    action: "confirm" | "unconfirm" | "deprecate",
  ) => {
    if (busy) return;
    const category = catalog?.knowledge.find((item) => item.key === page.categoryKey);
    if (!category) return;
    setBusy(true);
    try {
      await writeEntryAction(
        category,
        page.id,
        action,
        `${action === "confirm" ? "确认知识页" : action === "unconfirm" ? "解除确认知识页" : "废弃知识页"} ${page.id}`,
      );
      setNotice(`${RESEARCH_COPY.knowledge[action === "confirm" ? "confirm" : action === "unconfirm" ? "unconfirm" : "deprecate"]} ${page.id}`);
    } catch (error) {
      setNotice(`${RESEARCH_COPY.knowledge.actionFailed}${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  };
  const reviewTargetDoc = async (
    category: KnowledgeBaseCategory,
    entryId?: string,
  ): Promise<{ id: string; revision: number }> => {
    if (entryId) {
      const doc = await locateEntryDoc(category, entryId);
      return { id: doc.id, revision: doc.revision };
    }
    const first = category.documents[0];
    if (!first) throw new Error(RESEARCH_COPY.knowledgeEntryDocMissing);
    const doc = await api.getDoc(first.id);
    return { id: doc.id, revision: doc.revision };
  };

  const commitReviewDecision = (next: ReviewStore) => {
    reviewStoreRef.current = next;
    setReviewStore(next);
  };

  const acceptProposal = async (proposalId: string, edited?: Partial<ProposalProposed>) => {
    if (busy || !catalog) return;
    const store = reviewStoreRef.current;
    const proposal = store.proposals.find((item) => item.id === proposalId);
    if (!proposal || proposal.kind === "conflict") return;
    const category = catalog.knowledge.find((item) => item.key === proposal.target.categoryKey);
    if (!category) return;
    setBusy(true);
    setNotice(null);
    try {
      const doc = await reviewTargetDoc(category, proposal.target.entryId);
      const currentEntry = proposal.target.entryId
        ? category.entries.find(
            (entry) => entry.id.toUpperCase() === (proposal.target.entryId ?? "").toUpperCase(),
          )
        : undefined;
      const now = new Date().toISOString();
      const payload = buildAcceptPayload(proposal, {
        actor: reviewActor,
        now,
        existingIds: allEntryIds,
        materials: catalog.materials,
        confirmOverwrite: proposal.requiresReconfirm,
        edited,
        baseRevision: doc.revision,
        catalog,
        currentEntry,
      });
      await writeKnowledgeEntry({
        projectId: project.id,
        categoryKey: payload.categoryKey,
        docId: payload.docId ?? doc.id,
        baseRevision: payload.baseRevision,
        action: "upsert",
        entry: payload.entry,
        ...(payload.confirmOverwrite ? { confirmOverwrite: true } : {}),
        message: `审核${edited ? "修改并" : ""}接受建议 ${proposal.id}`,
      });
      commitReviewDecision(
        applyReviewDecision(store, {
          proposalId,
          action: edited ? "modified" : "accepted",
          actor: reviewActor,
          at: now,
          note: edited ? "修改后接受" : "",
          entryId: payload.entry.id,
        }),
      );
      setNotice(
        edited
          ? RESEARCH_COPY.review.toastModified(proposal.id)
          : RESEARCH_COPY.review.toastAccepted(proposal.id),
      );
      knowledgeBase.refresh();
    } catch (error) {
      const conflict = isRevisionConflict(error);
      setNotice(
        `${RESEARCH_COPY.review.writeFailed}${conflict ? RESEARCH_COPY.review.refreshRetry : errorText(error)}`,
      );
      if (conflict) knowledgeBase.refresh();
    } finally {
      setBusy(false);
    }
  };

  const rejectProposal = (proposalId: string, note: string) => {
    const store = reviewStoreRef.current;
    if (!store.proposals.some((item) => item.id === proposalId)) return;
    commitReviewDecision(
      applyReviewDecision(store, {
        proposalId,
        action: "rejected",
        actor: reviewActor,
        at: new Date().toISOString(),
        note,
      }),
    );
    setNotice(RESEARCH_COPY.review.toastRejected(proposalId));
  };

  const markProposalConflict = async (proposalId: string, note: string) => {
    if (busy || !catalog) return;
    const store = reviewStoreRef.current;
    const proposal = store.proposals.find((item) => item.id === proposalId);
    if (!proposal) return;
    const category = catalog.knowledge.find((item) => item.key === proposal.target.categoryKey);
    const entry = category?.entries.find(
      (item) => item.id.toUpperCase() === (proposal.target.entryId ?? "").toUpperCase(),
    );
    if (!category || !entry) return;
    setBusy(true);
    setNotice(null);
    try {
      const doc = await locateEntryDoc(category, entry.id);
      const payload = buildMarkConflictPayload(proposal, entry, { baseRevision: doc.revision, note });
      await writeKnowledgeEntry({
        projectId: project.id,
        categoryKey: payload.categoryKey,
        docId: doc.id,
        baseRevision: payload.baseRevision,
        action: payload.action,
        entryId: payload.entryId,
        decision: payload.decision,
        message: `标记冲突 ${entry.id}`,
      });
      commitReviewDecision(
        applyReviewDecision(store, {
          proposalId,
          action: "marked_conflict",
          actor: reviewActor,
          at: new Date().toISOString(),
          note,
          entryId: entry.id,
        }),
      );
      setNotice(RESEARCH_COPY.review.toastMarkedConflict(entry.id));
      knowledgeBase.refresh();
    } catch (error) {
      const conflict = isRevisionConflict(error);
      setNotice(
        `${RESEARCH_COPY.review.writeFailed}${conflict ? RESEARCH_COPY.review.refreshRetry : errorText(error)}`,
      );
      if (conflict) knowledgeBase.refresh();
    } finally {
      setBusy(false);
    }
  };

  const arbitrateConflict = async (
    proposalId: string,
    input: { code: ArbitrationDecisionCode; note: string; branchText?: string },
  ) => {
    if (busy || !catalog) return;
    const store = reviewStoreRef.current;
    const proposal = store.proposals.find((item) => item.id === proposalId);
    if (!proposal) return;
    const category = catalog.knowledge.find((item) => item.key === proposal.target.categoryKey);
    const entry = category?.entries.find(
      (item) => item.id.toUpperCase() === (proposal.target.entryId ?? "").toUpperCase(),
    );
    if (!category || !entry) return;
    setBusy(true);
    setNotice(null);
    try {
      const doc = await locateEntryDoc(category, entry.id);
      const now = new Date().toISOString();
      const payload = buildArbitrationPayload({
        proposal,
        entry,
        code: input.code,
        note: input.note,
        branchText: input.branchText,
        baseRevision: doc.revision,
        now,
      });
      await writeKnowledgeEntry({
        projectId: project.id,
        categoryKey: payload.categoryKey,
        docId: doc.id,
        baseRevision: payload.baseRevision,
        action: payload.action,
        decisionCode: payload.decisionCode,
        decision: payload.decision,
        entryId: payload.entryId,
        ...(payload.entries ? { entries: payload.entries } : {}),
        message: payload.message,
      });
      let deferCreatedId: string | null = null;
      if (input.code === "defer_customer") {
        const oqCategory = catalog.knowledge.find((item) => item.key === "open_question");
        if (oqCategory?.documents[0]) {
          const oqLabel = "待确认问题";
          try {
            const oqDoc = await api.getDoc(oqCategory.documents[0].id);
            const oqId = nextKnowledgeId(oqCategory.prefix ?? "OQ", [
              ...allEntryIds,
              ...catalog.knowledge.flatMap((item) => item.entries.map((entryItem) => entryItem.id)),
            ]);
            await writeKnowledgeEntry({
              projectId: project.id,
              categoryKey: oqCategory.key,
              docId: oqDoc.id,
              baseRevision: oqDoc.revision,
              action: "upsert",
              entry: {
                id: oqId,
                title: `待客户确认：${entry.title}`,
                content: [
                  proposal.conflict?.reason ? `冲突说明：${proposal.conflict.reason}` : "",
                  `现行结论：${entry.content}`,
                  `新来源结论：${proposal.proposed.content}`,
                ]
                  .filter(Boolean)
                  .join("\n"),
                source: proposal.sources.map((item) => item.materialId).filter(Boolean).join("、") || entry.source,
                relatedRequirements: entry.relatedRequirements,
                status: "待确认",
                evidenceRefs: Array.from(new Set([...entry.evidenceRefs, ...proposal.proposed.evidenceRefs])),
              },
              message: `裁决转待客户确认 ${entry.id}`,
            });
            deferCreatedId = oqId;
          } catch {
            setNotice(RESEARCH_COPY.review.toastDeferFailed(oqLabel));
          }
        }
      }
      commitReviewDecision(
        applyReviewDecision(store, {
          proposalId,
          action: "arbitrated",
          actor: reviewActor,
          at: now,
          note: input.note,
          entryId: entry.id,
          decisionCode: input.code,
        }),
      );
      setNotice(
        deferCreatedId
          ? `${RESEARCH_COPY.review.toastArbitrated(entry.id)}，${RESEARCH_COPY.review.toastDeferCreated(deferCreatedId)}`
          : RESEARCH_COPY.review.toastArbitrated(entry.id),
      );
      knowledgeBase.refresh();
    } catch (error) {
      const conflict = isRevisionConflict(error);
      setNotice(
        `${RESEARCH_COPY.review.arbitrateFailed}${conflict ? RESEARCH_COPY.review.refreshRetry : errorText(error)}`,
      );
      if (conflict) knowledgeBase.refresh();
    } finally {
      setBusy(false);
    }
  };

  const openConflictArbitration = (proposalId: string) => {
    const proposal = reviewStoreRef.current.proposals.find((item) => item.id === proposalId);
    const entryId = proposal?.target.entryId ?? "";
    setZone("knowledge");
    setKnowledgeView("conflict");
    setSelectedEntryId(entryId || null);
    if (navigation) {
      navigation.push(
        workbenchUrl(slug, "research", {
          project: project.id,
          req: selected?.id ?? null,
          zone: "knowledge",
          page: entryId || null,
          knowledgeView: "conflict",
        }),
      );
    }
  };

  const knowledgePageParam = navigation?.searchParams.get("page")?.trim().toUpperCase() || "";
  const knowledgeViewParam = navigation?.searchParams.get("knowledgeView")?.trim().toLowerCase() || "";
  useEffect(() => {
    if (
      knowledgeViewParam === "index" ||
      knowledgeViewParam === "lint" ||
      knowledgeViewParam === "review" ||
      knowledgeViewParam === "conflict"
    ) {
      setKnowledgeView(knowledgeViewParam);
      setZone("knowledge");
    } else {
      setKnowledgeView("pages");
    }
  }, [knowledgeViewParam]);
  useEffect(() => {
    if ((REQUIREMENT_VIEW_PARAMS as readonly string[]).includes(reqViewParam)) {
      setReqView(reqViewParam as RequirementViewKey);
    } else {
      setReqView("list");
    }
  }, [reqViewParam]);
  useEffect(() => {
    if (!catalog || !knowledgePageParam) return;
    const page = buildPageCatalog(catalog).find((item) => item.id === knowledgePageParam);
    if (!page) {
      setNotice(RESEARCH_COPY.knowledge.missingPageCleared(knowledgePageParam));
      if (navigation) {
        navigation.push(
          workbenchUrl(slug, "research", {
            project: project.id,
            req: selected?.id ?? null,
            zone: "knowledge",
            page: null,
            knowledgeView:
              knowledgeViewParam === "index" ||
              knowledgeViewParam === "lint" ||
              knowledgeViewParam === "review" ||
              knowledgeViewParam === "conflict"
                ? knowledgeViewParam
                : null,
          }),
        );
      }
      return;
    }
    setZone("knowledge");
    setKnowledgeView(knowledgeViewParam === "conflict" ? "conflict" : "pages");
    setSelectedEntryId(page.id);
    setCollapsed((prev) => ({ ...prev, [page.categoryKey]: false }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, knowledgePageParam]);

  const entryParam = navigation?.searchParams.get("entry")?.trim() || "";
  const categoryParam = navigation?.searchParams.get("category")?.trim() || "";
  const zoneParam = navigation?.searchParams.get("zone")?.trim() || "";
  const filterParam = navigation?.searchParams.get("filter")?.trim() || "";
  const requestedFilter = parseResearchZoneFilter(filterParam);
  const zoneResolution = resolveResearchZone({
    zone: zoneParam,
    entry: entryParam,
    category: categoryParam,
  });
  const locateSignature = `${entryParam}|${categoryParam}|${zoneParam}|${filterParam}`;
  const lastLocateRef = useRef<string | null>(null);
  useEffect(() => {
    if (!catalog) return;
    if (knowledgePageParam) return;
    if (!entryParam && !categoryParam && !zoneParam && !filterParam) return;
    if (lastLocateRef.current === locateSignature) return;
    lastLocateRef.current = locateSignature;
    setZone(zoneResolution.zone);
    setView("cards");
    setFocusMaterialId(null);
    setFilter("all");
    setNavQuery("");
    setSelectedEntryId(null);
    if (entryParam) {
      locateEntry(entryParam);
      return;
    }
    if (zoneParam === "materials") {
      if (evidenceParams.material) {
        // Evidence deep link: the separate effect selects the material and anchor.
        return;
      }
      // Docs-workbench hand-off: jump to the evidence zone and open intake.
      setDeliverMode("text");
      setDeliverSeedNote("");
      setDeliverOpen(true);
      setFocusDropTick((tick) => tick + 1);
      return;
    }
    if (zoneParam === "knowledge") {
      // Legacy docs-workbench hand-off: without `?filter=` land on pending review.
      setActiveDomain("all");
      setFilter(requestedFilter ?? "pending");
      return;
    }
    if (
      zoneParam === "overview" ||
      zoneParam === "output" ||
      zoneParam === "requirements" ||
      zoneParam === "gaps" ||
      zoneParam === "deliverables"
    ) {
      return;
    }
    const category = catalog.knowledge.find((item) => item.key === categoryParam);
    const firstEntry = category?.entries[0];
    if (firstEntry) {
      locateEntry(firstEntry.id);
      return;
    }
    if (categoryParam) {
      setActiveDomain(
        categoryParam === "oq" || categoryParam === "open_question"
          ? "all"
          : domainForCategoryKey(categoryParam),
      );
    }
    // Locate only when the deep-link signature changes, not on every catalog refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, locateSignature, entryParam, categoryParam, zoneParam, filterParam]);

  // Evidence deep link: select the material, switch to the materials zone and
  // highlight the anchored paragraph. Unknown materials stay on the list with a hint.
  const evidenceKey = `${evidenceParams.material ?? ""}|${evidenceParams.anchor ?? ""}|${evidenceParams.materialStatus ?? ""}`;
  const lastEvidenceKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!catalog) return;
    if (lastEvidenceKeyRef.current === evidenceKey) return;
    lastEvidenceKeyRef.current = evidenceKey;
    if (evidenceParams.materialStatus) setMaterialStatusFilter(evidenceParams.materialStatus);
    if (!evidenceParams.material) return;
    const wanted = evidenceParams.material.trim().toUpperCase();
    const material = catalog.materials.find(
      (item) => item.materialId.trim().toUpperCase() === wanted,
    );
    setZone("materials");
    setView("cards");
    if (!material) {
      setFocusMaterialId(null);
      setFocusAnchor(null);
      setNotice(RESEARCH_COPY.evidence.anchorMissing);
      return;
    }
    setFocusMaterialId(material.materialId);
    if (evidenceParams.anchor) {
      const paragraphs = splitMaterialParagraphs(material.searchableText, material.speaker);
      const hasAnchor = paragraphs.some((paragraph) => paragraph.anchor === evidenceParams.anchor);
      setFocusAnchor(hasAnchor ? evidenceParams.anchor : null);
      if (!hasAnchor) setNotice(RESEARCH_COPY.evidence.anchorMissing);
    } else {
      setFocusAnchor(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, evidenceKey]);

  // Resume materials left in 导入中 / 解析中 after a refresh or closed page.
  // Never recover a material whose live import task is still active: its doc is
  // being created/uploaded/parsed right now, not interrupted by a refresh.
  useEffect(() => {
    if (!catalog) return;
    const pending = catalog.materials.filter((material) => {
      const status = parseMaterialMeta(material).status;
      if (status !== "导入中" && status !== "解析中") return false;
      const materialKey = material.materialId.trim().toUpperCase();
      if (importTasksRef.current.has(materialKey)) return false;
      const live = liveMaterialState[materialKey];
      if (live && !live.terminal) return false;
      const key = `${material.docId}:${status}`;
      return Boolean(material.docId) && !evidenceRecoveredRef.current.has(key);
    });
    if (pending.length === 0) return;
    for (const material of pending) {
      evidenceRecoveredRef.current.add(`${material.docId}:${parseMaterialMeta(material).status}`);
    }
    const io = createEvidenceIo({
      wsId,
      updateDoc: (input) => evidenceUpdateDoc.mutateAsync(input),
    });
    void recoverInterruptedMaterials(io, pending, wsId).finally(() => {
      knowledgeBase.refresh();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, wsId]);

  /**
   * Zone rail hand-off: switches the visible zone immediately and mirrors it
   * onto `?zone=` so the URL stays shareable. The signature is marked as
   * handled first, so the deep-link effect does not replay legacy side effects
   * (such as opening the material intake dialog) on a rail click.
   */
  const selectZone = (next: ResearchZoneId, options?: ResearchOverviewZoneOptions) => {
    setZone(next);
    if (next === "knowledge" && options?.knowledgeView === "review") {
      setKnowledgeView("review");
    } else if (next === "knowledge") {
      setKnowledgeView("pages");
    }
    setView("cards");
    setFocusMaterialId(next === "materials" && options?.material ? options.material : null);
    setFocusAnchor(next === "materials" && options?.anchor ? options.anchor : null);
    setNavQuery("");
    setSelectedEntryId(null);
    setFilter(next === "knowledge" && options?.filter ? options.filter : "all");
    if (next === "materials" && options?.materialStatus) setMaterialStatusFilter(options.materialStatus);
    else if (next === "materials" && options?.material) setMaterialStatusFilter("all");
    if (next === "knowledge" && options?.filter === "conflict") setActiveDomain("all");
    const param = researchZoneParam(next);
    // The knowledge canvas filter is mirrored onto the URL so a reload keeps
    // it; other zones write the zone alone.
    const nextFilter = next === "knowledge" ? options?.filter ?? "all" : null;
    const nextMaterialStatus = next === "materials" ? options?.materialStatus ?? null : null;
    const nextKnowledgeView =
      next === "knowledge" && options?.knowledgeView === "review" ? "review" : null;
    const nextReqView = next === "requirements" && reqView === "board" ? "board" : null;
    lastLocateRef.current = `||${param}|${nextFilter ?? ""}`;
    if (navigation) {
      const href = workbenchUrl(slug, "research", {
        project: project.id,
        req: selected?.id ?? null,
        zone: param,
        material: next === "materials" ? options?.material ?? null : null,
        anchor: next === "materials" ? options?.anchor ?? null : null,
        materialStatus: nextMaterialStatus,
        knowledgeView: nextKnowledgeView,
        reqView: nextReqView,
      });
      navigation.push(nextFilter ? `${href}&filter=${nextFilter}` : href);
    }
  };

  const changeReqView = (next: RequirementViewKey) => {
    setReqView(next);
    if (!navigation) return;
    navigation.push(
      workbenchUrl(slug, "research", {
        project: project.id,
        req: selected?.id ?? null,
        zone: "requirements",
        reqView: next === "list" ? null : next,
      }),
    );
  };

  const openRequirement = (requirementId: string) => {
    setZone("requirements");
    setSelectedEntryId(null);
    if (navigation) {
      navigation.push(
        workbenchUrl(slug, "research", {
          project: project.id,
          req: requirementId,
          zone: "requirements",
          reqView: reqView === "board" ? "board" : null,
        }),
      );
    }
  };

  /**
   * Material citations jump to the anchored paragraph in the materials zone
   * (`?material=&anchor=`) so the link is shareable; citations that cannot be
   * resolved to a paragraph keep the evidence drawer.
   */
  const openEvidenceCitation = (citation: AssistantCitation) => {
    if (citation.type === "file") return;
    if (citation.type === "material") {
      const material = catalog?.materials.find(
        (item) => item.materialId.trim().toUpperCase() === citation.id.trim().toUpperCase(),
      );
      const ref = refFromCitation(material, citation);
      if (ref) {
        setEvidenceTarget(null);
        selectZone("materials", { material: ref.materialId, anchor: ref.anchor });
        return;
      }
      openEvidenceMaterial(citation.id, {
        quote: citation.quote,
        start: citation.start,
        end: citation.end,
        label: citation.id,
      });
      return;
    }
    const entry = catalog?.knowledge
      .flatMap((category) => category.entries)
      .find((item) => item.id.trim().toUpperCase() === citation.id.trim().toUpperCase());
    if (entry) {
      const match = entryEvidenceQuote(catalog, entry);
      setEvidenceTarget({
        entryId: entry.id,
        entryTitle: entry.title,
        label: entry.id,
        materialId: match?.materialId,
        quote: citation.quote ?? match?.quote,
        start: citation.start,
        end: citation.end,
      });
    }
  };

  const openEvidenceRef = (ref: { materialId: string; anchor: string }) => {
    setEvidenceTarget(null);
    selectZone("materials", { material: ref.materialId, anchor: ref.anchor });
  };

  const handleMaterialCreated = (materialId: string) => {
    setZone("knowledge");
    setFocusMaterialId(materialId);
    setActiveDomain("all");
    setView("cards");
    setFilter("all");
    setNavQuery("");
    setSelectedEntryId(null);
    setPreviewMaterialId(null);
  };

  const createCandidateFromEntry = (row: CanvasEntry) => {
    const evidence = catalog ? evidenceForEntry(catalog, row.entry) : [];
    const evidenceRefs = (row.entry.evidenceRefs ?? [])
      .map((ref) => parseEvidenceRef(ref))
      .filter((ref): ref is EvidenceRef => ref !== null)
      .map((ref) => formatEvidenceRef(ref));
    setCandidateSeed({
      title: row.entry.title,
      description: row.entry.content,
      materials: evidence.map((material) => material.materialId).filter(Boolean),
      evidenceRefs,
      knowledge: [row.entry.id],
    });
    setZone("requirements");
    setFocusMaterialId(null);
    setFilter("all");
  };

  const knowledgeGate = (content: React.ReactNode) => {
    if (knowledgeBase.isLoading) return <StatePanel loading text={RESEARCH_COPY.loadingKnowledgeBase} />;
    if (knowledgeBase.isError) {
      return (
        <StatePanel
          tone="destructive"
          text={`${RESEARCH_COPY.loadKnowledgeBaseFailed}：${errorText(knowledgeBase.error)}`}
          action={
            <Button type="button" variant="outline" size="sm" onClick={knowledgeBase.refresh}>
              {RESEARCH_COPY.retry}
            </Button>
          }
        />
      );
    }
    if (!catalog) return <StatePanel text={RESEARCH_COPY.loadingKnowledgeBase} loading />;
    return content;
  };

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: globalThis.MouseEvent) => {
      if (!moreMenuRef.current) return;
      if (event.target instanceof Node && !moreMenuRef.current.contains(event.target)) setMoreOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

  const topActions = (includeDeliver = true) => (
    <>
      {includeDeliver ? (
        <Button
          type="button"
          size="xs"
          onClick={(event) => openDeliver("text", event.currentTarget)}
          aria-label={RESEARCH_COPY.topDeliverOpen}
          aria-expanded={deliverOpen}
          aria-controls="research-deliver-panel"
          data-top-deliver
        >
          <Plus aria-hidden="true" />
          {RESEARCH_COPY.deliverOpen}
        </Button>
      ) : null}
      <label className="flex cursor-pointer items-center gap-2 text-caption" title={RESEARCH_COPY.diffToggleHint}>
        <Switch checked={diffEnabled} onCheckedChange={setDiffEnabled} size="sm" aria-label={RESEARCH_COPY.diffToggle} />
        {RESEARCH_COPY.diffToggle}
      </label>
      {hasAnyEntries ? (
        <div ref={moreMenuRef} className="relative" data-toolbar-more>
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((value) => !value)}
            data-more-actions
          >
            {RESEARCH_COPY.toolbarMore}
            <ChevronDown
              className={cn(
                "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                moreOpen && "rotate-180",
              )}
              aria-hidden="true"
            />
          </Button>
          {moreOpen ? (
            <div
              role="menu"
              aria-label={RESEARCH_COPY.toolbarMoreLabel}
              className="absolute right-0 top-full z-20 mt-1 grid min-w-44 gap-0.5 rounded-lg border border-surface-border bg-background p-1 shadow-[var(--surface-shadow)]"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreOpen(false);
                  void exportSheet();
                }}
                disabled={busy || !catalog}
                title={RESEARCH_COPY.exportSheetHint}
                className={cn(
                  "flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-caption text-foreground transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-50",
                  focusRing(),
                )}
              >
                <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                {RESEARCH_COPY.exportSheet}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreOpen(false);
                  void lockAndPush();
                }}
                disabled={busy || !catalog || stats.locked === 0}
                title={stats.locked === 0 ? RESEARCH_COPY.lockAndPushEmpty : RESEARCH_COPY.lockAndPushHint}
                className={cn(
                  "flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-caption text-foreground transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-50",
                  focusRing(),
                )}
              >
                <Lock className="size-3.5 shrink-0" aria-hidden="true" />
                {RESEARCH_COPY.lockAndPush}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );

  const knowledgeDomainTitle = focusMaterial
    ? RESEARCH_COPY.canvasVerify(focusMaterial.name || focusMaterial.materialId)
    : activeDomain === "all"
      ? RESEARCH_COPY.scopeAll
      : RESEARCH_DOMAINS.find((domain) => domain.key === activeDomain)?.title ?? RESEARCH_COPY.scopeAll;
  const knowledgeLinkedCount = focusMaterial && catalog
    ? knowledgeLinkedToMaterial(catalog, focusMaterial.materialId).length
    : 0;
  const hasKnowledgeMaterials = Boolean(catalog && catalog.materials.length > 0);
  const knowledgeDetailNode = selectedKnowledgePage ? (
    <KnowledgePage
      catalog={catalog!}
      page={selectedKnowledgePage}
      pages={knowledgePages}
      backlinks={knowledgeBacklinks.get(selectedKnowledgePage.id) ?? []}
      change={entryChanges[selectedKnowledgePage.id] ?? null}
      aiSuggestions={reviewPendingProposals
        .filter(
          (proposal) =>
            proposal.target.kind === "update" &&
            (proposal.target.entryId ?? "").toUpperCase() ===
              selectedKnowledgePage.id.toUpperCase(),
        )
        .map((proposal) => ({
          id: proposal.id,
          title: proposal.proposed.title,
          content: proposal.proposed.content,
        }))}
      onGoReview={() => switchKnowledgeView("review")}
      busy={busy}
      linkedRequirements={requirementsLinkedToEntry(candidates, selectedKnowledgePage.id).map(
        (row) => ({
          id: row.id,
          title: row.title,
          state: requirementStateOf(row, propertyDefinitions),
        }),
      )}
      onOpenRequirement={openRequirement}
      onSelectPage={selectKnowledgePage}
      onCreateHint={(title) => setNotice(RESEARCH_COPY.knowledge.linksNotCreatedHint(title))}
      onOpenEvidence={(ref) => {
        if (navigation) navigation.push(evidenceHref(slug, project.id, ref));
      }}
      onConfirm={() => void knowledgePageAction(selectedKnowledgePage, "confirm")}
      onUnconfirm={() => void knowledgePageAction(selectedKnowledgePage, "unconfirm")}
      onDeprecate={() => void knowledgePageAction(selectedKnowledgePage, "deprecate")}
      onEdit={() => {
        const category = catalog?.knowledge.find((item) => item.key === selectedKnowledgePage.categoryKey);
        if (category) setEditing({ category, entry: selectedKnowledgePage.entry });
      }}
      onArbitrate={(decision, decisionCode) => {
        const category = catalog?.knowledge.find((item) => item.key === selectedKnowledgePage.categoryKey);
        const domain = RESEARCH_DOMAINS.find(
          (item) => item.key === domainForCategoryKey(selectedKnowledgePage.categoryKey),
        );
        if (!category || !domain) return;
        void arbitrate(
          { entry: selectedKnowledgePage.entry, category, domain },
          { decision, decisionCode },
        );
      }}
    />
  ) : null;

  return (
    <div
      data-research-workbench
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden bg-page-canvas"
    >
      {notice || deliverStatus ? (
        <div
          role="status"
          aria-live="polite"
          data-workbench-status
          className="flex min-h-8 min-w-0 max-w-full shrink-0 items-center gap-2 overflow-hidden whitespace-nowrap rounded-lg border bg-muted/30 px-2.5 py-1.5 text-caption text-muted-foreground"
        >
          {notice ? (
            <>
              <span className="min-w-0 flex-1 truncate" title={notice}>
                {notice}
              </span>
              {extractFailure && extractFailure.notice === notice ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-material-extract-retry
                  disabled={extractingMaterialIds.includes(
                    extractFailure.material.materialId.trim().toUpperCase(),
                  )}
                  onClick={() => void extractMaterialKnowledge(extractFailure.material)}
                >
                  {RESEARCH_COPY.retry}
                </Button>
              ) : null}
              {noticeSheetDoc && noticeSheetDoc.notice === notice ? (
                <a
                  href={paths.workspace(slug).docDetail(noticeSheetDoc.docId)}
                  data-sheet-doc-link={noticeSheetDoc.docId}
                  title={RESEARCH_COPY.sheetDocOpen(noticeSheetDoc.docTitle)}
                  onClick={(event) => {
                    if (!navigation) return;
                    event.preventDefault();
                    navigation.push(paths.workspace(slug).docDetail(noticeSheetDoc.docId));
                  }}
                  className={cn("min-w-0 max-w-[45%] shrink truncate font-medium text-primary hover:underline", focusRing())}
                >
                  {RESEARCH_COPY.sheetDocOpen(noticeSheetDoc.docTitle)}
                </a>
              ) : null}
            </>
          ) : null}
          {deliverStatus ? (
            <span
              data-deliver-status
              title={deliverStatus}
              className={cn(
                "min-w-0 truncate",
                notice ? "max-w-[45%] shrink-0 border-l border-surface-border pl-2" : "flex-1",
              )}
            >
              {deliverStatus}
            </span>
          ) : null}
          {deliverStatus ? (
            <button
              type="button"
              data-deliver-status-dismiss
              aria-label={RESEARCH_COPY.deliverStatusDismiss}
              title={RESEARCH_COPY.deliverStatusDismiss}
              onClick={() => setDeliverStatus(null)}
              className={cn(
                "grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/60 hover:text-foreground",
                focusRing(),
              )}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      {knowledgeGate(
        <div
          data-research-layout
          data-workbench-grid
          data-zone={zone}
          className={cn(
            "grid min-h-0 min-w-0 flex-1 grid-cols-1 gap-3 overflow-y-auto lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden",
            showNavTree
              ? "lg:grid-cols-[200px_minmax(0,1fr)_300px] xl:grid-cols-[272px_minmax(0,1fr)_360px]"
              : "lg:grid-cols-[200px_minmax(0,1fr)] xl:grid-cols-[220px_minmax(0,1fr)]",
          )}
        >
          <div className="flex min-h-0 min-w-0 flex-col gap-2">
            <ResearchZoneRail zone={zone} counts={zoneCounts} onSelect={(next) => selectZone(next)} />
            {showNavTree ? (
              <NavTree
                catalog={catalog!}
                stats={stats}
                activeDomain={activeDomain}
                activeFilter={filter}
                focusMaterialId={focusMaterialId}
                canvasMode={canvasMode}
                navQuery={navQuery}
                selectedMaterialIds={selectedMaterialIds}
                onNavQuery={setNavQuery}
                onSelectDomain={selectDomain}
                onSelectMaterial={selectMaterial}
                onSelectConflicts={selectConflicts}
                onSelectOutput={selectOutput}
                onSelectDeliverable={selectDeliverable}
                deliverableCount={
                  catalog
                    ? requirementSpecDocs(catalog).length + researchDeliverableDocs(catalog).length
                    : 0
                }
                onToggleMaterialSelection={toggleMaterialSelected}
                onSelectMaterials={selectMaterials}
                candidateCount={candidates.length}
                selectedEntryId={selectedEntryId}
                deliverOpen={deliverOpen}
                onOpenDeliver={(trigger) => openDeliver("text", trigger)}
                onOpenImport={() => setImportOpen(true)}
                pendingDrafts={pendingDrafts}
                aggregateMode={aggregateMode}
                onAggregateMode={setAggregateMode}
                materialStatusFilter={materialStatusFilter}
                onMaterialStatusFilter={setMaterialStatusFilter}
                onFilesDropped={handleFilesDropped}
              />
            ) : null}
          </div>

          {zone === "overview" ? (
            <ResearchOverview
              projectName={project.title}
              model={overview}
              onSelectZone={selectZone}
              onAddMaterial={(trigger) => openDeliver("text", trigger)}
            />
          ) : zone === "gaps" ? (
            <div className="grid min-h-0 min-w-0 grid-cols-1 content-start gap-3 overflow-y-auto pr-0.5">
              <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">{topActions()}</div>
              <GapPanel
                project={project}
                catalog={catalog}
                changes={entryChanges}
                refreshKnowledgeBase={knowledgeBase.refresh}
                confirmedRequirements={confirmedRequirementIds}
                actor={reviewActor}
                onOpenEntry={selectKnowledgePage}
                onOpenMaterial={(materialId) => {
                  const material = catalog?.materials.find(
                    (item) => item.materialId === materialId,
                  );
                  if (material) selectMaterial(material);
                }}
              />
            </div>
          ) : zone === "deliverables" ? (
            <div className="grid min-h-0 min-w-0 grid-cols-1 gap-3 overflow-y-auto pr-0.5">
              <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">{topActions()}</div>
              <RequirementSpecPanel
                requirements={fullProjectRequirements}
                definitions={propertyDefinitions}
                catalog={catalog}
                onOpenRequirementSpec={openDocsForRequirementSpec}
                onOpenRequirementDoc={openRequirementDoc}
                onGoRequirements={() => selectZone("requirements")}
              />
              <ResearchDeliverablePanel
                project={project}
                catalog={catalog!}
                refreshKnowledgeBase={knowledgeBase.refresh}
              />
            </div>
          ) : zone === "requirements" ? (
            <div className="grid min-h-0 min-w-0 grid-cols-1 gap-3 overflow-y-auto pr-0.5">
              <RequirementsZone
                topActions={topActions()}
                wsId={wsId}
                project={project}
                candidates={candidates}
                selected={selected}
                contracts={contracts}
                catalog={catalog}
                definitions={propertyDefinitions}
                seed={candidateSeed}
                view={reqView}
                onViewChange={changeReqView}
                actor={reviewActor}
                onSeedConsumed={() => setCandidateSeed(null)}
                onSelectRequirement={onSelectRequirement}
                onChanged={onChanged}
                onOpenWorkbench={onOpenWorkbench}
                onGoDocsAnalysis={goDocsAnalysis}
                onGoKnowledge={() => selectZone("knowledge")}
                onAddMaterial={(trigger) => openDeliver("text", trigger)}
                onOpenEvidence={(ref) => {
                  if (navigation) navigation.push(evidenceHref(slug, project.id, ref));
                }}
                onOpenMaterial={(materialId) => selectZone("materials", { material: materialId })}
                onOpenKnowledge={(entryId) => selectKnowledgePage(entryId)}
              />
            </div>
          ) : zone === "knowledge" && catalog ? (
            <>
              <KnowledgeNav
                view={knowledgeView}
                onSwitchView={switchKnowledgeView}
                pendingCount={pendingReviewCount}
                conflictCount={conflictReviewCount}
                domainTitle={knowledgeDomainTitle}
                focusMaterial={focusMaterial}
                focusLinkedCount={knowledgeLinkedCount}
                canvasView={view}
                onCanvasView={setView}
                topActions={topActions(hasKnowledgeMaterials)}
                showCanvasChrome={knowledgeView === "pages"}
                filter={filter}
                filterCounts={filterCounts}
                onFilter={setFilter}
                diffEnabled={diffEnabled}
                changedCount={changedCount}
                hasMaterials={hasKnowledgeMaterials}
                directory={
                  <KnowledgeDirectory
                    catalog={catalog}
                    pages={knowledgePages}
                    changes={entryChanges}
                    selectedEntryId={selectedEntryId}
                    onSelectPage={(entryId) => {
                      selectKnowledgePage(entryId);
                      if (!isWideKnowledge) {
                        setDirOpen(false);
                        setDetailSheetOpen(true);
                      }
                    }}
                  />
                }
                isWide={isWideKnowledge}
                dirOpen={dirOpen}
                onDirOpenChange={setDirOpen}
              >
                {knowledgeView === "pages" ? (
                  <StructuredCanvas
                    chrome="list"
                    listRef={listScrollRef}
                    wsId={wsId}
                    catalog={catalog}
                    extractingMaterialIds={extractingMaterialIds}
                    changes={entryChanges}
                    view={view}
                    onView={setView}
                    diffEnabled={diffEnabled}
                    changedCount={changedCount}
                    filterCounts={filterCounts}
                    filter={filter}
                    onFilter={setFilter}
                    activeDomain={activeDomain}
                    focusMaterial={focusMaterial}
                    focusLinkedCount={knowledgeLinkedCount}
                    groups={groups}
                    collapsed={collapsed}
                    onToggleGroup={(key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
                    selectedEntryId={selectedEntryId}
                    onSelectEntry={selectEntry}
                    onToggleLock={(row) => void toggleLock(row)}
                    onArbitrate={(row, input) => void arbitrate(row, input)}
                    onIgnore={(row) => void ignoreEntry(row)}
                    onStartCreate={(domain) => {
                      const category = catalog.knowledge.find((item) =>
                        domain.key === "other"
                          ? !CORE_RESEARCH_DOMAINS.some((core) => core.categoryKeys.includes(item.key))
                          : domain.categoryKeys.includes(item.key),
                      );
                      if (category) {
                        setEditing({ category });
                        setNotice(null);
                      }
                    }}
                    onStartCreateOpenQuestion={() => {
                      const category = catalog.knowledge.find((item) => item.key === "open_question");
                      if (category) {
                        setEditing({ category });
                        setNotice(null);
                      }
                    }}
                    onStartEdit={(row) => setEditing({ category: row.category, entry: row.entry })}
                    onSelectEntryId={selectEntryById}
                    onLocateEntry={locateEntry}
                    onOpenEvidence={(row) => openEvidenceEntry(row.entry)}
                    onGoDocsAnalysis={() => goDocsAnalysis(selected?.id ?? null)}
                    onCreateCandidate={createCandidateFromEntry}
                    refreshKnowledgeBase={knowledgeBase.refresh}
                    onExtractMaterial={(material) => void extractMaterialKnowledge(material)}
                    onCancelExtractMaterial={(materialId) => cancelMaterialExtraction(materialId)}
                    onCancelImport={cancelMaterialImport}
                    onLiveStateReset={resetLiveMaterialState}
                    query={navQuery}
                    onClearQuery={() => setNavQuery("")}
                    onFocusDrop={openDeliver}
                    onOpenImport={() => setImportOpen(true)}
                    topActions={topActions(hasKnowledgeMaterials)}
                    emptyZone="knowledge"
                    focusAnchor={focusAnchor}
                  />
                ) : (
                  <div className="h-full min-h-0 overflow-y-auto pr-0.5">
                    {knowledgeView === "index" ? (
                      <KnowledgeIndex
                        catalog={catalog}
                        changes={entryChanges}
                        onSelectPage={selectKnowledgePage}
                      />
                    ) : knowledgeView === "lint" ? (
                      <KnowledgeLint
                        catalog={catalog}
                        changes={changesState ?? null}
                        onSelectPage={selectKnowledgePage}
                        onFocusEvidence={(entryId) => {
                          const page = knowledgePages.find((item) => item.id === entryId);
                          const category = catalog.knowledge.find((item) => item.key === page?.categoryKey);
                          if (page && category) {
                            setEditing({ category, entry: page.entry });
                            setEditorFocusField("research-entry-evidence-refs");
                          }
                        }}
                        onFocusConflict={() => setFocusArbitrateTick((tick) => tick + 1)}
                      />
                    ) : knowledgeView === "review" ? (
                      <>
                        <ReviewQueue
                          store={reviewStore}
                          catalog={catalog}
                          actor={reviewActor}
                          busy={busy}
                          onAccept={(proposalId) => void acceptProposal(proposalId)}
                          onModifyAccept={(proposalId, edited) => void acceptProposal(proposalId, edited)}
                          onReject={rejectProposal}
                          onMarkConflict={(proposalId, note) => void markProposalConflict(proposalId, note)}
                          onOpenConflict={openConflictArbitration}
                          onLocate={(ref) => {
                            const parsed = parseEvidenceRef(ref);
                            if (parsed && navigation) navigation.push(evidenceHref(slug, project.id, parsed));
                          }}
                          onBatchAccept={(proposalIds) => {
                            for (const proposalId of proposalIds) void acceptProposal(proposalId);
                          }}
                          historyOpen={historyOpen}
                          onToggleHistory={() => setHistoryOpen((value) => !value)}
                        />
                        {historyOpen ? (
                          <ReviewHistory
                            records={reviewStore.records}
                            onLocate={(entryId) => selectKnowledgePage(entryId)}
                          />
                        ) : null}
                      </>
                    ) : (
                      <ConflictArbitration
                        proposal={conflictProposal}
                        entry={conflictPage?.entry ?? null}
                        change={conflictPage ? entryChanges[conflictPage.id] ?? null : null}
                        actor={reviewActor}
                        records={reviewStore.records}
                        busy={busy}
                        onArbitrate={(input) => {
                          if (conflictProposal) void arbitrateConflict(conflictProposal.id, input);
                        }}
                        onBack={() => switchKnowledgeView("review")}
                        onLocate={(ref) => {
                          const parsed = parseEvidenceRef(ref);
                          if (parsed && navigation) navigation.push(evidenceHref(slug, project.id, parsed));
                        }}
                      />
                    )}
                  </div>
                )}
              </KnowledgeNav>
              {!isWideKnowledge && selectedKnowledgePage ? (
                <Sheet open={detailSheetOpen} onOpenChange={setDetailSheetOpen}>
                  <SheetContent
                    side="right"
                    data-detail-drawer
                    className="w-[420px] sm:max-w-[420px]"
                  >
                    <SheetHeader>
                      <SheetTitle>{RESEARCH_COPY.knowledge.detailDrawerTitle}</SheetTitle>
                    </SheetHeader>
                    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
                      {knowledgeDetailNode}
                    </div>
                  </SheetContent>
                </Sheet>
              ) : null}
            </>
          ) : (
            <StructuredCanvas
              wsId={wsId}
              catalog={catalog!}
              extractingMaterialIds={extractingMaterialIds}
              changes={entryChanges}
              view={view}
              onView={setView}
              diffEnabled={diffEnabled}
              changedCount={changedCount}
              filterCounts={filterCounts}
              filter={filter}
              onFilter={setFilter}
              activeDomain={activeDomain}
              focusMaterial={focusMaterial}
              focusLinkedCount={focusMaterial ? knowledgeLinkedToMaterial(catalog!, focusMaterial.materialId).length : 0}
              groups={groups}
              collapsed={collapsed}
              onToggleGroup={(key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
              selectedEntryId={selectedEntryId}
              onSelectEntry={selectEntry}
              onToggleLock={(row) => void toggleLock(row)}
              onArbitrate={(row, input) => void arbitrate(row, input)}
              onIgnore={(row) => void ignoreEntry(row)}
              onStartCreate={(domain) => {
                const category = catalog?.knowledge.find((item) =>
                  domain.key === "other"
                    ? !CORE_RESEARCH_DOMAINS.some((core) => core.categoryKeys.includes(item.key))
                    : domain.categoryKeys.includes(item.key),
                );
                if (category) {
                  setEditing({ category });
                  setNotice(null);
                }
              }}
              onStartCreateOpenQuestion={() => {
                const category = catalog?.knowledge.find((item) => item.key === "open_question");
                if (category) {
                  setEditing({ category });
                  setNotice(null);
                }
              }}
              onStartEdit={(row) => setEditing({ category: row.category, entry: row.entry })}
              onSelectEntryId={selectEntryById}
              onLocateEntry={locateEntry}
              onOpenEvidence={(row) => openEvidenceEntry(row.entry)}
              onGoDocsAnalysis={() => goDocsAnalysis(selected?.id ?? null)}
              onCreateCandidate={createCandidateFromEntry}
              refreshKnowledgeBase={knowledgeBase.refresh}
              onExtractMaterial={(material) => void extractMaterialKnowledge(material)}
              onCancelExtractMaterial={(materialId) => cancelMaterialExtraction(materialId)}
              onCancelImport={cancelMaterialImport}
              onLiveStateReset={resetLiveMaterialState}
              query={navQuery}
              onClearQuery={() => setNavQuery("")}
              onFocusDrop={openDeliver}
              onOpenImport={() => setImportOpen(true)}
              topActions={topActions(Boolean(catalog && catalog.materials.length > 0))}
              emptyZone={zone === "knowledge" ? "knowledge" : "materials"}
              focusAnchor={focusAnchor}
            />
          )}

          {showNavTree ? (
            <EvidencePanel
              wsId={wsId}
              projectId={project.id}
              assistantAgentId={assistant.agentId}
              assistantPicker={assistant.picker}
              delivering={delivering}
              catalog={catalog!}
              selectedRow={selectedRow}
              focusMaterial={focusMaterial}
              resolvedContext={resolvedContext}
              onRemoveContextMaterial={removeContextMaterial}
              onAddContextMaterial={addContextMaterial}
              onOpenDeliver={(note, trigger) => openDeliver("text", trigger, note)}
              refreshKnowledgeBase={knowledgeBase.refresh}
              onOpenEvidenceMaterial={openEvidenceMaterial}
              onOpenEvidenceCitation={openEvidenceCitation}
              pendingDrafts={pendingDrafts}
              setPendingDrafts={setPendingDrafts}
              onLocateEntry={locateEntry}
              evidenceTarget={evidenceTarget}
              onCloseEvidence={() => setEvidenceTarget(null)}
              onOpenEvidenceRef={openEvidenceRef}
              onOpenDocs={() => goDocsAnalysis(selected?.id ?? null)}
              agentTimeouts={agentTimeouts}
              detail={zone === "knowledge" && isWideKnowledge ? knowledgeDetailNode ?? undefined : undefined}
              detailOpen={detailTab === "detail"}
              onShowDetail={() => setDetailTab("detail")}
              onShowAssistant={() => setDetailTab("assistant")}
            />
          ) : null}
        </div>,
      )}

      {editing && catalog ? (
        <EntryEditor
          catalog={catalog}
          category={editing.category}
          entry={editing.entry}
          allEntryIds={allEntryIds}
          busy={busy}
          onSave={(draft) => void saveEntry(draft)}
          onCancel={() => setEditing(null)}
        />
      ) : null}

      {catalog ? (
        <DeliverDialog
          open={deliverOpen}
          onOpenChange={setDeliverOpen}
          wsId={wsId}
          catalog={catalog}
          onStartImport={startMaterialImport}
          focusTick={deliverOpen ? focusDropTick : 0}
          entryMode={deliverMode}
          seedNote={deliverSeedNote}
          seedFiles={deliverSeedFiles}
          onSeedFilesConsumed={() => setDeliverSeedFiles([])}
        />
      ) : null}

      {catalog ? (
        <ImportProjectResourcesDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          projectId={project.id}
          catalog={catalog}
          agentId={assistant.agentId}
          refreshKnowledgeBase={knowledgeBase.refresh}
          onImported={setDeliverStatus}
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Left navigation tree
// ---------------------------------------------------------------------------

const navRowClass =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-caption transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40";
const navOutputRowClass =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-caption transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40";
const navRowActive = "bg-primary/10 font-medium text-primary";

function NavTree({
  catalog,
  stats,
  activeDomain,
  activeFilter,
  focusMaterialId,
  canvasMode,
  navQuery,
  selectedMaterialIds,
  onNavQuery,
  onSelectDomain,
  onSelectMaterial,
  onSelectConflicts,
  onSelectOutput,
  onSelectDeliverable,
  deliverableCount,
  onToggleMaterialSelection,
  onSelectMaterials,
  candidateCount,
  selectedEntryId,
  deliverOpen,
  onOpenDeliver,
  onOpenImport,
  pendingDrafts,
  aggregateMode,
  onAggregateMode,
  materialStatusFilter,
  onMaterialStatusFilter,
  onFilesDropped,
}: {
  catalog: ProjectKnowledgeBase;
  stats: ReturnType<typeof researchStats>;
  activeDomain: ResearchDomainKey | "all";
  activeFilter: ChangeFilter;
  focusMaterialId: string | null;
  canvasMode: "research" | "output" | "deliverable";
  navQuery: string;
  selectedMaterialIds: readonly string[];
  onNavQuery: (value: string) => void;
  onSelectDomain: (key: ResearchDomainKey | "all") => void;
  onSelectMaterial: (material: KnowledgeBaseMaterial) => void;
  onSelectConflicts: () => void;
  onSelectOutput: () => void;
  onSelectDeliverable: () => void;
  deliverableCount: number;
  onToggleMaterialSelection: (materialId: string, selected: boolean) => void;
  onSelectMaterials: (materialIds: readonly string[], selected: boolean) => void;
  candidateCount: number;
  selectedEntryId: string | null;
  deliverOpen: boolean;
  onOpenDeliver: (trigger?: HTMLElement | null) => void;
  onOpenImport: () => void;
  pendingDrafts: readonly DraftKnowledgeEntry[];
  aggregateMode: MaterialAggregateMode;
  onAggregateMode: (mode: MaterialAggregateMode) => void;
  materialStatusFilter: MaterialStatusFilter;
  onMaterialStatusFilter: (filter: MaterialStatusFilter) => void;
  onFilesDropped?: (files: File[]) => void;
}) {
  const pendingDraftCountByMaterial = new Map<string, number>();
  for (const draft of pendingDrafts) {
    const key = draft.source.trim().toUpperCase();
    if (!key) continue;
    pendingDraftCountByMaterial.set(key, (pendingDraftCountByMaterial.get(key) ?? 0) + 1);
  }
  const pendingDraftMaterialIds = Array.from(pendingDraftCountByMaterial.keys());
  const visibleMaterials = filterResearchMaterials(
    catalog.materials,
    "all",
    navQuery,
    catalog,
    pendingDraftMaterialIds,
  ).filter((material) => materialMatchesStatus(material, materialStatusFilter));
  const materialGroups = groupMaterialsBy(visibleMaterials, aggregateMode);
  const visibleMaterialIds = visibleMaterials.map((material) => material.materialId).filter(Boolean);
  const selectedVisibleCount = visibleMaterialIds.filter((materialId) =>
    selectedMaterialIds.includes(materialId),
  ).length;
  const allVisibleSelected =
    visibleMaterialIds.length > 0 && selectedVisibleCount === visibleMaterialIds.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;
  const visibleUnextractedIds = visibleMaterials
    .filter(
      (material) =>
        isMaterialParseReady(material) &&
        !isMaterialExtracted(material, catalog) &&
        !pendingDraftCountByMaterial.has(material.materialId.trim().toUpperCase()),
    )
    .map((material) => material.materialId)
    .filter(Boolean);
  const conflictsActive =
    canvasMode === "research" &&
    activeFilter === "conflict" &&
    activeDomain === "all" &&
    !focusMaterialId;
  void selectedEntryId;
  return (
    <nav
      aria-label={RESEARCH_COPY.zonesLabel}
      data-surface="rail"
      className="flex min-h-0 w-full min-w-0 max-w-full flex-1 flex-col gap-2 overflow-hidden rounded-xl border border-sidebar-border bg-app-shell p-3"
      onDragOver={(event) => {
        if (!onFilesDropped || !event.dataTransfer?.types?.includes("Files")) return;
        event.preventDefault();
      }}
      onDrop={(event) => {
        if (!onFilesDropped) return;
        const dropped = Array.from(event.dataTransfer?.files ?? []);
        if (dropped.length === 0) return;
        event.preventDefault();
        onFilesDropped(dropped);
      }}
    >
      <div className="flex shrink-0 items-center gap-1.5 rounded-md border bg-background px-2 py-1.5">
        <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          value={navQuery}
          onChange={(event) => onNavQuery(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-caption outline-none placeholder:text-muted-foreground"
          placeholder={RESEARCH_COPY.navSearch}
          aria-label={RESEARCH_COPY.navSearch}
        />
        {navQuery ? (
          <button
            type="button"
            aria-label={RESEARCH_COPY.navSearchClear}
            onClick={() => onNavQuery("")}
            className={cn("shrink-0 rounded-sm text-muted-foreground hover:text-foreground", focusRing())}
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <section aria-label={RESEARCH_COPY.navEvidenceTitle} className="flex min-h-0 min-w-0 max-w-full flex-1 flex-col gap-1 overflow-x-hidden overflow-y-auto pr-0.5">
        <h3 data-nav-evidence-header title={RESEARCH_COPY.navEvidenceHint} className="flex min-w-0 items-center gap-1.5 text-label font-semibold">
          <span data-nav-evidence-title className="min-w-0 flex-1 break-words">{RESEARCH_COPY.navEvidenceTitle}</span>
          <span
            data-nav-evidence-hint
            role="img"
            aria-label={RESEARCH_COPY.navEvidenceHint}
            title={RESEARCH_COPY.navEvidenceHint}
            className="flex size-4 shrink-0 cursor-help items-center justify-center text-muted-foreground"
          >
            <Info className="size-3.5" aria-hidden="true" />
          </span>
          <Badge data-material-count variant="outline" className="shrink-0 tabular-nums">{stats.materials}</Badge>
          <button
            type="button"
            data-import-open
            aria-label={RESEARCH_COPY.importResourceOpen}
            title={RESEARCH_COPY.importResourceOpen}
            onClick={onOpenImport}
            className={cn(
              "flex size-5 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/60 hover:text-foreground",
              focusRing(),
            )}
          >
            <FolderGit className="size-3" aria-hidden="true" />
          </button>
          {catalog.materials.length > 0 ? (
            <button
              type="button"
              data-deliver-open
              aria-label={RESEARCH_COPY.deliverOpen}
              aria-expanded={deliverOpen}
              aria-controls="research-deliver-panel"
              title={RESEARCH_COPY.deliverOpen}
              onClick={(event) => onOpenDeliver(event.currentTarget)}
              className={cn(
                "flex size-5 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/60 hover:text-foreground",
                focusRing(),
              )}
            >
              <Plus className="size-3" aria-hidden="true" />
            </button>
          ) : null}
        </h3>
        {catalog.materials.length > 0 ? (
          <div data-material-select-toolbar className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-0.5">
            <div className="flex min-w-0 items-center gap-1">
              <Checkbox
                id="research-material-select-all"
                checked={allVisibleSelected}
                indeterminate={someVisibleSelected}
                disabled={visibleMaterialIds.length === 0}
                onCheckedChange={(checked) => onSelectMaterials(visibleMaterialIds, checked === true)}
                aria-label={RESEARCH_COPY.materialSelectAll}
              />
              <span className="whitespace-nowrap text-caption text-muted-foreground">{RESEARCH_COPY.materialSelectAll}</span>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-select-unextracted
              className="shrink-0"
              disabled={visibleUnextractedIds.length === 0}
              title={RESEARCH_COPY.materialSelectScopeHint}
              onClick={() => onSelectMaterials(visibleUnextractedIds, true)}
            >
              {RESEARCH_COPY.materialSelectAllUnextracted}
            </Button>
            {selectedMaterialIds.length > 0 ? (
              <span
                data-selection-count
                className="ml-auto shrink-0 text-caption tabular-nums text-muted-foreground"
              >
                {RESEARCH_COPY.materialSelectionCount(selectedMaterialIds.length)}
              </span>
            ) : null}
          </div>
        ) : null}
        {catalog.materials.length > 0 ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1 px-0.5" role="group" aria-label={RESEARCH_COPY.evidence.aggregateLabel}>
            {(["material", "topic", "speaker"] as MaterialAggregateMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                data-aggregate={mode}
                aria-pressed={aggregateMode === mode}
                onClick={() => onAggregateMode(mode)}
                className={cn(
                  "rounded-md px-1.5 py-0.5 text-caption transition-colors duration-150 motion-reduce:transition-none",
                  aggregateMode === mode ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted/40",
                  focusRing(),
                )}
              >
                {RESEARCH_COPY.evidence.aggregateModes[mode]}
              </button>
            ))}
            <select
              data-material-status-filter
              aria-label={RESEARCH_COPY.evidence.statusFilterLabel}
              value={materialStatusFilter}
              onChange={(event) => onMaterialStatusFilter(event.target.value as MaterialStatusFilter)}
              className="ml-auto shrink-0 rounded-md border bg-background px-1 py-0.5 text-caption"
            >
              <option value="all">{RESEARCH_COPY.evidence.statusFilterAll}</option>
              <option value="ready">{RESEARCH_COPY.evidence.parseStatuses.ready}</option>
              <option value="parsing">{RESEARCH_COPY.evidence.parseStatuses.parsing}</option>
              <option value="importing">{RESEARCH_COPY.evidence.parseStatuses.importing}</option>
              <option value="failed">{RESEARCH_COPY.evidence.parseStatuses.failed}</option>
            </select>
          </div>
        ) : null}
        {catalog.materials.length === 0 ? (
          <p data-materials-empty className="text-caption text-muted-foreground">
            {RESEARCH_COPY.navMaterialsEmpty}
          </p>
        ) : visibleMaterials.length === 0 ? (
          <p data-materials-empty className="text-caption text-muted-foreground">
            {RESEARCH_COPY.materialEmpty}
          </p>
        ) : aggregateMode !== "material" ? (
          <div data-material-grouped className="grid min-w-0 grid-cols-1 gap-1.5">
            {materialGroups.map((group) => (
              <section key={group.key} data-material-group={group.key} className="grid min-w-0 grid-cols-1 gap-0.5">
                <h4 className="flex min-w-0 items-center justify-between gap-1 px-0.5 text-caption font-medium text-muted-foreground">
                  <span className="min-w-0 truncate">{group.title}</span>
                  <span className="shrink-0 tabular-nums">{group.count}</span>
                </h4>
                <ul className="grid min-w-0 grid-cols-1 gap-0.5">
                  {group.materials.map((material) => (
                    <li key={`${group.key}:${material.docId ?? material.materialId}`} className="min-w-0">
                      <button
                        type="button"
                        data-material={material.materialId}
                        aria-pressed={focusMaterialId === material.materialId && canvasMode === "research"}
                        onClick={() => onSelectMaterial(material)}
                        className={cn(
                          navRowClass,
                          focusRing(),
                          "min-w-0 flex-1 items-start",
                          focusMaterialId === material.materialId && canvasMode === "research" && navRowActive,
                        )}
                      >
                        <span className="min-w-0 flex-1 break-words">
                          <span className="mr-1 font-mono text-muted-foreground">{material.materialId}</span>
                          {materialDisplayName(material)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ) : (
          <ul aria-label={RESEARCH_COPY.navEvidenceTitle} className="grid min-w-0 grid-cols-1 gap-0.5">
            {visibleMaterials.map((material) => {
              const active = focusMaterialId === material.materialId && canvasMode === "research";
              const draftPendingCount =
                pendingDraftCountByMaterial.get(material.materialId.trim().toUpperCase()) ?? 0;
              const draftPending = draftPendingCount > 0;
              const extracted = isMaterialExtracted(material, catalog);
              const extractionState = draftPending
                ? "draft-pending"
                : extracted
                  ? "extracted"
                  : "unextracted";
              const extractionLabel = draftPending
                ? RESEARCH_COPY.materialDraftPendingBadge
                : extracted
                  ? RESEARCH_COPY.materialExtractedBadge
                  : RESEARCH_COPY.materialUnextractedBadge;
              const selected = Boolean(material.materialId && selectedMaterialIds.includes(material.materialId));
              return (
                <li key={material.docId ?? material.materialId} className="min-w-0">
                            <div className="flex min-w-0 items-start gap-1">
                              <Checkbox
                                className="ml-1 mt-1.5"
                                checked={selected}
                                disabled={!material.materialId}
                                onCheckedChange={(checked) =>
                                  onToggleMaterialSelection(material.materialId, checked === true)
                                }
                                aria-label={RESEARCH_COPY.materialSelectLabel(
                                  material.materialId || materialDisplayName(material),
                                )}
                              />
                              <button
                                type="button"
                                data-material={material.materialId}
                                aria-pressed={active}
                                title={`${material.materialId} ${materialDisplayName(material)}`.trim()}
                                onClick={() => onSelectMaterial(material)}
                                className={cn(navRowClass, focusRing(), "min-w-0 flex-1 items-start", active && navRowActive)}
                              >
                                <span className="min-w-0 flex-1">
                                  <span className="flex min-w-0 items-start gap-1">
                                    <span
                                      data-extraction-state={extractionState}
                                      data-draft-pending-count={draftPending ? draftPendingCount : undefined}
                                      title={extractionLabel}
                                      className={cn(
                                        "mt-0.5 inline-flex shrink-0 items-center",
                                        draftPending
                                          ? "text-warning"
                                          : extracted
                                            ? "text-success"
                                            : "text-info",
                                      )}
                                    >
                                      {draftPending ? (
                                        <Clock className="size-3.5" aria-hidden="true" />
                                      ) : extracted ? (
                                        <CircleCheck className="size-3.5" aria-hidden="true" />
                                      ) : (
                                        <CircleDashed className="size-3.5" aria-hidden="true" />
                                      )}
                                      <span className="sr-only">{extractionLabel}</span>
                                    </span>
                                    <span className="min-w-0 flex-1">
                                      <span className="line-clamp-2 min-w-0 break-words">
                                        <span className="mr-1 font-mono text-muted-foreground">{material.materialId}</span>
                                        {materialDisplayName(material)}
                                      </span>
                                      <span data-parse-status={parseMaterialMeta(material).status} className="mt-0.5 block text-caption text-muted-foreground">
                                        {parseMaterialMeta(material).status}
                                        {(parseMaterialMeta(material).status === "导入中" || parseMaterialMeta(material).status === "解析中")
                                          ? ` · ${parseMaterialMeta(material).progress}%`
                                          : ""}
                                      </span>
                                    </span>
                                  </span>
                                </span>
                              </button>
                            </div>
                          </li>
                        );
                      })}
          </ul>
        )}
      </section>

      <section
        aria-label={RESEARCH_COPY.navOutputsTitle}
        data-nav-outputs
        className="flex min-h-0 max-h-[45%] min-w-0 shrink-0 flex-col gap-1 overflow-hidden border-t pt-2"
      >
        <h3 className="flex min-w-0 shrink-0 items-center gap-1.5 text-label font-semibold">
          <span className="min-w-0 flex-1 break-words">{RESEARCH_COPY.navOutputsTitle}</span>
        </h3>
        <ul className="grid min-h-0 min-w-0 grid-cols-1 gap-0.5 overflow-y-auto pr-0.5">
          <li className="min-w-0">
            <button
              type="button"
              data-domain="all"
              aria-pressed={activeDomain === "all" && !focusMaterialId && canvasMode === "research" && !conflictsActive}
              onClick={() => onSelectDomain("all")}
              className={cn(
                navOutputRowClass,
                activeDomain === "all" && !focusMaterialId && canvasMode === "research" && !conflictsActive && navRowActive,
              )}
            >
              <span className="min-w-0 flex-1 truncate">{RESEARCH_COPY.scopeAll}</span>
            </button>
          </li>
          {CORE_RESEARCH_DOMAINS.map((domain) => {
            const count = domainEntries(catalog, domain.key).length;
            const active = activeDomain === domain.key && !focusMaterialId && canvasMode === "research";
            return (
              <li key={domain.key} className="min-w-0">
                <button
                  type="button"
                  data-domain={domain.key}
                  aria-pressed={active}
                  onClick={() => onSelectDomain(domain.key)}
                  className={cn(navOutputRowClass, active && navRowActive)}
                >
                  <span className="shrink-0 font-mono text-caption text-muted-foreground">{domain.code}</span>
                  <span className="min-w-0 flex-1 truncate">{domain.title}</span>
                  <Badge variant="outline" className="shrink-0 tabular-nums">{RESEARCH_COPY.navEntryCount(count)}</Badge>
                </button>
              </li>
            );
          })}
          <li className="min-w-0">
            <button
              type="button"
              data-domain="conflict"
              aria-pressed={conflictsActive}
              onClick={onSelectConflicts}
              className={cn(navOutputRowClass, conflictsActive && navRowActive)}
            >
              <span className="min-w-0 flex-1 truncate">{RESEARCH_COPY.navConflicts}</span>
              <Badge variant="outline" className="shrink-0 tabular-nums">{stats.conflicts}</Badge>
            </button>
          </li>
          <li className="min-w-0">
            <button
              type="button"
              data-domain="output"
              onClick={onSelectOutput}
              className={cn(navOutputRowClass, canvasMode === "output" && navRowActive)}
            >
              <span className="min-w-0 flex-1 truncate">{RESEARCH_COPY.zoneLabels.requirements}</span>
              <Badge variant="outline" className="shrink-0 tabular-nums">{candidateCount}</Badge>
            </button>
          </li>
          <li className="min-w-0">
            <button
              type="button"
              data-domain="deliverable"
              aria-pressed={canvasMode === "deliverable"}
              onClick={onSelectDeliverable}
              className={cn(navOutputRowClass, canvasMode === "deliverable" && navRowActive)}
            >
              <span className="min-w-0 flex-1 truncate">{RESEARCH_COPY.deliverable.navTitle}</span>
              <Badge variant="outline" className="shrink-0 tabular-nums">{deliverableCount}</Badge>
            </button>
          </li>
          <li className="min-w-0">
            <button
              type="button"
              data-domain="other"
              aria-pressed={activeDomain === "other" && !focusMaterialId && canvasMode === "research"}
              onClick={() => onSelectDomain("other")}
              className={cn(
                navOutputRowClass,
                activeDomain === "other" && !focusMaterialId && canvasMode === "research" && navRowActive,
              )}
            >
              <span className="min-w-0 flex-1 truncate">{OTHER_DOMAIN.title}</span>
              <Badge variant="outline" className="shrink-0 tabular-nums">
                {domainEntries(catalog, "other").length}
              </Badge>
            </button>
          </li>
        </ul>
      </section>

      <p
        data-material-drop-hint
        className="shrink-0 break-words rounded-md border border-dashed px-2 py-1.5 text-caption text-muted-foreground"
      >
        {RESEARCH_COPY.dropHint}
      </p>
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Center structured canvas
// ---------------------------------------------------------------------------

function StructuredCanvas({
  wsId,
  catalog,
  extractingMaterialIds,
  onCancelExtractMaterial,
  onCancelImport,
  onLiveStateReset,
  changes,
  view,
  onView,
  diffEnabled,
  changedCount,
  filterCounts,
  filter,
  onFilter,
  activeDomain,
  focusMaterial,
  focusLinkedCount,
  groups,
  collapsed,
  onToggleGroup,
  selectedEntryId,
  onSelectEntry,
  onToggleLock,
  onArbitrate,
  onIgnore,
  onStartCreate,
  onStartCreateOpenQuestion,
  onStartEdit,
  onSelectEntryId,
  onLocateEntry,
  onOpenEvidence,
  onGoDocsAnalysis,
  onCreateCandidate,
  refreshKnowledgeBase,
  onExtractMaterial,
  query,
  onClearQuery,
  onFocusDrop,
  onOpenImport,
  topActions,
  emptyZone,
  focusAnchor,
  chrome = "full",
  listRef,
}: {
  wsId: string;
  catalog: ProjectKnowledgeBase;
  extractingMaterialIds: readonly string[];
  onCancelExtractMaterial: (materialId: string) => void;
  onCancelImport?: (materialId: string) => void;
  onLiveStateReset?: (materialId: string) => void;
  changes: Readonly<Record<string, EntryChangeInfo>>;
  view: CanvasView;
  onView: (view: CanvasView) => void;
  diffEnabled: boolean;
  changedCount: number;
  filterCounts: Record<ChangeFilter, number>;
  filter: ChangeFilter;
  onFilter: (filter: ChangeFilter) => void;
  activeDomain: ResearchDomainKey | "all";
  focusMaterial: KnowledgeBaseMaterial | null;
  focusLinkedCount: number;
  groups: EntryGroup[];
  collapsed: Record<string, boolean>;
  onToggleGroup: (key: string) => void;
  selectedEntryId: string | null;
  onSelectEntry: (row: CanvasEntry) => void;
  onToggleLock: (row: CanvasEntry) => void;
  onArbitrate: (row: CanvasEntry, input: string | ArbitrateInput) => void;
  onIgnore: (row: CanvasEntry) => void;
  onStartCreate: (domain: ResearchDomain) => void;
  onStartCreateOpenQuestion: () => void;
  onStartEdit: (row: CanvasEntry) => void;
  onSelectEntryId: (entryId: string) => void;
  onLocateEntry: (entryId: string) => void;
  onOpenEvidence: (row: CanvasEntry) => void;
  onGoDocsAnalysis: () => void;
  onCreateCandidate: (row: CanvasEntry) => void;
  refreshKnowledgeBase: () => void;
  onExtractMaterial: (material: DraftMaterialInput) => void;
  query: string;
  onClearQuery: () => void;
  onFocusDrop: (mode?: DeliverMode, trigger?: HTMLElement | null) => void;
  focusAnchor?: string | null;
  onOpenImport: () => void;
  topActions: React.ReactNode;
  /** Which zone owns the empty canvas: evidence keeps its cold-start card. */
  emptyZone: "materials" | "knowledge";
  /** "list" renders only the scrolling list body (the knowledge nav owns the header). */
  chrome?: "full" | "list";
  /** Scroll container of the list body, used to reset the scroll position. */
  listRef?: React.Ref<HTMLDivElement>;
}) {
  const knowledgeTotal = catalog.knowledge.reduce(
    (total, category) => total + category.entries.length,
    0,
  );
  const domainTitle = focusMaterial
    ? RESEARCH_COPY.canvasVerify(focusMaterial.name || focusMaterial.materialId)
    : activeDomain === "all"
      ? RESEARCH_COPY.scopeAll
      : RESEARCH_DOMAINS.find((domain) => domain.key === activeDomain)?.title ?? RESEARCH_COPY.scopeAll;
  const trimmedQuery = query.trim();
  const activeDomainMeta = RESEARCH_DOMAINS.find((domain) => domain.key === activeDomain) ?? null;
  const [expandedDeprecatedGroups, setExpandedDeprecatedGroups] = useState<Record<string, boolean>>({});

  const coldStartEntries: {
    key: string;
    title: string;
    hint: string;
    mode?: DeliverMode;
    importResources?: boolean;
  }[] = [
    {
      key: "upload",
      title: RESEARCH_COPY.coldStartUploadTitle,
      hint: RESEARCH_COPY.coldStartUploadHint,
      mode: "file",
    },
    {
      key: "paste",
      title: RESEARCH_COPY.coldStartPasteTitle,
      hint: RESEARCH_COPY.coldStartPasteHint,
      mode: "text",
    },
    {
      key: "import",
      title: RESEARCH_COPY.coldStartImportTitle,
      hint: RESEARCH_COPY.coldStartImportHint,
      mode: "file",
    },
    {
      key: "resource-import",
      title: RESEARCH_COPY.coldStartResourceImportTitle,
      hint: RESEARCH_COPY.coldStartResourceImportHint,
      importResources: true,
    },
  ];

  const listBody = (
    <>
          {view === "cards" && focusMaterial ? (
            <MaterialDetail
              wsId={wsId}
              catalog={catalog}
              material={focusMaterial}
              extracting={extractingMaterialIds.includes(focusMaterial.materialId.trim().toUpperCase())}
              refreshKnowledgeBase={refreshKnowledgeBase}
              onExtractMaterial={onExtractMaterial}
              onCancelExtract={() => onCancelExtractMaterial(focusMaterial.materialId)}
              onCancelImport={() => onCancelImport?.(focusMaterial.materialId)}
              onLiveStateReset={() => onLiveStateReset?.(focusMaterial.materialId)}
              onSelectEntryId={onSelectEntryId}
              highlightAnchor={focusAnchor}
            />
          ) : null}

          {groups.length === 0 && !(view === "cards" && focusMaterial) ? (
            <div
              data-zone-canvas-empty={emptyZone}
              className="grid min-h-40 place-items-center rounded-xl border border-dashed p-6 text-center text-caption text-muted-foreground"
            >
              {trimmedQuery ? (
                <div className="grid max-w-sm justify-items-center gap-2">
                  <p>{RESEARCH_COPY.searchEmpty(trimmedQuery)}</p>
                  <Button type="button" size="xs" variant="outline" onClick={onClearQuery}>
                    {RESEARCH_COPY.resetSearch}
                  </Button>
                </div>
              ) : emptyZone === "knowledge" && knowledgeTotal === 0 ? (
                <div data-zone-empty="knowledge" className="grid max-w-md justify-items-center gap-2">
                  <p className="text-title-sm font-semibold text-foreground">
                    {RESEARCH_COPY.zoneEmpty.knowledge.title}
                  </p>
                  <p className="text-caption text-muted-foreground">
                    {RESEARCH_COPY.zoneEmpty.knowledge.hint}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      data-zone-empty-add-material
                      onClick={(event) => onFocusDrop("text", event.currentTarget)}
                    >
                      {RESEARCH_COPY.zoneEmpty.knowledge.addMaterial}
                    </Button>
                    {activeDomainMeta ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onStartCreate(activeDomainMeta)}
                      >
                        <Plus aria-hidden="true" />
                        {RESEARCH_COPY.addEntry}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : filter !== "all" ? (
                <div className="grid max-w-sm justify-items-center gap-2">
                  <p>{RESEARCH_COPY.filterEmpty}</p>
                  {filter === "conflict" ? (
                    <Button type="button" size="xs" variant="outline" onClick={onStartCreateOpenQuestion}>
                      <Plus aria-hidden="true" />
                      {RESEARCH_COPY.addOpenQuestion}
                    </Button>
                  ) : null}
                  <Button type="button" size="xs" variant="outline" onClick={() => onFilter("all")}>
                    {RESEARCH_COPY.clearFilter}
                  </Button>
                </div>
              ) : focusMaterial ? (
                <p>{RESEARCH_COPY.materialLinkedKnowledgeEmpty}</p>
              ) : emptyZone === "materials" && catalog.materials.length === 0 ? (
                <div data-coldstart className="grid w-full max-w-2xl gap-4 rounded-xl border border-dashed border-surface-border bg-background p-5 text-left">
                  <div className="grid justify-items-center gap-2 text-center">
                    <p className="font-medium text-foreground">{RESEARCH_COPY.emptyDropTitle}</p>
                    <p>{RESEARCH_COPY.emptyDropHint}</p>
                  </div>
                  <div role="group" aria-label={RESEARCH_COPY.coldStartEntriesLabel} className="grid gap-2 sm:grid-cols-2">
                    {coldStartEntries.map((entry) => (
                      <button
                        key={entry.key}
                        type="button"
                        data-coldstart-entry={entry.key}
                        aria-label={entry.title}
                        onClick={(event) => {
                          if (entry.importResources) onOpenImport();
                          else onFocusDrop(entry.mode, event.currentTarget);
                        }}
                        className={cn(
                          "grid min-w-0 gap-1.5 rounded-lg border border-surface-border bg-surface p-3 text-left shadow-[var(--surface-shadow)] transition-colors duration-150 motion-reduce:transition-none hover:border-primary/40",
                          focusRing(),
                        )}
                      >
                        <span className="min-w-0 text-label font-medium text-foreground">{entry.title}</span>
                        <span className="text-caption text-muted-foreground">{entry.hint}</span>
                      </button>
                    ))}
                  </div>
                  <div className="flex justify-center">
                    <Button type="button" size="sm" data-primary-deliver onClick={(event) => onFocusDrop("text", event.currentTarget)}>
                      {RESEARCH_COPY.emptyDropCta}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="grid max-w-sm justify-items-center gap-2">
                  <p>{RESEARCH_COPY.knowledgeEmpty}</p>
                  {activeDomainMeta ? (
                    <Button type="button" size="xs" variant="outline" onClick={() => onStartCreate(activeDomainMeta)}>
                      <Plus aria-hidden="true" />
                      {RESEARCH_COPY.addEntry}
                    </Button>
                  ) : null}
                </div>
              )}
            </div>
          ) : view === "graph" ? (
            <GraphView
              groups={groups}
              changes={changes}
              selectedEntryId={selectedEntryId}
              onLocateEntry={onLocateEntry}
            />
          ) : (
            <div className="grid min-w-0 grid-cols-1 gap-3">
              {groups.map((group) => {
                const isCollapsed = collapsed[group.key] ?? false;
                const deprecatedRows = group.rows.filter((row) => row.entry.status === "已废弃");
                const activeRows = group.rows.filter((row) => row.entry.status !== "已废弃");
                const foldDeprecated = filter === "all" && !trimmedQuery && deprecatedRows.length > 0;
                const deprecatedExpanded =
                  expandedDeprecatedGroups[group.key] === true ||
                  deprecatedRows.some((row) => row.entry.id === selectedEntryId);
                const primaryRows = foldDeprecated ? activeRows : group.rows;
                const renderCard = (row: CanvasEntry) => (
                  <li key={row.entry.id}>
                    <KnowledgeCard
                      row={row}
                      catalog={catalog}
                      change={changes[row.entry.id] ?? null}
                      diffEnabled={diffEnabled}
                      selected={selectedEntryId === row.entry.id}
                      onSelect={() => onSelectEntry(row)}
                      onToggleLock={() => onToggleLock(row)}
                      onArbitrate={(input) => onArbitrate(row, input)}
                      onIgnore={() => onIgnore(row)}
                      onEdit={() => onStartEdit(row)}
                      onOpenEvidence={() => onOpenEvidence(row)}
                      onGoDocsAnalysis={onGoDocsAnalysis}
                      onCreateCandidate={() => onCreateCandidate(row)}
                    />
                  </li>
                );
                return (
                  <section key={group.key} data-group={group.key} data-surface="canvas" className="min-w-0 rounded-xl border border-surface-border bg-background p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        aria-expanded={!isCollapsed}
                        onClick={() => onToggleGroup(group.key)}
                        className={cn("flex min-w-0 items-center gap-1.5 rounded-md text-left text-body font-semibold text-foreground", focusRing())}
                      >
                        <ChevronRight
                          className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none", !isCollapsed && "rotate-90")}
                          aria-hidden="true"
                        />
                        <span className="shrink-0 font-mono text-caption text-muted-foreground">{group.domain.code}</span>
                        <span className="truncate">{group.domain.title}</span>
                        <Badge variant="outline" className="shrink-0 tabular-nums">{RESEARCH_COPY.expandedCount(group.rows.length)}</Badge>
                      </button>
                      {group.key !== "conflict" ? (
                        <Button type="button" size="xs" variant="outline" onClick={() => onStartCreate(group.domain)}>
                          <Plus aria-hidden="true" />
                          {RESEARCH_COPY.addEntry}
                        </Button>
                      ) : (
                        <Button type="button" size="xs" variant="outline" onClick={onStartCreateOpenQuestion}>
                          <Plus aria-hidden="true" />
                          {RESEARCH_COPY.addOpenQuestion}
                        </Button>
                      )}
                    </div>
                    {!isCollapsed ? (
                      <>
                        {primaryRows.length > 0 ? (
                          <ul className="mt-3 grid gap-2">{primaryRows.map(renderCard)}</ul>
                        ) : null}
                        {foldDeprecated ? (
                          <div className={cn("grid gap-2", primaryRows.length > 0 && "mt-3")}>
                            <button
                              type="button"
                              data-deprecated-fold={group.key}
                              aria-expanded={deprecatedExpanded}
                              aria-label={RESEARCH_COPY.deprecatedFoldLabel(deprecatedRows.length, deprecatedExpanded)}
                              onClick={() =>
                                setExpandedDeprecatedGroups((current) => ({
                                  ...current,
                                  [group.key]: !deprecatedExpanded,
                                }))
                              }
                              className={cn(
                                "flex w-fit items-center gap-1.5 rounded-md border border-dashed border-surface-border px-2.5 py-1.5 text-caption text-muted-foreground transition-colors duration-150 motion-reduce:transition-none hover:text-foreground",
                                focusRing(),
                              )}
                            >
                              <ChevronDown
                                className={cn(
                                  "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                                  !deprecatedExpanded && "-rotate-90",
                                )}
                                aria-hidden="true"
                              />
                              <span>{RESEARCH_COPY.deprecatedFold(deprecatedRows.length)}</span>
                              <span className="font-medium text-foreground">
                                {deprecatedExpanded ? RESEARCH_COPY.deprecatedFoldCollapse : RESEARCH_COPY.deprecatedFoldExpand}
                              </span>
                            </button>
                            {deprecatedExpanded ? (
                              <ul data-deprecated-rows={group.key} className="grid gap-2">
                                {deprecatedRows.map(renderCard)}
                              </ul>
                            ) : null}
                          </div>
                        ) : null}
                      </>
                    ) : null}
                  </section>
                );
              })}
            </div>
          )}
    </>
  );

  return (
    <section
      aria-label={RESEARCH_COPY.overviewTitle}
      className={cn(
        "flex min-h-0 w-full min-w-0 max-w-full flex-col gap-3",
        chrome === "list" ? "h-full overflow-hidden" : "overflow-y-auto pr-0.5",
      )}
    >
      {chrome === "full" ? (
        <CanvasHeader
          domainTitle={domainTitle}
          focusMaterial={focusMaterial}
          focusLinkedCount={focusLinkedCount}
          view={view}
          onView={onView}
          topActions={topActions}
          filter={filter}
          filterCounts={filterCounts}
          onFilter={onFilter}
          diffEnabled={diffEnabled}
          changedCount={changedCount}
          hasMaterials={catalog.materials.length > 0}
        />
      ) : null}
      {chrome === "list" ? (
        <div data-knowledge-list ref={listRef} className="min-h-0 flex-1 overflow-y-auto pr-0.5">
          {listBody}
        </div>
      ) : (
        listBody
      )}
    </section>
  );
}

function graphStatusMeta(
  entry: KnowledgeBaseEntry,
  state: EntryReviewState,
): { key: EntryReviewState | "pending"; label: string } {
  if (state === "conflict") return { key: "conflict", label: RESEARCH_COPY.conflictBadge };
  if (entry.status === "已废弃") return { key: "deprecated", label: RESEARCH_COPY.knowledgeDeprecatedBadge };
  if (state === "confirmed") return { key: "confirmed", label: RESEARCH_COPY.lockedBadge };
  return { key: "pending", label: RESEARCH_COPY.knowledgePendingBadge };
}

function GraphView({
  groups,
  changes,
  selectedEntryId,
  onLocateEntry,
}: {
  groups: EntryGroup[];
  changes: Readonly<Record<string, EntryChangeInfo>>;
  selectedEntryId: string | null;
  onLocateEntry: (entryId: string) => void;
}) {
  return (
    <div data-graph-view className="grid gap-3 rounded-xl border border-surface-border bg-page-canvas p-4">
      <div className="flex items-center gap-2 text-caption text-muted-foreground">
        <Workflow className="size-4" aria-hidden="true" />
        {RESEARCH_COPY.viewGraph}
      </div>
      <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
        {groups.map((group) => (
          <section
            key={group.key}
            data-graph-domain={group.domain.key}
            className="grid content-start gap-2 rounded-lg border border-surface-border bg-background p-2.5"
          >
            <h3 className="flex min-w-0 items-center justify-between gap-2 text-label font-semibold">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 font-mono text-caption text-muted-foreground">{group.domain.code}</span>
                <span className="min-w-0 break-words">{group.domain.title}</span>
              </span>
              <Badge variant="outline" data-graph-domain-count={group.domain.key} className="shrink-0 tabular-nums">
                {RESEARCH_COPY.expandedCount(group.rows.length)}
              </Badge>
            </h3>
            <ul className="grid gap-1.5">
              {group.rows.map((row) => {
                const state = entryReviewState(row.entry, changes[row.entry.id] ?? null);
                const status = graphStatusMeta(row.entry, state);
                const changeLabel = reviewStateLabel(state);
                const selected = selectedEntryId === row.entry.id;
                return (
                  <li key={row.entry.id}>
                    <button
                      type="button"
                      data-graph-node={row.entry.id}
                      data-graph-status={status.key}
                      aria-pressed={selected}
                      onClick={() => onLocateEntry(row.entry.id)}
                      className={cn(
                        "grid w-full min-w-0 gap-1.5 rounded-md border px-2 py-2 text-left transition-colors duration-150 motion-reduce:transition-none hover:border-primary/40",
                        focusRing(),
                        selected
                          ? "border-primary/60 border-l-2 border-l-primary bg-primary/10 text-primary"
                          : "border-surface-border bg-surface hover:bg-muted/30",
                        status.key === "deprecated" && !selected && "opacity-70",
                      )}
                    >
                      <span className="flex min-w-0 items-start gap-1.5">
                        <span className="shrink-0 font-mono text-caption text-muted-foreground">{row.entry.id}</span>
                        <span className={cn("min-w-0 break-words text-caption", selected ? "font-medium" : "font-medium text-foreground")}>
                          {row.entry.title}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-1">
                        <Badge
                          variant="outline"
                          data-graph-status-badge={status.key}
                          className={cn(
                            "shrink-0 text-caption",
                            status.key === "pending" && "border-warning/50 bg-warning/10 text-foreground",
                            status.key === "conflict" && "border-warning/60 bg-warning/15 text-foreground",
                            status.key === "deprecated" && "text-muted-foreground",
                          )}
                        >
                          {status.label}
                        </Badge>
                        {changeLabel && status.key !== "conflict" ? (
                          <Badge variant="secondary" data-graph-change-badge={state} className="shrink-0 text-caption">
                            {changeLabel}
                          </Badge>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function ConflictDiffColumns({ diff }: { diff: EntryConflictDiff }) {
  const columns: { key: "existing" | "incoming"; title: string; side: EntryConflictDiff["existing"] }[] = [
    { key: "existing", title: RESEARCH_COPY.conflictExistingTitle, side: diff.existing },
    { key: "incoming", title: RESEARCH_COPY.conflictIncomingTitle, side: diff.incoming },
  ];
  return (
    <div data-conflict-diff className="grid gap-2 sm:grid-cols-2">
      {columns.map((column) => (
        <section
          key={column.key}
          data-conflict-column={column.key}
          aria-label={column.title}
          className="grid content-start gap-1 rounded-md border border-warning/40 bg-background/70 p-2"
        >
          <h5 className="text-caption font-semibold text-foreground">{column.title}</h5>
          <p className="break-words text-caption font-medium text-foreground">{column.side.title || "—"}</p>
          <p className="whitespace-pre-wrap break-words text-caption text-foreground">
            {column.side.content || "—"}
          </p>
          {column.side.condition || column.side.action || column.side.exception ? (
            <dl className="grid gap-0.5 text-caption text-muted-foreground">
              {column.side.condition ? <div><dt className="inline font-medium">{RESEARCH_COPY.conflictFieldCondition}</dt><dd className="inline">{column.side.condition}</dd></div> : null}
              {column.side.action ? <div><dt className="inline font-medium">{RESEARCH_COPY.conflictFieldAction}</dt><dd className="inline">{column.side.action}</dd></div> : null}
              {column.side.exception ? <div><dt className="inline font-medium">{RESEARCH_COPY.conflictFieldException}</dt><dd className="inline">{column.side.exception}</dd></div> : null}
            </dl>
          ) : null}
          {column.side.source ? (
            <p className="break-words text-caption text-muted-foreground">{`来源：${column.side.source}`}</p>
          ) : null}
        </section>
      ))}
    </div>
  );
}

function KnowledgeCard({
  row,
  catalog,
  change,
  diffEnabled,
  selected,
  onSelect,
  onToggleLock,
  onArbitrate,
  onIgnore,
  onEdit,
  onOpenEvidence,
  onGoDocsAnalysis,
  onCreateCandidate,
}: {
  row: CanvasEntry;
  catalog: ProjectKnowledgeBase;
  change: EntryChangeInfo | null;
  diffEnabled: boolean;
  selected: boolean;
  onSelect: () => void;
  onToggleLock: () => void;
  onArbitrate: (input: string | ArbitrateInput) => void;
  onIgnore: () => void;
  onEdit: () => void;
  onOpenEvidence: () => void;
  onGoDocsAnalysis: () => void;
  onCreateCandidate: () => void;
}) {
  const { entry, domain } = row;
  const kind = researchEntryChangeKind(entry, change);
  const review = entryReviewState(entry, change);
  const locked = isLockedEntry(entry);
  const deprecated = entry.status === "已废弃";
  const conflict = kind === "conflict";
  const dim = diffEnabled && (kind === "locked" || kind === "stable");
  const evidenceCount = evidenceForEntry(catalog, entry).length;
  const capsule = entrySourceCapsule(catalog, entry);
  const conflictDiff = conflict ? buildEntryConflictDiff(entry, change) : null;
  const categoryCode = domain.code === "OQ" ? "RULE" : domain.code;
  const reviewLabel = reviewStateLabel(review);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const cardRef = useRef<HTMLElement>(null);
  const collapsible = shouldCollapseEntryBody(entry, domain.key);
  const showBody = !collapsible || detailsOpen;

  useEffect(() => {
    if (!selected) return;
    const node = cardRef.current;
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "nearest" });
    }
  }, [selected]);

  return (
    <article
      ref={cardRef}
      data-entry={entry.id}
      data-kind={kind}
      data-review-state={review}
      data-selected={selected}
      data-surface="card"
      className={cn(
        "rounded-xl border border-surface-border bg-surface p-3 shadow-[var(--surface-shadow)] transition-colors duration-150 motion-reduce:transition-none focus-within:border-primary/50",
        conflict && "border-warning/60 border-l-2 border-l-warning bg-warning/10",
        selected && "border-primary/70 border-l-2 border-l-primary bg-primary/5 ring-1 ring-primary/25",
        dim && "opacity-60",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <button
          type="button"
          onClick={onSelect}
          aria-pressed={selected}
          className={cn("flex min-w-0 flex-1 items-center gap-1.5 rounded-md text-left", focusRing())}
        >
          <span className="shrink-0 font-mono text-caption text-muted-foreground">{entry.id}</span>
          <span className="min-w-0 truncate text-label font-semibold">{entry.title}</span>
        </button>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Badge variant="outline" data-asset-category={categoryCode} className="font-mono">
            {categoryCode}
          </Badge>
          {reviewLabel ? (
            <Badge
              variant={conflict ? "outline" : "secondary"}
              data-review-status={review}
              className={cn(conflict && "border-warning/60 bg-warning/15 text-foreground")}
            >
              {conflict ? <AlertTriangle className="mr-1 size-3" aria-hidden="true" /> : null}
              {reviewLabel}
            </Badge>
          ) : null}
          <EntryStatusBadge entry={entry} change={change} />
          {locked ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-label={RESEARCH_COPY.unlockAction}
              title={RESEARCH_COPY.lockHint}
              onClick={onToggleLock}
            >
              <Lock aria-hidden="true" />
              {RESEARCH_COPY.unlockAction}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="mt-2 grid gap-1.5">
        {showBody ? (
          <>
            {domain.key === "rule" || row.domain.code === "OQ" ? <RuleBody entry={entry} /> : null}
            {domain.key === "flow" ? <FlowBody entry={entry} /> : null}
            {domain.key === "mod" && row.domain.code !== "OQ" ? <ModuleBody content={entry.content} /> : null}
            {domain.key === "const" ? <ConstBody entry={entry} /> : null}
          </>
        ) : (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.cardBodyCollapsedHint}</p>
        )}
        {collapsible ? (
          <button
            type="button"
            data-body-toggle={entry.id}
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((value) => !value)}
            className={cn(
              "flex w-fit items-center gap-1 rounded-md text-caption font-medium text-primary hover:underline",
              focusRing(),
            )}
          >
            <ChevronDown
              className={cn(
                "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                !detailsOpen && "-rotate-90",
              )}
              aria-hidden="true"
            />
            {detailsOpen ? RESEARCH_COPY.cardCollapseDetails : RESEARCH_COPY.cardExpandDetails}
          </button>
        ) : null}
      </div>

      {entry.arbitration ? (
        <p className="mt-1 text-caption text-muted-foreground">
          {`${RESEARCH_COPY.entryArbitrationLabel}${entry.arbitration}${entry.arbitratedAt ? `（${entry.arbitratedAt}）` : ""}`}
        </p>
      ) : null}

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
        <button
          type="button"
          data-source-anchor={entry.id}
          data-source-material={capsule.materialId ?? undefined}
          data-card-evidence={entry.id}
          aria-label={RESEARCH_COPY.evidenceDrawerOpen(entry.id)}
          title={capsule.meta ? `${capsule.label} · ${RESEARCH_COPY.evidenceDrawerOpen(entry.id)}` : RESEARCH_COPY.evidenceDrawerOpen(entry.id)}
          onClick={onOpenEvidence}
          className={cn(
            "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border bg-background px-2 py-0.5 text-caption text-foreground transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
            focusRing(),
          )}
        >
          <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 truncate">{capsule.label}</span>
          {evidenceCount > 1 ? (
            <span className="shrink-0 text-muted-foreground">{RESEARCH_COPY.cardEvidenceCount(evidenceCount)}</span>
          ) : null}
        </button>
        {entry.confirmedBy ? <span>{`${RESEARCH_COPY.entryConfirmedBy}${entry.confirmedBy}`}</span> : null}
      </div>

      {conflict && conflictDiff ? (
        <div role="alert" data-conflict-block className="mt-2 grid gap-2 rounded-lg border border-warning/50 bg-warning/10 p-2">
          <p className="flex items-center gap-1.5 text-caption font-medium text-foreground">
            <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
            {RESEARCH_COPY.conflictArbitrationTitle}
          </p>
          {conflictDiff.degraded ? (
            <p data-conflict-degraded className="text-caption text-muted-foreground">
              {RESEARCH_COPY.conflictOldMissing}
            </p>
          ) : (
            <>
              <ConflictDiffColumns diff={conflictDiff} />
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  data-arbitrate="adopt_new"
                  onClick={() =>
                    onArbitrate({
                      decision: RESEARCH_COPY.conflictAdoptNew,
                      decisionCode: "adopt_new",
                      entry: entryToDraft(entry),
                    })
                  }
                >
                  <Check aria-hidden="true" />
                  {RESEARCH_COPY.conflictAdoptNew}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-arbitrate="keep_existing"
                  onClick={() =>
                    onArbitrate({
                      decision: RESEARCH_COPY.conflictKeepExisting,
                      decisionCode: "keep_existing",
                    })
                  }
                >
                  {RESEARCH_COPY.conflictKeepExisting}
                </Button>
                <Button type="button" size="xs" variant="outline" onClick={() => onArbitrate(RESEARCH_COPY.conflictMerge)}>
                  {RESEARCH_COPY.conflictMerge}
                </Button>
              </div>
            </>
          )}
        </div>
      ) : null}

      <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5 border-t pt-2">
        {!locked && !deprecated ? (
          <Button
            type="button"
            size="xs"
            data-quick-action="confirm"
            aria-label={`${RESEARCH_COPY.cardConfirmAdopt} ${entry.id}`}
            onClick={onToggleLock}
          >
            <Check aria-hidden="true" />
            {RESEARCH_COPY.cardConfirmAdopt}
          </Button>
        ) : null}
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-quick-action="edit"
          aria-label={`${RESEARCH_COPY.knowledgeEditEntry} ${entry.id}`}
          onClick={onEdit}
        >
          {RESEARCH_COPY.knowledgeEditEntry}
        </Button>
        {!locked && !deprecated ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-quick-action="ignore"
            aria-label={`${RESEARCH_COPY.cardIgnore} ${entry.id}`}
            onClick={onIgnore}
          >
            <Ban aria-hidden="true" />
            {RESEARCH_COPY.cardIgnore}
          </Button>
        ) : null}
        <Button type="button" size="xs" variant="outline" aria-label={`${RESEARCH_COPY.cardCreateCandidate} ${entry.id}`} onClick={onCreateCandidate}>
          {RESEARCH_COPY.cardCreateCandidate}
        </Button>
        {isOpenQuestion(entry) ? (
          <Button type="button" size="xs" variant="outline" aria-label={`${RESEARCH_COPY.knowledgeAnalyzeEntry} ${entry.id}`} onClick={onGoDocsAnalysis}>
            <ArrowRight aria-hidden="true" />
            {RESEARCH_COPY.knowledgeAnalyzeEntry}
          </Button>
        ) : null}
      </div>

    </article>
  );
}

function RuleBody({ entry }: { entry: KnowledgeBaseEntry }) {
  const triple = ruleTripleForEntry(entry);
  const blocks = [
    { label: "IF", text: triple.condition, className: "border-blue-400/40 bg-blue-500/5 text-blue-700 dark:text-blue-300" },
    { label: "THEN", text: triple.action, className: "border-emerald-400/40 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300" },
    { label: "ELSE", text: triple.exception, className: "border-amber-400/40 bg-amber-500/5 text-amber-700 dark:text-amber-300" },
  ].filter((block) => block.text.length > 0);
  if (!triple.structured || blocks.length === 0) {
    return <p className="whitespace-pre-wrap break-words text-label text-muted-foreground">{entry.content}</p>;
  }
  return (
    <div className="grid gap-1.5">
      {blocks.map((block, index) => (
        <div key={block.label} className="flex flex-wrap items-start gap-1.5">
          {index > 0 ? <ArrowRight className="mt-1 size-3 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
          <p className={cn("min-w-0 flex-1 rounded-md border px-2 py-1.5 text-label", block.className)}>
            <span className="mr-1.5 font-mono text-caption font-semibold">{block.label}</span>
            {block.text.join("；")}
          </p>
        </div>
      ))}
    </div>
  );
}

function FlowBody({ entry }: { entry: KnowledgeBaseEntry }) {
  const steps = flowStepsForEntry(entry);
  if (steps.main.length === 0 && steps.exception.length === 0) {
    return <p className="whitespace-pre-wrap break-words text-label text-muted-foreground">{entry.content}</p>;
  }
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center gap-1">
        {steps.main.map((step, index) => (
          <span key={`${step}-${index}`} className="flex items-center gap-1">
            {index > 0 ? <ArrowRight className="size-3 text-muted-foreground" aria-hidden="true" /> : null}
            <span className="rounded-md border bg-muted/40 px-2 py-1 text-caption">{step}</span>
          </span>
        ))}
      </div>
      {steps.exception.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 rounded-md border border-dashed border-orange-500/50 px-2 py-1.5">
          <span className="text-caption font-medium text-orange-600 dark:text-orange-400">{RESEARCH_COPY.flowExceptionBranch}</span>
          {steps.exception.map((step, index) => (
            <span key={`${step}-${index}`} className="text-caption text-muted-foreground">{index > 0 ? " / " : ""}{step}</span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ModuleBody({ content }: { content: string }) {
  const { summary, items } = parseModuleContent(content);
  return (
    <div className="grid gap-1.5">
      {summary ? (
        <p data-module-summary className="whitespace-pre-wrap break-words text-label text-muted-foreground">
          {summary}
        </p>
      ) : null}
      {items.length > 0 ? (
        <ol data-module-items className="grid gap-1 sm:grid-cols-2">
          {items.map((item, index) => (
            <li
              key={`${item}-${index}`}
              data-module-item={index + 1}
              className="flex min-w-0 items-start gap-1.5 rounded-md border bg-background/60 px-2 py-1 text-caption"
            >
              <span
                aria-hidden="true"
                className="mt-px inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-caption text-muted-foreground"
              >
                {index + 1}
              </span>
              <span className="min-w-0 break-words">{item}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function ConstBody({ entry }: { entry: KnowledgeBaseEntry }) {
  const meta = constraintMetaForEntry(entry);
  const impactClass = meta.impact === "高" ? "text-destructive" : meta.impact === "中" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground";
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline">{meta.category}</Badge>
        <Badge variant="outline" className={impactClass}>{RESEARCH_COPY.constraintImpact(meta.impact)}</Badge>
      </div>
      <p className="whitespace-pre-wrap break-words text-label text-muted-foreground">{entry.content}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Right Agent rail + temporary evidence drawer
// ---------------------------------------------------------------------------

interface EvidencePanelProps {
  wsId: string;
  projectId: string;
  assistantAgentId?: string | null;
  assistantPicker?: ReactNode;
  delivering?: boolean;
  catalog: ProjectKnowledgeBase;
  selectedRow: CanvasEntry | null;
  focusMaterial: KnowledgeBaseMaterial | null;
  resolvedContext: ResolvedResearchContext;
  onRemoveContextMaterial: (materialId: string) => void;
  onAddContextMaterial: (materialId: string) => void;
  onOpenDeliver: (note: string, trigger?: HTMLElement | null) => void;
  refreshKnowledgeBase: () => void;
  onOpenEvidenceMaterial: (
    materialId: string,
    options?: { quote?: string; start?: number; end?: number; label?: string },
  ) => void;
  onOpenEvidenceCitation: (citation: AssistantCitation) => void;
  pendingDrafts: DraftKnowledgeEntry[];
  setPendingDrafts: React.Dispatch<React.SetStateAction<DraftKnowledgeEntry[]>>;
  onLocateEntry: (entryId: string) => void;
  evidenceTarget: EvidenceTarget | null;
  onCloseEvidence: () => void;
  onOpenEvidenceRef: (ref: EvidenceRef) => void;
  onOpenDocs: () => void;
  agentTimeouts?: ResearchAgentTimeouts;
  /** Selected knowledge page detail; when passed the rail shows detail/assistant tabs. */
  detail?: ReactNode;
  /** True shows the detail, false shows the assistant (both stay mounted). */
  detailOpen?: boolean;
  onShowDetail?: () => void;
  onShowAssistant?: () => void;
}

function EvidencePanel({
  wsId,
  projectId,
  assistantAgentId,
  assistantPicker,
  delivering,
  catalog,
  selectedRow,
  focusMaterial,
  resolvedContext,
  onRemoveContextMaterial,
  onAddContextMaterial,
  onOpenDeliver,
  refreshKnowledgeBase,
  onOpenEvidenceMaterial,
  onOpenEvidenceCitation,
  pendingDrafts,
  setPendingDrafts,
  onLocateEntry,
  evidenceTarget,
  onCloseEvidence,
  onOpenEvidenceRef,
  onOpenDocs,
  agentTimeouts,
  detail,
  detailOpen = false,
  onShowDetail,
  onShowAssistant,
}: EvidencePanelProps) {
  const entryDocId = selectedRow
    ? selectedRow.category.documents.find((doc) => selectedRow.entry.sourceDocIds.includes(doc.id))?.id ??
      selectedRow.category.documents[0]?.id ??
      null
    : null;
  const entryDocTitle = selectedRow
    ? selectedRow.category.documents.find((doc) => doc.id === entryDocId)?.title ??
      selectedRow.category.title
    : null;
  const indexDoc = catalog.tree.indexDoc;
  const fallbackTraceDoc = catalog.knowledge.find((category) => category.documents.length > 0)
    ?.documents[0] ?? null;
  const targetDoc = entryDocId
    ? { id: entryDocId, title: entryDocTitle ?? RESEARCH_COPY.knowledgeTitle }
    : focusMaterial?.docId
      ? { id: focusMaterial.docId, title: `${focusMaterial.materialId} ${materialDisplayName(focusMaterial)}` }
      : indexDoc
        ? { id: indexDoc.id, title: indexDoc.title }
        : fallbackTraceDoc
          ? { id: fallbackTraceDoc.id, title: fallbackTraceDoc.title }
          : null;
  const contextRef = selectedRow
    ? selectedRow.entry.id
    : focusMaterial
      ? focusMaterial.materialId
      : targetDoc?.title ?? "调研追问助手";
  const previewMaterialName = focusMaterial
    ? focusMaterial.name || focusMaterial.materialId
    : null;

  return (
    <aside
      aria-label={RESEARCH_COPY.agentRailTitle}
      data-surface="rail"
      data-agent-rail
      className="relative flex h-[75vh] max-h-[620px] min-h-0 min-w-0 flex-col gap-3 overflow-hidden rounded-xl border border-sidebar-border bg-app-shell p-3 lg:h-auto lg:max-h-none"
    >
      {detail ? (
        <div
          role="group"
          aria-label={RESEARCH_COPY.knowledge.rightRailTabsLabel}
          className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/60 p-0.5"
        >
          <button
            type="button"
            data-right-tab="detail"
            aria-pressed={detailOpen}
            onClick={onShowDetail}
            className={cn(
              "min-w-0 flex-1 truncate rounded-md px-2 py-1 text-caption transition-colors duration-150 motion-reduce:transition-none",
              detailOpen
                ? "bg-background font-medium text-foreground shadow-[var(--surface-shadow)]"
                : "text-muted-foreground",
              focusRing(),
            )}
          >
            {RESEARCH_COPY.knowledge.rightTabDetail}
          </button>
          <button
            type="button"
            data-right-tab="assistant"
            aria-pressed={!detailOpen}
            onClick={onShowAssistant}
            className={cn(
              "min-w-0 flex-1 truncate rounded-md px-2 py-1 text-caption transition-colors duration-150 motion-reduce:transition-none",
              !detailOpen
                ? "bg-background font-medium text-foreground shadow-[var(--surface-shadow)]"
                : "text-muted-foreground",
              focusRing(),
            )}
          >
            {RESEARCH_COPY.knowledge.rightTabAssistant}
          </button>
        </div>
      ) : null}
      <div
        data-assistant-panel
        hidden={Boolean(detail) && detailOpen}
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col gap-3",
          detail && detailOpen && "hidden",
        )}
      >
        <div className="grid min-w-0 shrink-0 grid-cols-1 gap-1">
          <h2 className="flex min-w-0 items-center gap-1.5 text-label font-semibold">
            <span className="min-w-0 flex-1 break-words">{RESEARCH_COPY.agentRailTitle}</span>
          </h2>
          <p className="min-w-0 break-words text-caption text-muted-foreground">{RESEARCH_COPY.agentRailHint}</p>
        </div>
        <AssistantPanel
          key={projectId}
          wsId={wsId}
          projectId={projectId}
          assistantAgentId={assistantAgentId}
          assistantPicker={assistantPicker}
          delivering={delivering}
          catalog={catalog}
          refreshKnowledgeBase={refreshKnowledgeBase}
          contextRef={contextRef}
          targetDoc={targetDoc}
          resolvedContext={resolvedContext}
          previewMaterialName={previewMaterialName}
          onRemoveContextMaterial={onRemoveContextMaterial}
          onAddContextMaterial={onAddContextMaterial}
          onOpenDeliver={onOpenDeliver}
          onOpenEvidenceMaterial={onOpenEvidenceMaterial}
          onOpenEvidenceCitation={onOpenEvidenceCitation}
          pendingDrafts={pendingDrafts}
          setPendingDrafts={setPendingDrafts}
          onLocateEntry={onLocateEntry}
          onOpenDocs={onOpenDocs}
          agentTimeouts={agentTimeouts}
        />
      </div>
      {evidenceTarget ? (
        <EvidenceDrawer
          key={`${evidenceTarget.entryId ?? evidenceTarget.materialId ?? "evidence"}:${evidenceTarget.quote ?? ""}:${evidenceTarget.start ?? ""}`}
          catalog={catalog}
          target={evidenceTarget}
          onClose={onCloseEvidence}
          onOpenRef={onOpenEvidenceRef}
        />
      ) : null}
      {detail ? (
        <div
          data-knowledge-detail
          hidden={!detailOpen}
          className={cn(
            "min-h-0 min-w-0 flex-1 overflow-y-auto pr-0.5",
            !detailOpen && "hidden",
          )}
        >
          {detail}
        </div>
      ) : null}
    </aside>
  );
}

function resolveEvidenceMaterials(
  catalog: ProjectKnowledgeBase,
  target: EvidenceTarget,
): KnowledgeBaseMaterial[] {
  if (target.entryId) {
    const entry = catalog.knowledge
      .flatMap((category) => category.entries)
      .find((item) => item.id === target.entryId);
    if (!entry) return [];
    return [...evidenceForEntry(catalog, entry)];
  }
  if (target.materialId) {
    const wanted = target.materialId.trim().toUpperCase();
    const material = catalog.materials.find(
      (item) => item.materialId.trim().toUpperCase() === wanted,
    );
    return material ? [material] : [];
  }
  return [];
}

function EvidenceDrawer({
  catalog,
  target,
  onClose,
  onOpenRef,
}: {
  catalog: ProjectKnowledgeBase;
  target: EvidenceTarget;
  onClose: () => void;
  onOpenRef?: (ref: EvidenceRef) => void;
}) {
  const materials = useMemo(() => resolveEvidenceMaterials(catalog, target), [catalog, target]);
  const preferredId = target.materialId?.trim().toUpperCase() ?? null;
  const [selectedMaterialId, setSelectedMaterialId] = useState<string | null>(preferredId);
  const activeKey = (() => {
    if (
      selectedMaterialId &&
      materials.some((material) => material.materialId.trim().toUpperCase() === selectedMaterialId)
    ) {
      if (!preferredId || selectedMaterialId !== preferredId) return selectedMaterialId;
    }
    if (
      preferredId &&
      materials.some((material) => material.materialId.trim().toUpperCase() === preferredId)
    ) {
      return preferredId;
    }
    return materials[0]?.materialId.trim().toUpperCase() ?? null;
  })();
  const activeMaterial =
    materials.find((material) => material.materialId.trim().toUpperCase() === activeKey) ?? null;
  const resolvedRef = activeMaterial
    ? refFromCitation(activeMaterial, {
        id: activeMaterial.materialId,
        quote: target.quote,
        start: target.start,
        end: target.end,
      })
    : null;
  const resolvedEvidence = resolvedRef ? resolveEvidenceRef(catalog, resolvedRef) : null;
  const backRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    backRef.current?.focus();
    return () => {
      if (previous && document.contains(previous)) previous.focus();
    };
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    if (!focusable || focusable.length === 0) return;
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const title = target.entryTitle
    ? `${target.entryId ?? ""} ${target.entryTitle}`.trim()
    : target.label ?? activeMaterial?.materialId ?? RESEARCH_COPY.evidenceDrawerTitle;
  const entry = target.entryId
    ? catalog.knowledge
        .flatMap((category) => category.entries)
        .find((item) => item.id.trim().toUpperCase() === target.entryId!.trim().toUpperCase()) ?? null
    : null;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="false"
      aria-label={RESEARCH_COPY.evidenceDrawerTitle}
      data-evidence-drawer
      onKeyDown={handleKeyDown}
      className="absolute inset-0 z-20 flex min-h-0 flex-col gap-2 overflow-y-auto rounded-xl border border-sidebar-border bg-app-shell p-3 shadow-[var(--surface-shadow)]"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          ref={backRef}
          type="button"
          data-evidence-back
          onClick={onClose}
          className={cn(
            "inline-flex items-center gap-1 rounded-md border bg-background px-2.5 py-1 text-caption font-medium text-foreground transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
            focusRing(),
          )}
        >
          {RESEARCH_COPY.evidenceDrawerBack}
        </button>
        <span className="min-w-0 truncate text-caption font-medium text-muted-foreground">{title}</span>
      </div>
      {entry ? (
        <section
          data-evidence-entry={entry.id}
          className="grid gap-1 rounded-lg border bg-background p-3"
        >
          <span className="text-caption font-medium text-muted-foreground">
            {RESEARCH_COPY.evidenceDrawerEntryContentLabel}
          </span>
          <p
            data-evidence-entry-content
            className="whitespace-pre-wrap break-words text-caption text-foreground"
          >
            {entry.content}
          </p>
        </section>
      ) : null}
      {materials.length === 0 ? (
        <p role="status" className="text-caption text-muted-foreground">
          {RESEARCH_COPY.evidenceDrawerNoMaterial}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-caption text-muted-foreground">
              {RESEARCH_COPY.evidenceDrawerRelated(materials.length)}
            </span>
            {materials.map((material) => {
              const key = material.materialId.trim().toUpperCase();
              const active = activeKey === key;
              return (
                <button
                  key={material.docId ?? material.materialId}
                  type="button"
                  data-evidence-material={material.materialId}
                  aria-pressed={active}
                  onClick={() => setSelectedMaterialId(key)}
                  className={cn(
                    "flex items-center gap-1 rounded-md border px-2 py-1 text-caption transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
                    focusRing(),
                    active
                      ? "border-primary/40 bg-primary/10 font-medium text-primary"
                      : "bg-background text-muted-foreground",
                  )}
                >
                  <span className="max-w-36 truncate">{materialDisplayName(material)}</span>
                </button>
              );
            })}
          </div>
          {resolvedEvidence ? (
            <EvidenceReferenceCard evidence={resolvedEvidence} onOpen={onOpenRef} />
          ) : null}
          {activeMaterial ? (
            <EvidencePreview
              material={activeMaterial}
              catalog={catalog}
              highlight={{
                quote: target.quote,
                start: target.start,
                end: target.end,
              }}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

function resolveHighlightRange(
  body: string,
  highlight?: { quote?: string; start?: number; end?: number },
): { start: number; end: number } | null {
  if (!highlight) return null;
  const quote = highlight.quote?.trim() ?? "";
  if (quote) {
    const index = body.indexOf(quote);
    if (index >= 0) return { start: index, end: index + quote.length };
    return null;
  }
  if (
    typeof highlight.start === "number" &&
    typeof highlight.end === "number" &&
    highlight.start >= 0 &&
    highlight.end > highlight.start
  ) {
    const chars = Array.from(body);
    if (highlight.end <= chars.length) {
      const start = chars.slice(0, highlight.start).join("").length;
      const end = start + chars.slice(highlight.start, highlight.end).join("").length;
      return { start, end };
    }
  }
  return null;
}

function EvidencePreview({
  material,
  docId,
  catalog,
  highlight,
}: {
  material?: KnowledgeBaseMaterial | null;
  docId?: string | null;
  catalog: ProjectKnowledgeBase;
  highlight?: { quote?: string; start?: number; end?: number };
}) {
  const resolved =
    material ??
    (docId ? catalog.materials.find((item) => item.docId === docId) ?? null : null);
  const targetDocId = resolved?.docId ?? docId ?? null;
  const query = useQuery({
    queryKey: ["custom-requirements", "material-doc", "evidence", targetDocId ?? "none"],
    queryFn: () => api.getDoc(targetDocId!),
    enabled: Boolean(targetDocId),
    staleTime: 0,
  });
  const body = resolved?.searchableText ?? query.data?.content ?? "";
  const attachments = query.data ? parseMaterialAttachments(query.data.content) : [];
  const range = resolveHighlightRange(body, highlight);
  return (
    <div data-evidence-preview className="grid gap-2 rounded-lg border bg-muted/20 p-3">
      {query.isLoading ? (
        <p role="status" className="flex items-center gap-2 text-caption text-muted-foreground">
          <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {RESEARCH_COPY.loadingKnowledgeBase}
        </p>
      ) : null}
      {body ? (
        range ? (
          <p
            data-evidence-body
            data-evidence-highlighted="true"
            className="whitespace-pre-wrap break-words rounded-md bg-background px-2 py-1.5 text-caption"
          >
            {body.slice(0, range.start)}
            <mark
              data-evidence-highlight
              aria-label={RESEARCH_COPY.evidenceHighlightLabel}
              className="rounded-sm bg-warning/40 px-0.5 font-medium text-foreground"
            >
              {body.slice(range.start, range.end)}
            </mark>
            {body.slice(range.end)}
          </p>
        ) : (
          <p
            data-evidence-body
            className="whitespace-pre-wrap break-words rounded-md bg-background px-2 py-1.5 text-caption"
          >
            {body}
          </p>
        )
      ) : attachments.length === 0 ? (
        <p className="text-caption text-muted-foreground">{RESEARCH_COPY.evidenceBodyEmpty}</p>
      ) : null}
      {body || !query.isLoading ? (
        <p
          data-evidence-status={range ? "highlighted" : "opened"}
          className="text-caption text-muted-foreground"
        >
          {range ? RESEARCH_COPY.evidenceDrawerHighlightedNote : RESEARCH_COPY.evidenceDrawerOpenedNote}
        </p>
      ) : null}
      {attachments.length > 0 ? (
        <ul className="grid gap-1">
          {attachments.map((attachment) => (
            <li key={`${attachment.name}:${attachment.url}`}>
              <a
                href={materialAttachmentHref(attachment.url)}
                target="_blank"
                rel="noreferrer"
                className={cn("break-words text-caption text-primary hover:underline", focusRing())}
              >
                {attachment.name}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Unified Agent conversation panel
// ---------------------------------------------------------------------------

type ChatIntent = ResearchAgentIntent;

interface ChatRequestSpec {
  intent: ChatIntent;
  message?: string;
  context: WorkbenchAssistantRequestContext;
}

type ConversationTurn =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "agent"; kind: "loading"; text: string }
  | { id: string; role: "agent"; kind: "error"; text: string; spec: ChatRequestSpec }
  | { id: string; role: "agent"; kind: "notice"; text: string }
  | {
      id: string;
      role: "agent";
      kind: "reply";
      question: string;
      text: string;
      grounded: boolean | null;
      citations: AssistantCitation[];
      suggestedQuestions: SuggestedQuestion[];
    }
  | { id: string; role: "agent"; kind: "drafts"; draftIds: string[]; notice: string }
  | { id: string; role: "agent"; kind: "gaps"; questions: GapQuestion[]; notice: string }
  | {
      id: string;
      role: "agent";
      kind: "docs-route";
      text: string;
      route: ResearchDocsRedirect;
    };

type DraftOutcome = { kind: "written"; entryId: string } | { kind: "ignored" };

const MAX_CONTEXT_MATERIALS = 10;

function AssistantPanel({
  wsId,
  projectId,
  assistantAgentId,
  assistantPicker,
  delivering,
  catalog,
  refreshKnowledgeBase,
  contextRef,
  targetDoc,
  resolvedContext,
  previewMaterialName,
  onRemoveContextMaterial,
  onAddContextMaterial,
  onOpenDeliver,
  onOpenEvidenceMaterial,
  onOpenEvidenceCitation,
  pendingDrafts,
  setPendingDrafts,
  onLocateEntry,
  onOpenDocs,
  agentTimeouts,
}: {
  wsId: string;
  projectId: string;
  assistantAgentId?: string | null;
  assistantPicker?: ReactNode;
  delivering?: boolean;
  catalog: ProjectKnowledgeBase;
  refreshKnowledgeBase: () => void;
  contextRef: string;
  targetDoc: { id: string; title: string } | null;
  resolvedContext: ResolvedResearchContext;
  previewMaterialName: string | null;
  onRemoveContextMaterial: (materialId: string) => void;
  onAddContextMaterial: (materialId: string) => void;
  onOpenDeliver: (note: string, trigger?: HTMLElement | null) => void;
  onOpenEvidenceMaterial: (
    materialId: string,
    options?: { quote?: string; start?: number; end?: number; label?: string },
  ) => void;
  onOpenEvidenceCitation: (citation: AssistantCitation) => void;
  pendingDrafts: DraftKnowledgeEntry[];
  setPendingDrafts: React.Dispatch<React.SetStateAction<DraftKnowledgeEntry[]>>;
  onLocateEntry: (entryId: string) => void;
  onOpenDocs: () => void;
  agentTimeouts?: ResearchAgentTimeouts;
}) {
  const queryClient = useQueryClient();
  const updateDoc = useUpdateDoc();
  const attachmentTextCacheRef = useRef(new Map<string, string>());
  const hydratingDraftRef = useRef(false);
  const [turns, setTurns] = useState<ConversationTurn[]>(() =>
    pendingDrafts.length > 0
      ? [
          {
            id: "restored-drafts",
            role: "agent",
            kind: "drafts",
            draftIds: pendingDrafts.map((draft) => draft.id),
            notice: RESEARCH_COPY.draftCardRestoredNotice,
          },
        ]
      : [],
  );
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [adoptingDraftId, setAdoptingDraftId] = useState<string | null>(null);
  const [batchAdopting, setBatchAdopting] = useState(false);
  const [draftErrors, setDraftErrors] = useState<Record<string, string>>({});
  const [draftOutcomes, setDraftOutcomes] = useState<Record<string, DraftOutcome>>({});
  const [draftConflictBusy, setDraftConflictBusy] = useState<string | null>(null);
  const [draftConflictErrors, setDraftConflictErrors] = useState<Record<string, string>>({});
  const [gapNotice, setGapNotice] = useState<string | null>(null);
  const [gapErrors, setGapErrors] = useState<Record<string, string>>({});
  const [gapWritingKey, setGapWritingKey] = useState<string | null>(null);
  const [gapAnswers, setGapAnswers] = useState<Record<string, string>>({});
  const [gapBatchWriting, setGapBatchWriting] = useState(false);
  const [editingGapKey, setEditingGapKey] = useState<string | null>(null);
  const [gapEditTitle, setGapEditTitle] = useState("");
  const [gapEditContent, setGapEditContent] = useState("");
  const [gapEdits, setGapEdits] = useState<Record<string, { title: string; content: string }>>({});
  const [suggestedOqIds, setSuggestedOqIds] = useState<Record<string, string>>({});
  const [suggestedErrors, setSuggestedErrors] = useState<Record<string, string>>({});
  const [suggestedWritingKey, setSuggestedWritingKey] = useState<string | null>(null);
  const [suggestedNotice, setSuggestedNotice] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const conversationRef = useRef<HTMLDivElement>(null);
  const materialPickerRef = useRef<HTMLDivElement>(null);
  const materialTriggerRef = useRef<HTMLSpanElement>(null);
  const scopeTriggerRef = useRef<HTMLButtonElement>(null);
  const materialSearchRef = useRef<HTMLInputElement>(null);
  const [materialPickerOpen, setMaterialPickerOpen] = useState(false);
  const [materialPickerQuery, setMaterialPickerQuery] = useState("");
  const [materialPickerActive, setMaterialPickerActive] = useState(0);
  const activeRequestRef = useRef<{
    controller: AbortController;
    turnId: string;
    canceled: boolean;
    timedOut: boolean;
  } | null>(null);
  const idSeqRef = useRef(0);
  const pendingDraftsRef = useRef<DraftKnowledgeEntry[]>(pendingDrafts);
  useEffect(() => {
    pendingDraftsRef.current = pendingDrafts;
  }, [pendingDrafts]);
  const draftCount = pendingDrafts.length;
  useEffect(() => {
    const conversation = conversationRef.current;
    if (!conversation) return;
    conversation.scrollTop = conversation.scrollHeight;
  }, [turns, draftCount, draftNotice, gapNotice, traceError]);

  useEffect(() => {
    return () => {
      const active = activeRequestRef.current;
      if (!active) return;
      active.canceled = true;
      active.controller.abort();
      activeRequestRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!materialPickerOpen) return;
    setMaterialPickerQuery("");
    setMaterialPickerActive(0);
    materialSearchRef.current?.focus();
    const onPointerDown = (event: globalThis.MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (materialPickerRef.current?.contains(target)) return;
      if (materialTriggerRef.current?.contains(target)) return;
      if (scopeTriggerRef.current?.contains(target)) return;
      setMaterialPickerOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setMaterialPickerOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [materialPickerOpen]);

  useEffect(() => {
    setMaterialPickerActive(0);
  }, [materialPickerQuery]);

  const nextId = (prefix: string) => `${prefix}-${++idSeqRef.current}`;

  const materialsByKey = useMemo(() => {
    const map = new Map<string, KnowledgeBaseMaterial>();
    for (const material of catalog.materials) {
      map.set(material.materialId.trim().toUpperCase(), material);
    }
    return map;
  }, [catalog]);

  const contextMaterials = resolvedContext.materialIds
    .map((id) => materialsByKey.get(id))
    .filter((material): material is KnowledgeBaseMaterial => Boolean(material));

  const referencedIdSet = useMemo(
    () => new Set(resolvedContext.materialIds.map((id) => id.trim().toUpperCase())),
    [resolvedContext.materialIds],
  );
  const pickerMaterials = useMemo(() => {
    const query = materialPickerQuery.trim().toLowerCase();
    if (!query) return catalog.materials;
    return catalog.materials.filter(
      (material) =>
        material.materialId.toLowerCase().includes(query) ||
        materialDisplayName(material).toLowerCase().includes(query),
    );
  }, [catalog.materials, materialPickerQuery]);
  const activePickerIndex = pickerMaterials.length
    ? Math.min(materialPickerActive, pickerMaterials.length - 1)
    : 0;

  const toggleContextMaterial = (materialId: string) => {
    const normalized = materialId.trim().toUpperCase();
    if (!normalized) return;
    if (referencedIdSet.has(normalized)) {
      onRemoveContextMaterial(normalized);
      return;
    }
    if (resolvedContext.materialIds.length >= MAX_CONTEXT_MATERIALS) return;
    onAddContextMaterial(normalized);
  };

  const applyExample = (example: string) => {
    setPrompt(example);
    setError(null);
    inputRef.current?.focus();
  };

  /**
   * Reads auto-extractable attachments already stored on the materials into
   * their 可检索文本 before extraction, so file-only materials do not need to
   * be re-uploaded or transcribed manually.
   */
  const hydrateTextAttachments = async (materialIds: readonly string[]) => {
    let updated = false;
    for (const materialId of materialIds) {
      const material = materialsByKey.get(materialId.trim().toUpperCase());
      if (!material?.docId) continue;
      const meta = parseMaterialMeta(material);
      if (meta.status === "已解析" && material.searchableText.trim()) continue;
      const attachments = material.attachments.filter(
        (attachment) =>
          isAutoExtractableAttachment(attachment.name) && Boolean(materialAttachmentId(attachment.url)),
      );
      if (attachments.length === 0) continue;
      const addition = await readStoredAttachmentsText(
        attachments,
        wsId,
        attachmentTextCacheRef.current,
      );
      if (!addition) continue;
      const nextText = appendSearchableText(material.searchableText, addition);
      if (nextText === material.searchableText.trim()) continue;
      try {
        const doc = await api.getDoc(material.docId);
        await updateDoc.mutateAsync({
          id: doc.id,
          baseRevision: doc.revision,
          content: replaceMaterialSearchableText(doc.content, nextText),
          message: `读入文本附件正文 ${attachments.map((attachment) => attachment.name).join("、")}`,
        });
        updated = true;
      } catch {
        // Stale revisions or unreadable attachments must not block extraction
        // from the text the material already has.
      }
    }
    if (updated) refreshKnowledgeBase();
    return updated;
  };

  const materialHasTextSource = (material: KnowledgeBaseMaterial) =>
    materialHasExtractionSource(material);

  const capsuleLabel =
    resolvedContext.source === "selection"
      ? RESEARCH_COPY.contextSelection(resolvedContext.materialIds.length)
      : resolvedContext.source === "reference"
        ? RESEARCH_COPY.contextReference(resolvedContext.materialIds.length)
        : resolvedContext.source === "preview"
          ? RESEARCH_COPY.contextPreview(
              previewMaterialName || resolvedContext.materialIds[0] || RESEARCH_COPY.materialNone,
            )
          : RESEARCH_COPY.contextGlobal;

  const appendNotice = (text: string) => {
    setTurns((current) => {
      const last = current[current.length - 1];
      if (last && "kind" in last && last.kind === "notice" && last.text === text) return current;
      return [...current, { id: nextId("notice"), role: "agent", kind: "notice", text }];
    });
  };

  const replaceTurn = (turnId: string, replacement: ConversationTurn[]) => {
    setTurns((current) => {
      const index = current.findIndex((turn) => turn.id === turnId);
      if (index < 0) return [...current, ...replacement];
      const next = [...current];
      next.splice(index, 1, ...replacement);
      return next;
    });
  };

  const requestContextFor = (materialIds?: readonly string[]): WorkbenchAssistantRequestContext => {
    if (materialIds !== undefined) {
      return {
        scope: "selection",
        materialIds: [...materialIds],
        entryId: contextRef,
      };
    }
    if (resolvedContext.scope === "selection") {
      return {
        scope: "selection",
        materialIds: resolvedContext.materialIds.slice(0, MAX_CONTEXT_MATERIALS),
        entryId: contextRef,
      };
    }
    if (resolvedContext.scope === "preview") {
      return {
        scope: "preview",
        materialIds: resolvedContext.materialIds.slice(0, MAX_CONTEXT_MATERIALS),
        previewMaterialId: resolvedContext.previewMaterialId ?? undefined,
        entryId: contextRef,
      };
    }
    return { scope: "global", entryId: contextRef };
  };

  const callWorkbench = async (
    spec: ChatRequestSpec,
    signal?: AbortSignal,
  ): Promise<WorkbenchAssistantReply> => {
    const materialIds = spec.context.materialIds ?? [];
    if (
      (spec.intent === "extract_drafts" || spec.intent === "gap_questions") &&
      materialIds.length > 10
    ) {
      const chunks = chunkMaterialIds(materialIds, 10);
      const entries: NonNullable<Extract<WorkbenchAssistantResult, { kind: "drafts" }>>["entries"] = [];
      const questions: GapQuestion[] = [];
      let anyAvailable = false;
      let reason = "";
      for (const chunk of chunks) {
        if (signal?.aborted) throw abortError();
        const reply = await askWorkbenchAssistant({
          projectId,
          intent: spec.intent,
          message: spec.message,
          context: {
            scope: "selection",
            materialIds: chunk,
            entryId: spec.context.entryId,
          },
          agentId: assistantAgentId ?? undefined,
          signal,
        });
        if (!reply.available) {
          reason = reply.reason;
          continue;
        }
        anyAvailable = true;
        for (const result of reply.results) {
          if (result.kind === "drafts") {
            if (result.available) entries.push(...result.entries);
            else reason = result.reason;
          } else {
            if (result.available) questions.push(...result.questions);
            else reason = result.reason;
          }
        }
      }
      if (!anyAvailable) return { available: false as const, reason: reason || "助手暂时不可用" };
      if (spec.intent === "extract_drafts") {
        return {
          available: true as const,
          intent: "extract_drafts" as const,
          reply: `已整理出 ${entries.length} 条待确认知识草稿。`,
          grounded: null,
          citations: [],
          suggestedQuestions: [],
          results: [
            { kind: "drafts" as const, available: true, reason: "", entries },
          ],
        };
      }
      return {
        available: true as const,
        intent: "gap_questions" as const,
        reply: `已识别出 ${questions.length} 条待追问缺口。`,
        grounded: null,
        citations: [],
        suggestedQuestions: [],
        results: [
          { kind: "gap_questions" as const, available: true, reason: "", questions },
        ],
      };
    }
    return askWorkbenchAssistant({
      projectId,
      intent: spec.intent,
      message: spec.message,
      context: spec.context,
      agentId: assistantAgentId ?? undefined,
      signal,
    });
  };

  const allocateDraftsForResult = async (
    entries: NonNullable<Extract<WorkbenchAssistantResult, { kind: "drafts" }>>["entries"],
    spec: ChatRequestSpec,
  ) => {
    let fresh = catalog;
    try {
      fresh = await fetchProjectKnowledgeBase(projectId);
    } catch {
      fresh = catalog;
    }
    const scope = new Set((spec.context.materialIds ?? []).map((id) => id.trim().toUpperCase()));
    const inputs: DraftMaterialInput[] = fresh.materials
      .filter((material) => scope.size === 0 || scope.has(material.materialId.trim().toUpperCase()))
      .map((material) => ({
        materialId: material.materialId,
        searchableText: material.searchableText,
        relatedRequirements: material.relatedRequirements,
      }));
    const allocated = allocateDraftEntriesForMaterials(
      fresh,
      inputs,
      entries,
      pendingDraftsRef.current,
    );
    if (allocated.length === 0) return [];
    pendingDraftsRef.current = [...pendingDraftsRef.current, ...allocated];
    setPendingDrafts(pendingDraftsRef.current);
    return allocated;
  };

  const executeRequest = async (
    spec: ChatRequestSpec,
    options: { userText?: string; replaceTurnId?: string } = {},
  ) => {
    if (sending) return;
    const docsBoundKind =
      spec.intent === "auto" && spec.message ? detectResearchDocsBoundIntent(spec.message) : null;
    if (docsBoundKind) {
      const route = researchDocsRedirect(docsBoundKind);
      const turn: ConversationTurn = {
        id: options.replaceTurnId ?? nextId("agent"),
        role: "agent",
        kind: "docs-route",
        text: route.description,
        route,
      };
      setTurns((current) => {
        if (options.replaceTurnId) {
          return current.map((item) => (item.id === options.replaceTurnId ? turn : item));
        }
        const next: ConversationTurn[] = [...current];
        if (options.userText) {
          next.push({ id: nextId("user"), role: "user", text: options.userText });
        }
        next.push(turn);
        return next;
      });
      setError(null);
      setTraceError(null);
      return;
    }
    const turnId = options.replaceTurnId ?? nextId("agent");
    const loadingText =
      spec.intent === "extract_drafts"
        ? RESEARCH_COPY.draftCardLoading
        : spec.intent === "gap_questions"
          ? RESEARCH_COPY.gapCardLoading
          : RESEARCH_COPY.agentThinking;
    const loadingTurn: ConversationTurn = { id: turnId, role: "agent", kind: "loading", text: loadingText };
    setTurns((current) => {
      if (options.replaceTurnId) {
        return current.map((turn) => (turn.id === options.replaceTurnId ? loadingTurn : turn));
      }
      const next = [...current];
      if (options.userText) next.push({ id: nextId("user"), role: "user", text: options.userText });
      next.push(loadingTurn);
      return next;
    });
    setSending(true);
    setError(null);
    setTraceError(null);
    const controller = new AbortController();
    const requestState = { controller, turnId, canceled: false, timedOut: false };
    activeRequestRef.current = requestState;
    const timeoutMs = agentTimeouts?.[spec.intent] ?? RESEARCH_AGENT_REQUEST_TIMEOUTS[spec.intent];
    const timer = setTimeout(() => {
      requestState.timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const reply = await callWorkbench(spec, controller.signal);
      if (requestState.canceled) return;
      if (requestState.timedOut) {
        replaceTurn(turnId, [
          { id: turnId, role: "agent", kind: "error", text: RESEARCH_COPY.agentTimeout, spec },
        ]);
        return;
      }
      if (!reply.available) {
        const unavailableText = `${RESEARCH_COPY.agentUnavailable}${reply.reason}`;
        replaceTurn(turnId, [
          {
            id: turnId,
            role: "agent",
            kind: "error",
            text: unavailableText,
            spec,
          },
        ]);
        if (targetDoc && spec.message) {
          try {
            await api.createDocComment(targetDoc.id, {
              content: assistantTraceComment(spec.message, unavailableText),
              anchorQuote: targetDoc.title.slice(0, 4000) || "追问助手",
              anchorPrefix: "",
              anchorSuffix: "",
            });
            await queryClient.invalidateQueries({
              queryKey: docCommentsOptions(wsId, targetDoc.id).queryKey,
            });
          } catch (traceFailure) {
            setTraceError(`${RESEARCH_COPY.assistantTraceFailed}${errorText(traceFailure)}`);
          }
        }
        return;
      }
      const generated: ConversationTurn[] = [];
      const hasResults = reply.results.length > 0;
      const showReply =
        reply.intent === "question" ||
        !hasResults ||
        reply.citations.length > 0 ||
        reply.suggestedQuestions.length > 0 ||
        reply.grounded === false;
      if (showReply) {
        generated.push({
          id: nextId("reply"),
          role: "agent",
          kind: "reply",
          question: spec.message ?? "",
          text: reply.reply,
          grounded: reply.grounded,
          citations: reply.citations,
          suggestedQuestions: reply.suggestedQuestions,
        });
      }
      for (const result of reply.results) {
        if (result.kind === "drafts") {
          if (!result.available) {
            generated.push({
              id: nextId("error"),
              role: "agent",
              kind: "error",
              text: `${RESEARCH_COPY.draftCardFailed}${result.reason}`,
              spec,
            });
            continue;
          }
          const allocated = await allocateDraftsForResult(result.entries, spec);
          generated.push({
            id: nextId("drafts"),
            role: "agent",
            kind: "drafts",
            draftIds: allocated.map((draft) => draft.id),
            notice: allocated.length === 0 ? RESEARCH_COPY.draftCardEmpty : "",
          });
        } else {
          if (!result.available) {
            generated.push({
              id: nextId("error"),
              role: "agent",
              kind: "error",
              text: `${RESEARCH_COPY.gapCardFailed}${result.reason}`,
              spec,
            });
            continue;
          }
          generated.push({
            id: nextId("gaps"),
            role: "agent",
            kind: "gaps",
            questions: result.questions,
            notice: result.questions.length === 0 ? RESEARCH_COPY.gapCardEmpty : "",
          });
        }
      }
      if (generated.length === 0) {
        generated.push({
          id: nextId("reply"),
          role: "agent",
          kind: "reply",
          question: spec.message ?? "",
          text: reply.reply,
          grounded: reply.grounded,
          citations: reply.citations,
          suggestedQuestions: reply.suggestedQuestions,
        });
      }
      replaceTurn(turnId, generated);
      if (showReply && targetDoc && spec.message) {
        try {
          await api.createDocComment(targetDoc.id, {
            content: assistantTraceComment(spec.message, reply.reply),
            anchorQuote: targetDoc.title.slice(0, 4000) || "追问助手",
            anchorPrefix: "",
            anchorSuffix: "",
          });
          await queryClient.invalidateQueries({
            queryKey: docCommentsOptions(wsId, targetDoc.id).queryKey,
          });
        } catch (traceFailure) {
          setTraceError(`${RESEARCH_COPY.assistantTraceFailed}${errorText(traceFailure)}`);
        }
      } else if (showReply && spec.message && !targetDoc) {
        setTraceError(RESEARCH_COPY.assistantTraceUnavailable);
      }
    } catch (failure) {
      if (requestState.canceled) return;
      replaceTurn(turnId, [
        {
          id: turnId,
          role: "agent",
          kind: "error",
          text: requestState.timedOut
            ? RESEARCH_COPY.agentTimeout
            : `${RESEARCH_COPY.agentRequestFailed}${errorText(failure)}`,
          spec,
        },
      ]);
    } finally {
      clearTimeout(timer);
      if (activeRequestRef.current === requestState) {
        activeRequestRef.current = null;
        setSending(false);
      }
    }
  };

  const cancelActiveRequest = () => {
    const active = activeRequestRef.current;
    if (!active) return;
    active.canceled = true;
    activeRequestRef.current = null;
    active.controller.abort();
    replaceTurn(active.turnId, [
      {
        id: active.turnId,
        role: "agent",
        kind: "notice",
        text: RESEARCH_COPY.agentCanceled,
      },
    ]);
    setSending(false);
  };

  const dismissTurn = (turnId: string) => {
    replaceTurn(turnId, []);
  };

  const deliverFromComposer = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (sending) return;
    const note = prompt.trim();
    onOpenDeliver(note, event.currentTarget);
    setPrompt("");
    setError(null);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (sending) return;
    const message = prompt.trim();
    if (!message) {
      setError(RESEARCH_COPY.assistantQuestionRequired);
      return;
    }
    setPrompt("");
    void executeRequest(
      { intent: "auto", message, context: requestContextFor() },
      { userText: message },
    );
  };

  const sendExtractChip = () => {
    if (sending || hydratingDraftRef.current) return;
    if (catalog.materials.length === 0) {
      appendNotice(RESEARCH_COPY.agentFriendlyNoMaterial);
      return;
    }
    const runExtraction = (
      materialIds: string[],
      context: WorkbenchAssistantRequestContext,
    ) => {
      hydratingDraftRef.current = true;
      void (async () => {
        try {
          await hydrateTextAttachments(materialIds);
        } finally {
          hydratingDraftRef.current = false;
        }
        void executeRequest(
          { intent: "extract_drafts", message: RESEARCH_COPY.chipExtract, context },
          { userText: RESEARCH_COPY.chipExtract },
        );
      })();
    };
    if (resolvedContext.materialIds.length > 0) {
      const materialIds = resolvedContext.materialIds;
      const scopeIds = new Set(materialIds.map((id) => id.trim().toUpperCase()));
      const pendingCount = pendingDrafts.filter((draft) =>
        scopeIds.has(draft.source.trim().toUpperCase()),
      ).length;
      if (pendingCount > 0) {
        appendNotice(RESEARCH_COPY.draftPendingExisting(pendingCount));
        return;
      }
      const scopedMaterials = materialIds
        .map((id) => materialsByKey.get(id))
        .filter((material): material is KnowledgeBaseMaterial => Boolean(material));
      if (!scopedMaterials.some((material) => materialHasTextSource(material))) {
        appendNotice(RESEARCH_COPY.assistantDraftNoSearchableText);
        return;
      }
      runExtraction(materialIds, {
        scope: resolvedContext.scope,
        materialIds,
        previewMaterialId: resolvedContext.previewMaterialId ?? undefined,
        entryId: contextRef,
      });
      return;
    }
    const unextractedAll = catalog.materials.filter((material) => !isMaterialExtracted(material, catalog));
    const pendingDraftMaterialIds = new Set(
      pendingDrafts.map((draft) => draft.source.trim().toUpperCase()).filter(Boolean),
    );
    const unextractedIds = new Set(
      unextractedAll.map((material) => material.materialId.trim().toUpperCase()),
    );
    const pendingInScope = pendingDrafts.filter((draft) =>
      unextractedIds.has(draft.source.trim().toUpperCase()),
    ).length;
    if (pendingInScope > 0) appendNotice(RESEARCH_COPY.draftPendingExisting(pendingInScope));
    const withoutPending = unextractedAll.filter(
      (material) => !pendingDraftMaterialIds.has(material.materialId.trim().toUpperCase()),
    );
    const unextracted = withoutPending
      .filter((material) => materialHasTextSource(material))
      .map((material) => material.materialId);
    if (unextracted.length === 0) {
      if (pendingInScope === 0) {
        appendNotice(
          unextractedAll.length > 0
            ? RESEARCH_COPY.assistantDraftNoSearchableText
            : RESEARCH_COPY.agentFriendlyNoUnextracted,
        );
      }
      return;
    }
    runExtraction(unextracted, {
      scope: "selection",
      materialIds: unextracted,
      entryId: contextRef,
    });
  };

  const sendGapChip = () => {
    if (sending) return;
    if (catalog.materials.length === 0) {
      appendNotice(RESEARCH_COPY.agentFriendlyNoMaterial);
      return;
    }
    const scopedMaterials =
      resolvedContext.materialIds.length > 0
        ? resolvedContext.materialIds
            .map((id) => materialsByKey.get(id))
            .filter((material): material is KnowledgeBaseMaterial => Boolean(material))
        : catalog.materials;
    if (!scopedMaterials.some((material) => material.searchableText.trim().length > 0)) {
      appendNotice(RESEARCH_COPY.assistantGapNoSearchableText);
      return;
    }
    void executeRequest(
      {
        intent: "gap_questions",
        message: RESEARCH_COPY.chipGapScan,
        context: requestContextFor(),
      },
      { userText: RESEARCH_COPY.chipGapScan },
    );
  };

  const focusAskInput = () => {
    inputRef.current?.focus();
  };

  const startEditDraft = (draft: DraftKnowledgeEntry) => {
    setEditingDraftId(draft.id);
    setEditTitle(draft.title);
    setEditContent(draft.content);
  };

  const saveEditDraft = (draftId: string) => {
    const title = editTitle.trim();
    const content = editContent.trim();
    if (!title || !content) {
      setDraftErrors((current) => ({ ...current, [draftId]: RESEARCH_COPY.assistantDraftEditInvalid }));
      return;
    }
    setPendingDrafts((current) =>
      current.map((item) => (item.id === draftId ? { ...item, title, content } : item)),
    );
    setDraftErrors((current) => {
      const next = { ...current };
      delete next[draftId];
      return next;
    });
    setEditingDraftId(null);
  };

  const removePendingDrafts = (ids: readonly string[]) => {
    const remove = new Set(ids);
    pendingDraftsRef.current = pendingDraftsRef.current.filter((item) => !remove.has(item.id));
    setPendingDrafts(pendingDraftsRef.current);
    if (editingDraftId && remove.has(editingDraftId)) setEditingDraftId(null);
  };

  const recordDraftOutcome = (draftId: string, outcome: DraftOutcome) => {
    setDraftOutcomes((current) => ({ ...current, [draftId]: outcome }));
  };

  const deleteDraft = (draftId: string) => {
    removePendingDrafts([draftId]);
    recordDraftOutcome(draftId, { kind: "ignored" });
    setDraftErrors((current) => {
      const next = { ...current };
      delete next[draftId];
      return next;
    });
    setDraftConflictErrors((current) => {
      const next = { ...current };
      delete next[draftId];
      return next;
    });
    setDraftNotice(RESEARCH_COPY.assistantDraftIgnoreNotice(draftId));
  };

  const adoptDraft = async (draft: DraftKnowledgeEntry) => {
    if (adoptingDraftId || batchAdopting || draftConflictBusy) return;
    const category = catalog.knowledge.find((item) => item.key === draft.categoryKey);
    if (!category) {
      setDraftErrors((current) => ({
        ...current,
        [draft.id]: RESEARCH_COPY.assistantDraftCategoryMissing,
      }));
      return;
    }
    const docSummary = category.documents[0];
    if (!docSummary) {
      setDraftErrors((current) => ({
        ...current,
        [draft.id]: RESEARCH_COPY.assistantDraftDocMissing,
      }));
      return;
    }
    setAdoptingDraftId(draft.id);
    setDraftNotice(null);
    setDraftErrors((current) => {
      const next = { ...current };
      delete next[draft.id];
      return next;
    });
    try {
      const doc = await api.getDoc(docSummary.id);
      await writeKnowledgeEntry({
        projectId,
        categoryKey: draft.categoryKey,
        docId: doc.id,
        baseRevision: doc.revision,
        action: "upsert",
        entry: {
          id: draft.id,
          title: draft.title,
          content: draft.content,
          source: draft.source,
          relatedRequirements: draft.relatedRequirements,
          status: "已确认",
        },
        message: `确认知识草稿入库 ${draft.id}（来源 ${draft.source}）`,
      });
      removePendingDrafts([draft.id]);
      recordDraftOutcome(draft.id, { kind: "written", entryId: draft.id });
      setDraftErrors((current) => {
        const next = { ...current };
        delete next[draft.id];
        return next;
      });
      setDraftNotice(RESEARCH_COPY.assistantDraftAdopted(draft.id));
      refreshKnowledgeBase();
    } catch (failure) {
      const conflict = isRevisionConflict(failure);
      setDraftErrors((current) => ({
        ...current,
        [draft.id]: `${conflict ? RESEARCH_COPY.assistantDraftConflict : RESEARCH_COPY.assistantDraftWriteFailed}${errorText(failure)}`,
      }));
      if (conflict) refreshKnowledgeBase();
    } finally {
      setAdoptingDraftId(null);
    }
  };

  const adoptDraftsBatch = async (draftIds: readonly string[]) => {
    if (adoptingDraftId || batchAdopting || draftConflictBusy) return;
    const items = pendingDraftsRef.current.filter((draft) => draftIds.includes(draft.id));
    const eligible = items.filter((draft) => !draft.conflictWith);
    if (eligible.length === 0) {
      setDraftNotice(RESEARCH_COPY.assistantDraftConflictFriendly);
      return;
    }
    setBatchAdopting(true);
    setDraftNotice(null);
    try {
      let fresh = catalog;
      try {
        fresh = await fetchProjectKnowledgeBase(projectId);
      } catch {
        fresh = catalog;
      }
      const groups = new Map<string, DraftKnowledgeEntry[]>();
      for (const draft of eligible) {
        const list = groups.get(draft.categoryKey);
        if (list) list.push(draft);
        else groups.set(draft.categoryKey, [draft]);
      }
      const writtenIds: string[] = [];
      const nextErrors: Record<string, string> = {};
      for (const [categoryKey, group] of groups) {
        const category = fresh.knowledge.find((item) => item.key === categoryKey);
        const docSummary = category?.documents[0];
        if (!category || !docSummary) {
          for (const draft of group) {
            nextErrors[draft.id] = category
              ? RESEARCH_COPY.assistantDraftDocMissing
              : RESEARCH_COPY.assistantDraftCategoryMissing;
          }
          continue;
        }
        try {
          const doc = await api.getDoc(docSummary.id);
          await writeKnowledgeEntry({
            projectId,
            categoryKey,
            docId: doc.id,
            baseRevision: doc.revision,
            action: "upsert",
            entries: group.map((draft) => ({
              id: draft.id,
              title: draft.title,
              content: draft.content,
              source: draft.source,
              relatedRequirements: draft.relatedRequirements,
              status: "已确认",
            })),
            message: `批量确认 ${group.length} 条知识草稿入库`,
          });
          writtenIds.push(...group.map((draft) => draft.id));
        } catch (failure) {
          const conflict = isRevisionConflict(failure);
          const message = `${conflict ? RESEARCH_COPY.assistantDraftConflict : RESEARCH_COPY.assistantDraftWriteFailed}${errorText(failure)}`;
          for (const draft of group) nextErrors[draft.id] = message;
          if (conflict) refreshKnowledgeBase();
        }
      }
      if (writtenIds.length > 0) {
        removePendingDrafts(writtenIds);
        setDraftOutcomes((current) => {
          const next = { ...current };
          for (const id of writtenIds) next[id] = { kind: "written", entryId: id };
          return next;
        });
        setDraftNotice(RESEARCH_COPY.assistantDraftBatchAdopted(writtenIds.length));
        refreshKnowledgeBase();
      }
      if (Object.keys(nextErrors).length > 0) {
        setDraftErrors((current) => ({ ...current, ...nextErrors }));
      }
    } finally {
      setBatchAdopting(false);
    }
  };

  const arbitrateDraftConflict = async (
    draft: DraftKnowledgeEntry,
    decisionCode: "adopt_new" | "keep_existing",
  ) => {
    if (draftConflictBusy || adoptingDraftId || batchAdopting) return;
    const targetId = draft.conflictWith?.trim();
    if (!targetId) return;
    setDraftConflictBusy(draft.id);
    setDraftNotice(null);
    setDraftConflictErrors((current) => {
      const next = { ...current };
      delete next[draft.id];
      return next;
    });
    try {
      const fresh = await fetchProjectKnowledgeBase(projectId);
      const category = fresh.knowledge.find((item) =>
        item.entries.some((entry) => entry.id.toUpperCase() === targetId.toUpperCase()),
      );
      const existing = category?.entries.find(
        (entry) => entry.id.toUpperCase() === targetId.toUpperCase(),
      );
      if (!category || !existing) {
        setDraftConflictErrors((current) => ({
          ...current,
          [draft.id]: RESEARCH_COPY.assistantDraftConflictTargetMissing,
        }));
        refreshKnowledgeBase();
        return;
      }
      if (category.documents.length === 0) {
        setDraftConflictErrors((current) => ({
          ...current,
          [draft.id]: RESEARCH_COPY.assistantDraftConflictDocMissing,
        }));
        return;
      }
      let doc = await api.getDoc(category.documents[0]!.id);
      for (const summary of category.documents) {
        const candidate = await api.getDoc(summary.id);
        if (hasKnowledgeEntry(candidate.content, existing.id)) {
          doc = candidate;
          break;
        }
      }
      const decision =
        decisionCode === "adopt_new"
          ? RESEARCH_COPY.conflictAdoptNew
          : RESEARCH_COPY.conflictKeepExisting;
      await writeKnowledgeEntry({
        projectId,
        categoryKey: category.key,
        docId: doc.id,
        baseRevision: doc.revision,
        action: "arbitrate",
        entryId: existing.id,
        decision,
        decisionCode,
        ...(decisionCode === "adopt_new"
          ? {
              entry: {
                id: existing.id,
                title: draft.title,
                content: draft.content,
                source: draft.source,
                relatedRequirements: [...existing.relatedRequirements],
                status: "已确认",
              },
            }
          : {}),
        message: `裁决知识草稿冲突 ${existing.id}：${decision}`,
      });
      removePendingDrafts([draft.id]);
      recordDraftOutcome(draft.id, { kind: "written", entryId: existing.id });
      setDraftNotice(RESEARCH_COPY.assistantDraftConflictResolved(decision, existing.id));
      refreshKnowledgeBase();
    } catch (failure) {
      const conflict = isRevisionConflict(failure);
      const prefix = conflict
        ? RESEARCH_COPY.assistantDraftConflict
        : decisionCode === "adopt_new"
          ? RESEARCH_COPY.assistantDraftConflictAdoptFailed
          : RESEARCH_COPY.assistantDraftConflictKeepFailed;
      setDraftConflictErrors((current) => ({
        ...current,
        [draft.id]: `${prefix}${errorText(failure)}`,
      }));
      if (conflict) refreshKnowledgeBase();
    } finally {
      setDraftConflictBusy(null);
    }
  };

  const gapQuestionWithEdit = (question: GapQuestion): GapQuestion => {
    const edit = gapEdits[gapQuestionKey(question)];
    if (!edit) return question;
    return {
      ...question,
      title: edit.title.trim() || question.title,
      content: edit.content.trim() || question.content,
    };
  };

  const startEditGap = (question: GapQuestion) => {
    const key = gapQuestionKey(question);
    const edit = gapEdits[key];
    setEditingGapKey(key);
    setGapEditTitle(edit?.title ?? question.title);
    setGapEditContent(edit?.content ?? question.content);
  };

  const saveEditGap = (question: GapQuestion) => {
    const key = gapQuestionKey(question);
    const title = gapEditTitle.trim();
    if (!title) {
      setGapErrors((current) => ({ ...current, [key]: RESEARCH_COPY.assistantGapEditInvalid }));
      return;
    }
    setGapEdits((current) => ({
      ...current,
      [key]: { title, content: gapEditContent.trim() },
    }));
    setGapErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    setEditingGapKey(null);
  };

  const removeGapQuestionsFromTurn = (turnId: string, keys: ReadonlySet<string>) => {
    setTurns((current) =>
      current.map((turn) =>
        turn.id === turnId && turn.role === "agent" && turn.kind === "gaps"
          ? {
              ...turn,
              questions: turn.questions.filter((item) => !keys.has(gapQuestionKey(item))),
            }
          : turn,
      ),
    );
  };

  const ignoreGapQuestion = (turnId: string, question: GapQuestion) => {
    const key = gapQuestionKey(question);
    removeGapQuestionsFromTurn(turnId, new Set([key]));
    setGapErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    if (editingGapKey === key) setEditingGapKey(null);
    setGapNotice(RESEARCH_COPY.assistantGapIgnoredNotice(question.title));
  };

  const persistGapQuestion = async (
    question: GapQuestion,
    answer: string,
  ): Promise<
    | { ok: true; entryId: string; action: "updated" | "created" }
    | { ok: false; error: string }
  > => {
    let updating = Boolean(question.existingOqId && question.updateable);
    try {
      const fresh = await fetchProjectKnowledgeBase(projectId);
      const target = resolveGapQuestionWriteTarget(fresh, question);
      if (!target) return { ok: false, error: RESEARCH_COPY.assistantGapCategoryMissing };
      if (target.lockedExisting) return { ok: false, error: RESEARCH_COPY.assistantGapExistingLocked };
      if (question.existingOqId && !target.existing) {
        return { ok: false, error: RESEARCH_COPY.assistantGapExistingMissing };
      }
      if (target.category.documents.length === 0) {
        return { ok: false, error: RESEARCH_COPY.assistantGapDocMissing };
      }
      let doc = await api.getDoc(target.category.documents[0]!.id);
      if (target.existing) {
        updating = true;
        for (const summary of target.category.documents) {
          const candidate = await api.getDoc(summary.id);
          if (hasKnowledgeEntry(candidate.content, target.existing.id)) {
            doc = candidate;
            break;
          }
        }
        const entry = buildUpdatedGapOpenQuestion(target.existing, question, fresh, answer);
        await writeKnowledgeEntry({
          projectId,
          categoryKey: target.category.key,
          docId: doc.id,
          baseRevision: doc.revision,
          action: "upsert",
          entryId: target.existing.id,
          entry,
          message: `助手追问更新 ${entry.id}`,
        });
        return { ok: true, entryId: entry.id, action: "updated" };
      }
      const entry = buildNewGapOpenQuestion(fresh, question, [], answer);
      if (!entry) return { ok: false, error: RESEARCH_COPY.assistantGapCategoryMissing };
      await writeKnowledgeEntry({
        projectId,
        categoryKey: target.category.key,
        docId: doc.id,
        baseRevision: doc.revision,
        action: "upsert",
        entry,
        message: `助手追问写入 ${entry.id}`,
      });
      return { ok: true, entryId: entry.id, action: "created" };
    } catch (failure) {
      const conflict = isRevisionConflict(failure);
      const prefix = conflict
        ? RESEARCH_COPY.assistantGapConflict
        : updating
          ? RESEARCH_COPY.assistantGapUpdateFailed
          : RESEARCH_COPY.assistantGapWriteFailed;
      if (conflict) refreshKnowledgeBase();
      return { ok: false, error: `${prefix}${errorText(failure)}` };
    }
  };

  const writeGapQuestion = async (turnId: string, question: GapQuestion) => {
    if (gapWritingKey || gapBatchWriting) return;
    const key = gapQuestionKey(question);
    const answer = gapAnswers[key] ?? "";
    setGapNotice(null);
    setGapErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    setGapWritingKey(key);
    try {
      const outcome = await persistGapQuestion(gapQuestionWithEdit(question), answer);
      if (!outcome.ok) {
        setGapErrors((current) => ({ ...current, [key]: outcome.error }));
        return;
      }
      removeGapQuestionsFromTurn(turnId, new Set([key]));
      setGapNotice(
        outcome.action === "updated"
          ? RESEARCH_COPY.assistantGapUpdated(outcome.entryId)
          : RESEARCH_COPY.assistantGapWritten(outcome.entryId),
      );
      refreshKnowledgeBase();
    } finally {
      setGapWritingKey(null);
    }
  };

  const writeGapQuestionsBatch = async (turnId: string, questions: readonly GapQuestion[]) => {
    if (gapWritingKey || gapBatchWriting || questions.length === 0) return;
    setGapBatchWriting(true);
    setGapNotice(null);
    const writtenKeys = new Set<string>();
    const nextErrors: Record<string, string> = {};
    try {
      for (const question of questions) {
        const key = gapQuestionKey(question);
        const outcome = await persistGapQuestion(gapQuestionWithEdit(question), gapAnswers[key] ?? "");
        if (outcome.ok) writtenKeys.add(key);
        else nextErrors[key] = outcome.error;
      }
      if (writtenKeys.size > 0) {
        removeGapQuestionsFromTurn(turnId, writtenKeys);
        setGapNotice(RESEARCH_COPY.assistantGapBatchWritten(writtenKeys.size));
        refreshKnowledgeBase();
      }
      if (Object.keys(nextErrors).length > 0) {
        setGapErrors((current) => ({ ...current, ...nextErrors }));
      }
    } finally {
      setGapBatchWriting(false);
    }
  };

  const convertSuggestedQuestion = async (item: SuggestedQuestion, askedQuestion: string) => {
    if (suggestedWritingKey) return;
    const key = suggestedQuestionKey(item.question);
    if (!key || suggestedOqIds[key]) return;
    setSuggestedNotice(null);
    setSuggestedErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    setSuggestedWritingKey(key);
    try {
      const fresh = await fetchProjectKnowledgeBase(projectId);
      const target = resolveGapQuestionWriteTarget(fresh, {
        title: item.question,
        content: "",
        gapType: "missing_rule",
        reason: item.reason,
        sources: [contextRef || "调研追问助手"],
        priority: "medium",
        existingOqId: null,
        updateable: false,
      });
      if (!target) {
        setSuggestedErrors((current) => ({
          ...current,
          [key]: RESEARCH_COPY.assistantSuggestedCategoryMissing,
        }));
        return;
      }
      if (target.lockedExisting) {
        setSuggestedErrors((current) => ({
          ...current,
          [key]: RESEARCH_COPY.assistantSuggestedExistingLocked,
        }));
        return;
      }
      if (target.existing) {
        const existingId = target.existing.id;
        setSuggestedOqIds((current) => ({ ...current, [key]: existingId }));
        setSuggestedNotice(RESEARCH_COPY.assistantSuggestedAlreadyConverted(existingId));
        refreshKnowledgeBase();
        return;
      }
      if (target.category.documents.length === 0) {
        setSuggestedErrors((current) => ({
          ...current,
          [key]: RESEARCH_COPY.assistantSuggestedDocMissing,
        }));
        return;
      }
      const doc = await api.getDoc(target.category.documents[0]!.id);
      const entry = buildSuggestedQuestionOpenQuestion(fresh, {
        question: item.question,
        reason: item.reason,
        askedQuestion,
        contextRef,
      });
      if (!entry) {
        setSuggestedErrors((current) => ({
          ...current,
          [key]: RESEARCH_COPY.assistantSuggestedCategoryMissing,
        }));
        return;
      }
      await writeKnowledgeEntry({
        projectId,
        categoryKey: target.category.key,
        docId: doc.id,
        baseRevision: doc.revision,
        action: "upsert",
        entry,
        message: `助手建议追问问句转为 OQ ${entry.id}`,
      });
      setSuggestedOqIds((current) => ({ ...current, [key]: entry.id }));
      refreshKnowledgeBase();
    } catch (failure) {
      const conflict = isRevisionConflict(failure);
      const prefix = conflict
        ? RESEARCH_COPY.assistantSuggestedConflict
        : RESEARCH_COPY.assistantSuggestedConvertFailed;
      setSuggestedErrors((current) => ({ ...current, [key]: `${prefix}${errorText(failure)}` }));
      if (conflict) refreshKnowledgeBase();
    } finally {
      setSuggestedWritingKey(null);
    }
  };

  const citationTypeLabel = (type: AssistantCitation["type"]) =>
    type === "material"
      ? RESEARCH_COPY.assistantCitationMaterial
      : type === "open_question"
        ? RESEARCH_COPY.assistantCitationOpenQuestion
        : type === "file"
          ? RESEARCH_COPY.assistantCitationFile
          : RESEARCH_COPY.assistantCitationKnowledge;

  const renderDraftsCard = (turn: Extract<ConversationTurn, { kind: "drafts" }>) => {
    const catalogEntryIds = new Map<string, string>();
    for (const category of catalog.knowledge) {
      for (const entry of category.entries) {
        catalogEntryIds.set(entry.id.trim().toUpperCase(), entry.id);
      }
    }
    const items = pendingDrafts.filter(
      (draft) =>
        turn.draftIds.includes(draft.id) &&
        !catalogEntryIds.has(draft.id.trim().toUpperCase()),
    );
    const writtenIds: string[] = [];
    const ignoredIds: string[] = [];
    const seenWritten = new Set<string>();
    for (const id of turn.draftIds) {
      const outcome = draftOutcomes[id];
      if (outcome?.kind === "ignored") {
        ignoredIds.push(id);
        continue;
      }
      const resolvedId =
        outcome?.kind === "written"
          ? outcome.entryId
          : catalogEntryIds.get(id.trim().toUpperCase());
      if (!resolvedId) continue;
      const key = resolvedId.trim().toUpperCase();
      if (seenWritten.has(key)) continue;
      seenWritten.add(key);
      writtenIds.push(resolvedId);
    }
    const hasResults = writtenIds.length > 0 || ignoredIds.length > 0;
    // Legacy drafts restored from storage are migrated into the review queue;
    // once they leave `pendingDrafts` the restored card has nothing left to show.
    if (
      items.length === 0 &&
      !hasResults &&
      turn.notice === RESEARCH_COPY.draftCardRestoredNotice
    ) {
      return null;
    }
    if (items.length === 0 && !hasResults && !turn.notice) return null;
    const groups = catalog.knowledge
      .map((category) => ({
        category,
        items: items.filter((draft) => draft.categoryKey === category.key),
      }))
      .filter((group) => group.items.length > 0);
    const draftBusy = adoptingDraftId !== null || batchAdopting || draftConflictBusy !== null;
    const title =
      items.length > 0
        ? RESEARCH_COPY.draftCardTitle(items.length)
        : hasResults
          ? RESEARCH_COPY.draftCardResultTitle(writtenIds.length, ignoredIds.length)
          : RESEARCH_COPY.draftCardTitle(0);
    return (
      <article
        key={turn.id}
        data-agent-card="drafts"
        className="grid gap-2 rounded-lg border bg-background p-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-caption font-semibold">
            {title}
          </h4>
          {items.length > 0 ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-draft-batch-adopt
              disabled={draftBusy}
              onClick={() =>
                void adoptDraftsBatch(items.map((draft) => draft.id))
              }
            >
              {batchAdopting ? (
                <LoaderCircle
                  className="size-3.5 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : (
                <CheckCheck aria-hidden="true" />
              )}
              {batchAdopting
                ? RESEARCH_COPY.assistantDraftBatchAdopting
                : RESEARCH_COPY.assistantDraftBatchAdopt}
            </Button>
          ) : null}
        </div>
        {turn.notice && (items.length > 0 || !hasResults) ? (
          <p role="status" data-draft-restored-notice className="text-caption text-muted-foreground">
            {turn.notice}
          </p>
        ) : null}
        {hasResults ? (
          <div
            data-draft-results
            role="status"
            className="grid gap-1 rounded-md border bg-muted/20 p-2 text-caption"
          >
            {writtenIds.length > 0 ? (
              <p className="flex flex-wrap items-center gap-1">
                <span className="text-muted-foreground">
                  {RESEARCH_COPY.draftCardWrittenPrefix(writtenIds.length)}
                </span>
                {writtenIds.map((entryId, index) => (
                  <span key={entryId} className="inline-flex items-center gap-1">
                    {index > 0 ? (
                      <span className="text-muted-foreground" aria-hidden="true">
                        {RESEARCH_COPY.draftCardIdSeparator}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      data-draft-result-entry={entryId}
                      title={RESEARCH_COPY.draftCardResultLocateHint}
                      onClick={() => onLocateEntry(entryId)}
                      className={cn(
                        "rounded-sm font-mono text-primary hover:underline",
                        focusRing(),
                      )}
                    >
                      {entryId}
                    </button>
                  </span>
                ))}
              </p>
            ) : null}
            {ignoredIds.length > 0 ? (
              <p data-draft-ignored className="break-words text-muted-foreground">
                {`${RESEARCH_COPY.draftCardIgnoredPrefix(ignoredIds.length)}${ignoredIds.join("、")}`}
              </p>
            ) : null}
            {writtenIds.length > 0 ? (
              <p className="text-muted-foreground">{RESEARCH_COPY.draftCardResultLocateHint}</p>
            ) : null}
          </div>
        ) : null}
        {items.length > 0 ? (
          groups.map(({ category, items: groupItems }) => (
            <section key={category.key} data-draft-group={category.key} className="grid gap-1.5">
              <h5 className="flex items-center gap-1.5 text-caption font-semibold">
                <Badge variant="outline">{category.prefix}</Badge>
                <span className="min-w-0 flex-1 truncate">{category.title}</span>
                <span className="tabular-nums text-muted-foreground">{groupItems.length}</span>
              </h5>
              <ul className="grid gap-2">
                {groupItems.map((draft) => {
                  const conflictEntry = draft.conflictWith
                    ? catalog.knowledge
                        .flatMap((item) => item.entries)
                        .find(
                          (entry) =>
                            entry.id.toUpperCase() === draft.conflictWith!.toUpperCase(),
                        ) ?? null
                    : null;
                  const conflictDiff = draft.conflictWith
                    ? buildDraftConflictDiff(conflictEntry, draft)
                    : null;
                  const conflictWriting = draftConflictBusy === draft.id;
                  return (
                    <li key={draft.id}>
                      <article data-draft={draft.id} className="grid gap-1.5 rounded-md border bg-card p-2.5">
                        {editingDraftId === draft.id ? (
                          <div className="grid gap-1.5">
                            <label htmlFor={`research-draft-title-${draft.id}`} className="sr-only">
                              {RESEARCH_COPY.assistantDraftEditTitleLabel}
                            </label>
                            <input
                              id={`research-draft-title-${draft.id}`}
                              aria-label={RESEARCH_COPY.assistantDraftEditTitleLabel}
                              value={editTitle}
                              onChange={(event) => setEditTitle(event.target.value)}
                              className={inputClass}
                            />
                            <label htmlFor={`research-draft-content-${draft.id}`} className="sr-only">
                              {RESEARCH_COPY.assistantDraftEditContentLabel}
                            </label>
                            <textarea
                              id={`research-draft-content-${draft.id}`}
                              aria-label={RESEARCH_COPY.assistantDraftEditContentLabel}
                              value={editContent}
                              onChange={(event) => setEditContent(event.target.value)}
                              rows={3}
                              className={inputClass}
                            />
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                type="button"
                                size="xs"
                                disabled={draftBusy}
                                onClick={() => saveEditDraft(draft.id)}
                              >
                                {RESEARCH_COPY.assistantDraftSaveEdit}
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                disabled={draftBusy}
                                onClick={() => setEditingDraftId(null)}
                              >
                                {RESEARCH_COPY.materialCancelEdit}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <p className="break-words text-label font-medium">
                              <span className="mr-1.5 font-mono text-caption text-muted-foreground">
                                {draft.id}
                              </span>
                              {draft.title}
                            </p>
                            <p className="whitespace-pre-wrap break-words text-caption text-muted-foreground">
                              {draft.content}
                            </p>
                          </>
                        )}
                        <p className="flex flex-wrap items-center gap-1 text-caption text-muted-foreground">
                          <span>{`${RESEARCH_COPY.assistantDraftSourceLabel}：`}</span>
                          <button
                            type="button"
                            data-draft-source={draft.source}
                            title={RESEARCH_COPY.evidenceDrawerOpen(draft.source)}
                            onClick={() => onOpenEvidenceMaterial(draft.source, { label: draft.source })}
                            className={cn(
                              "rounded-sm font-mono text-primary hover:underline",
                              focusRing(),
                            )}
                          >
                            {draft.source}
                          </button>
                        </p>
                        {draft.conflictWith && conflictDiff ? (
                          <div
                            role="alert"
                            data-draft-conflict={draft.conflictWith}
                            className="grid gap-2 rounded-md border border-warning/50 bg-warning/10 p-2"
                          >
                            <p className="flex items-center gap-1.5 text-caption font-medium text-foreground">
                              <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
                              {RESEARCH_COPY.assistantDraftConflictTitle}
                            </p>
                            {draft.conflictReason ? (
                              <p className="break-words text-caption text-foreground">
                                {`${RESEARCH_COPY.assistantDraftConflictReasonLabel}${draft.conflictReason}`}
                              </p>
                            ) : null}
                            {conflictDiff.degraded ? (
                              <p className="text-caption text-muted-foreground">
                                {RESEARCH_COPY.conflictOldMissing}
                              </p>
                            ) : null}
                            <ConflictDiffColumns diff={conflictDiff} />
                            {draftConflictErrors[draft.id] ? (
                              <ErrorLine>{draftConflictErrors[draft.id]}</ErrorLine>
                            ) : null}
                            <div className="flex flex-wrap gap-1.5">
                              <Button
                                type="button"
                                size="xs"
                                data-draft-arbitrate="adopt_new"
                                disabled={draftBusy}
                                onClick={() => void arbitrateDraftConflict(draft, "adopt_new")}
                              >
                                {conflictWriting ? (
                                  <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                                ) : (
                                  <Check aria-hidden="true" />
                                )}
                                {RESEARCH_COPY.conflictAdoptNew}
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                data-draft-arbitrate="keep_existing"
                                disabled={draftBusy}
                                onClick={() => void arbitrateDraftConflict(draft, "keep_existing")}
                              >
                                {RESEARCH_COPY.conflictKeepExisting}
                              </Button>
                            </div>
                          </div>
                        ) : null}
                        {draftErrors[draft.id] ? <ErrorLine>{draftErrors[draft.id]}</ErrorLine> : null}
                        <div className="flex flex-wrap items-center gap-1.5">
                          {!draft.conflictWith ? (
                            <Button
                              type="button"
                              size="xs"
                              disabled={draftBusy}
                              onClick={() => void adoptDraft(draft)}
                            >
                              {adoptingDraftId === draft.id ? (
                                <LoaderCircle
                                  className="size-3.5 animate-spin motion-reduce:animate-none"
                                  aria-hidden="true"
                                />
                              ) : (
                                <Check aria-hidden="true" />
                              )}
                              {adoptingDraftId === draft.id
                                ? RESEARCH_COPY.assistantDraftAdopting
                                : RESEARCH_COPY.assistantDraftAdopt}
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={draftBusy}
                            onClick={() => startEditDraft(draft)}
                          >
                            {RESEARCH_COPY.assistantDraftEdit}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={draftBusy}
                            onClick={() => deleteDraft(draft.id)}
                          >
                            {RESEARCH_COPY.assistantDraftDelete}
                          </Button>
                        </div>
                      </article>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        ) : null}
      </article>
    );
  };

  const renderGapsCard = (turn: Extract<ConversationTurn, { kind: "gaps" }>) => (
    <article
      key={turn.id}
      data-agent-card="gaps"
      className="grid gap-2 rounded-lg border bg-background p-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-caption font-semibold">
          {RESEARCH_COPY.gapCardTitle(turn.questions.length)}
        </h4>
        {turn.questions.length > 0 ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-gap-batch-write
            disabled={gapBatchWriting || gapWritingKey !== null}
            onClick={() => void writeGapQuestionsBatch(turn.id, turn.questions)}
          >
            {gapBatchWriting ? (
              <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <CheckCheck aria-hidden="true" />
            )}
            {gapBatchWriting
              ? RESEARCH_COPY.assistantGapBatchWriting
              : RESEARCH_COPY.assistantGapBatchWrite}
          </Button>
        ) : null}
      </div>
      {turn.questions.length === 0 ? (
        <p role="status" className="text-caption text-muted-foreground">
          {turn.notice || RESEARCH_COPY.gapCardEmpty}
        </p>
      ) : (
        <ul className="grid gap-2">
          {turn.questions.map((item) => {
            const key = gapQuestionKey(item);
            const writing = gapWritingKey === key;
            const updating = Boolean(item.existingOqId && item.updateable);
            const answer = gapAnswers[key] ?? "";
            const edit = gapEdits[key];
            const displayTitle = edit?.title ?? item.title;
            const displayContent = edit?.content ?? item.content;
            const editing = editingGapKey === key;
            return (
              <li key={key} data-gap-question={key}>
                <article className="grid gap-1.5 rounded-md border bg-card p-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">
                      {GAP_QUESTION_TYPE_LABELS[item.gapType] ?? item.gapType}
                    </Badge>
                    <Badge variant="outline">
                      {GAP_QUESTION_PRIORITY_LABELS[item.priority] ?? item.priority}
                    </Badge>
                    {item.existingOqId ? (
                      <Badge variant="outline" className="font-mono">
                        {item.existingOqId}
                      </Badge>
                    ) : null}
                  </div>
                  {editing ? (
                    <div className="grid gap-1.5">
                      <label htmlFor={`research-gap-title-${key}`} className="text-caption text-muted-foreground">
                        {RESEARCH_COPY.assistantGapEditTitleLabel}
                      </label>
                      <input
                        id={`research-gap-title-${key}`}
                        aria-label={RESEARCH_COPY.assistantGapEditTitleLabel}
                        value={gapEditTitle}
                        onChange={(event) => setGapEditTitle(event.target.value)}
                        className={inputClass}
                      />
                      <label htmlFor={`research-gap-content-${key}`} className="text-caption text-muted-foreground">
                        {RESEARCH_COPY.assistantGapEditContentLabel}
                      </label>
                      <textarea
                        id={`research-gap-content-${key}`}
                        aria-label={RESEARCH_COPY.assistantGapEditContentLabel}
                        value={gapEditContent}
                        onChange={(event) => setGapEditContent(event.target.value)}
                        rows={2}
                        className={inputClass}
                      />
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          disabled={gapBatchWriting || gapWritingKey !== null}
                          onClick={() => saveEditGap(item)}
                        >
                          {RESEARCH_COPY.assistantGapSaveEdit}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={gapBatchWriting || gapWritingKey !== null}
                          onClick={() => setEditingGapKey(null)}
                        >
                          {RESEARCH_COPY.materialCancelEdit}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="break-words text-label font-medium">{displayTitle}</p>
                      {displayContent ? (
                        <p className="whitespace-pre-wrap break-words text-caption text-muted-foreground">
                          {displayContent}
                        </p>
                      ) : null}
                    </>
                  )}
                  {item.reason ? (
                    <p className="whitespace-pre-wrap break-words text-caption text-muted-foreground">
                      {`${RESEARCH_COPY.assistantGapReasonLabel}：${item.reason}`}
                    </p>
                  ) : null}
                  <p className="flex flex-wrap items-center gap-1 text-caption text-muted-foreground">
                    <span>{`${RESEARCH_COPY.assistantGapSourceLabel}：`}</span>
                    {item.sources.map((source) => {
                      const material = catalog.materials.find(
                        (entry) => entry.materialId.toUpperCase() === source.toUpperCase(),
                      );
                      return material ? (
                        <button
                          key={source}
                          type="button"
                          data-gap-source={source}
                          title={RESEARCH_COPY.evidenceDrawerOpen(source)}
                          onClick={() => onOpenEvidenceMaterial(material.materialId, { label: material.materialId })}
                          className={cn(
                            "rounded-sm font-mono text-primary hover:underline",
                            focusRing(),
                          )}
                        >
                          {source}
                        </button>
                      ) : (
                        <span key={source} data-gap-source={source} className="font-mono">
                          {source}
                        </span>
                      );
                    })}
                  </p>
                  <label className="grid gap-1 text-caption text-muted-foreground">
                    <span>{RESEARCH_COPY.gapAnswerLabel}</span>
                    <textarea
                      data-gap-answer={key}
                      aria-label={`${RESEARCH_COPY.gapAnswerLabel} ${displayTitle}`}
                      value={answer}
                      onChange={(event) =>
                        setGapAnswers((current) => ({ ...current, [key]: event.target.value }))
                      }
                      rows={2}
                      placeholder={RESEARCH_COPY.gapAnswerPlaceholder}
                      className={inputClass}
                    />
                  </label>
                  {gapErrors[key] ? <ErrorLine>{gapErrors[key]}</ErrorLine> : null}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      disabled={gapWritingKey !== null || gapBatchWriting}
                      onClick={() => void writeGapQuestion(turn.id, item)}
                    >
                      {writing ? (
                        <LoaderCircle
                          className="size-3.5 animate-spin motion-reduce:animate-none"
                          aria-hidden="true"
                        />
                      ) : (
                        <Check aria-hidden="true" />
                      )}
                      {writing
                        ? updating
                          ? RESEARCH_COPY.assistantGapUpdating
                          : RESEARCH_COPY.assistantGapWriting
                        : updating
                          ? RESEARCH_COPY.assistantGapUpdate
                          : RESEARCH_COPY.assistantGapWrite}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-gap-edit
                      disabled={gapWritingKey !== null || gapBatchWriting}
                      onClick={() => startEditGap(item)}
                    >
                      {RESEARCH_COPY.assistantGapEdit}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-gap-ignore
                      disabled={gapWritingKey !== null || gapBatchWriting}
                      onClick={() => ignoreGapQuestion(turn.id, item)}
                    >
                      <Ban aria-hidden="true" />
                      {RESEARCH_COPY.assistantGapIgnore}
                    </Button>
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}
    </article>
  );

  const renderTurn = (turn: ConversationTurn) => {
    if (turn.role === "user") {
      return (
        <div key={turn.id} data-agent-user className="ml-auto max-w-[85%] rounded-lg bg-primary/10 px-2.5 py-1.5 text-caption text-foreground">
          <span className="mr-1 font-medium text-primary">{`${RESEARCH_COPY.agentUserLabel}：`}</span>
          <span className="break-words whitespace-pre-wrap">{turn.text}</span>
        </div>
      );
    }
    if (turn.kind === "loading") {
      return (
        <div key={turn.id} data-agent-loading role="status" className="flex items-center gap-2 rounded-lg border bg-muted/20 px-2.5 py-2 text-caption text-muted-foreground">
          <LoaderCircle className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{turn.text}</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-agent-cancel
            disabled={!sending}
            onClick={cancelActiveRequest}
          >
            {RESEARCH_COPY.agentCancel}
          </Button>
        </div>
      );
    }
    if (turn.kind === "error") {
      return (
        <div key={turn.id} data-agent-error role="alert" className="grid gap-1.5 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive">
          <ErrorLine>{turn.text}</ErrorLine>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-agent-retry
              disabled={sending}
              onClick={() => void executeRequest(turn.spec, { replaceTurnId: turn.id })}
            >
              {RESEARCH_COPY.agentRetry}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-agent-cancel
              onClick={() => dismissTurn(turn.id)}
            >
              {RESEARCH_COPY.agentCancel}
            </Button>
          </div>
        </div>
      );
    }
    if (turn.kind === "notice") {
      return (
        <div key={turn.id} data-agent-notice role="status" className="grid gap-1.5 rounded-lg border bg-muted/20 px-2.5 py-2 text-caption text-muted-foreground">
          <p className="break-words">{turn.text}</p>
        </div>
      );
    }
    if (turn.kind === "docs-route") {
      return (
        <div
          key={turn.id}
          data-assistant-redirect="docs"
          role="status"
          className="grid gap-1.5 rounded-lg border bg-muted/20 px-2.5 py-2"
        >
          <p className="text-caption font-medium text-muted-foreground">
            {RESEARCH_COPY.docsBoundaryLabel}
          </p>
          <p
            data-docs-redirect-notice
            className="whitespace-pre-wrap break-words text-label text-foreground"
          >
            {turn.text}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 break-words text-label font-medium text-foreground">
              {turn.route.title}
            </p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-docs-route-action={turn.route.kind}
              onClick={onOpenDocs}
            >
              {turn.route.nextStepAction}
            </Button>
          </div>
        </div>
      );
    }
    if (turn.kind === "drafts") return renderDraftsCard(turn);
    if (turn.kind === "gaps") return renderGapsCard(turn);
    return (
      <div key={turn.id} data-assistant-reply role="status" className="grid gap-1.5 rounded-lg border bg-muted/20 px-2.5 py-2">
        <p className="text-caption font-medium text-muted-foreground">{RESEARCH_COPY.agentLabel}</p>
        {turn.grounded === false ? (
          <p
            data-assistant-ungrounded
            role="status"
            className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-caption text-destructive"
          >
            {RESEARCH_COPY.assistantUngroundedNotice}
          </p>
        ) : null}
        <p className="whitespace-pre-wrap break-words text-label">{turn.text}</p>
        {turn.citations.length > 0 ? (
          <div data-assistant-citations className="grid gap-1">
            <p className="text-caption font-medium text-muted-foreground">
              {RESEARCH_COPY.assistantCitationsTitle}
            </p>
            <ul className="flex flex-wrap gap-1.5">
              {turn.citations.map((citation) => (
                <li key={`${citation.type}:${citation.id}`}>
                  {citation.type === "file" ? (
                    <span
                      data-citation-id={citation.id}
                      title={citation.quote ? `${citation.id} — ${citation.quote}` : citation.id}
                      className="flex min-w-0 items-center gap-1 rounded-md border bg-background px-2 py-1 text-caption"
                    >
                      <span className="shrink-0 text-muted-foreground">
                        {citationTypeLabel(citation.type)}
                      </span>
                      <span className="min-w-0 break-all font-mono text-primary">{citation.id}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-citation-id={citation.id}
                      title={RESEARCH_COPY.evidenceDrawerOpen(citation.id)}
                      onClick={() => onOpenEvidenceCitation(citation)}
                      className={cn(
                        "flex min-w-0 items-center gap-1 rounded-md border bg-background px-2 py-1 text-caption transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
                        focusRing(),
                      )}
                    >
                      <span className="shrink-0 text-muted-foreground">
                        {citationTypeLabel(citation.type)}
                      </span>
                      <span className="shrink-0 font-mono text-primary">{citation.id}</span>
                      <span className="max-w-40 truncate">{citation.title}</span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {turn.suggestedQuestions.length > 0 ? (
          <section
            data-assistant-suggestions
            aria-label={RESEARCH_COPY.assistantSuggestedTitle(turn.suggestedQuestions.length)}
            className="grid gap-1.5"
          >
            <p className="text-caption font-medium text-muted-foreground">
              {RESEARCH_COPY.assistantSuggestedTitle(turn.suggestedQuestions.length)}
            </p>
            {suggestedNotice ? (
              <p
                role="status"
                className="rounded-md border bg-muted/30 px-2.5 py-1.5 text-caption text-muted-foreground"
              >
                {suggestedNotice}
              </p>
            ) : null}
            <ul className="grid gap-2">
              {turn.suggestedQuestions.map((item) => {
                const key = suggestedQuestionKey(item.question);
                const convertedId = suggestedOqIds[key];
                const writing = suggestedWritingKey === key;
                return (
                  <li key={key} data-suggested-question={item.question}>
                    <article className="grid gap-1.5 rounded-md border bg-card p-2.5">
                      <p className="break-words text-label font-medium">{item.question}</p>
                      {item.reason ? (
                        <p className="whitespace-pre-wrap break-words text-caption text-muted-foreground">
                          {`${RESEARCH_COPY.assistantSuggestedReasonLabel}：${item.reason}`}
                        </p>
                      ) : null}
                      {suggestedErrors[key] ? <ErrorLine>{suggestedErrors[key]}</ErrorLine> : null}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {convertedId ? (
                          <Badge variant="outline" data-suggested-converted={convertedId}>
                            {RESEARCH_COPY.assistantSuggestedConverted(convertedId)}
                          </Badge>
                        ) : (
                          <Button
                            type="button"
                            size="xs"
                            disabled={suggestedWritingKey !== null}
                            onClick={() => void convertSuggestedQuestion(item, turn.question)}
                          >
                            {writing ? (
                              <LoaderCircle
                                className="size-3.5 animate-spin motion-reduce:animate-none"
                                aria-hidden="true"
                              />
                            ) : (
                              <Check aria-hidden="true" />
                            )}
                            {writing
                              ? RESEARCH_COPY.assistantSuggestedConverting
                              : RESEARCH_COPY.assistantSuggestedConvert}
                          </Button>
                        )}
                      </div>
                    </article>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </div>
    );
  };

  return (
    <section aria-label={RESEARCH_COPY.agentRailTitle} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <div
        ref={conversationRef}
        data-agent-conversation
        role="log"
        aria-label={RESEARCH_COPY.agentConversationLabel}
        aria-live="polite"
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5"
      >
        <div role="group" aria-label={RESEARCH_COPY.agentChipsLabel} className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-agent-chip="extract"
            onClick={sendExtractChip}
            disabled={sending || catalog.materials.length === 0}
            title={catalog.materials.length === 0 ? RESEARCH_COPY.agentChipDisabledNoMaterial : undefined}
          >
            {RESEARCH_COPY.chipExtract}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-agent-chip="gap_scan"
            onClick={sendGapChip}
            disabled={sending || catalog.materials.length === 0}
            title={catalog.materials.length === 0 ? RESEARCH_COPY.agentChipDisabledNoMaterial : undefined}
          >
            {RESEARCH_COPY.chipGapScan}
          </Button>
          <Button type="button" size="xs" variant="outline" data-agent-chip="ask" onClick={focusAskInput}>
            {RESEARCH_COPY.chipAsk}
          </Button>
        </div>
        {turns.length === 0 ? (
          <section
            data-agent-empty
            className="grid justify-items-center gap-2 rounded-lg border border-dashed bg-background px-4 py-6 text-center"
          >
            <span
              data-agent-empty-icon
              aria-hidden="true"
              className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary"
            >
              <MessageSquare className="size-4" aria-hidden="true" />
            </span>
            <p className="text-label font-semibold">{RESEARCH_COPY.agentEmptyTitle}</p>
            <p className="max-w-64 break-words text-caption text-muted-foreground">
              {RESEARCH_COPY.agentEmptyGuide}
            </p>
            <div
              data-agent-examples
              role="group"
              aria-label={RESEARCH_COPY.agentEmptyExamplesLabel}
              className="grid w-full max-w-72 gap-1.5"
            >
              {[RESEARCH_COPY.agentExampleSummarize, RESEARCH_COPY.agentExampleCompare].map(
                (example, index) => (
                  <button
                    key={example}
                    type="button"
                    data-agent-example={index}
                    onClick={() => applyExample(example)}
                    className={cn(
                      "min-w-0 rounded-md border bg-background px-2.5 py-1.5 text-left text-caption transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
                      focusRing(),
                    )}
                  >
                    <span className="mr-1 font-medium text-primary">
                      {RESEARCH_COPY.agentExamplePrefix}
                    </span>
                    <span className="break-words">{example}</span>
                  </button>
                ),
              )}
            </div>
          </section>
        ) : null}
        {turns.map((turn) => renderTurn(turn))}
        {draftNotice ? (
          <p role="status" className="rounded-md border bg-muted/30 px-2.5 py-1.5 text-caption text-muted-foreground">
            {draftNotice}
          </p>
        ) : null}
        {gapNotice ? (
          <p role="status" className="rounded-md border bg-muted/30 px-2.5 py-1.5 text-caption text-muted-foreground">
            {gapNotice}
          </p>
        ) : null}
        {traceError ? <ErrorLine>{traceError}</ErrorLine> : null}
      </div>

      <form
        data-agent-composer
        onSubmit={handleSubmit}
        className="relative grid min-w-0 shrink-0 gap-2 rounded-lg border bg-background p-2.5"
      >
        {materialPickerOpen ? (
          <div
            ref={materialPickerRef}
            data-context-add-popover
            role="dialog"
            aria-label={RESEARCH_COPY.contextPickerTitle}
            className="absolute right-0 bottom-full left-0 z-50 mb-2 grid min-w-0 gap-2 rounded-lg border bg-popover p-2 text-popover-foreground shadow-md"
          >
            <p className="text-caption font-medium">{RESEARCH_COPY.contextPickerTitle}</p>
            <input
              ref={materialSearchRef}
              type="search"
              data-context-picker-search
              aria-label={RESEARCH_COPY.contextPickerSearchLabel}
              placeholder={RESEARCH_COPY.contextPickerSearchPlaceholder}
              value={materialPickerQuery}
              onChange={(event) => setMaterialPickerQuery(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposingKey(event)) return;
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setMaterialPickerActive((current) =>
                    pickerMaterials.length
                      ? (Math.min(current, pickerMaterials.length - 1) + 1) % pickerMaterials.length
                      : 0,
                  );
                  return;
                }
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setMaterialPickerActive((current) =>
                    pickerMaterials.length
                      ? (Math.max(0, Math.min(current, pickerMaterials.length - 1)) -
                          1 +
                          pickerMaterials.length) %
                        pickerMaterials.length
                      : 0,
                  );
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  const item = pickerMaterials[activePickerIndex];
                  if (item) toggleContextMaterial(item.materialId);
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setMaterialPickerOpen(false);
                  inputRef.current?.focus();
                }
              }}
              className="h-7 w-full min-w-0 rounded-md border bg-background px-2 text-caption text-foreground outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
            />
            <div className="flex min-w-0 items-center justify-between gap-2 text-caption text-muted-foreground">
              <span className="min-w-0 truncate">
                {RESEARCH_COPY.contextPickerLimit(
                  resolvedContext.materialIds.length,
                  MAX_CONTEXT_MATERIALS,
                )}
              </span>
              {resolvedContext.materialIds.length >= MAX_CONTEXT_MATERIALS ? (
                <span data-context-picker-limit className="shrink-0 text-destructive">
                  {RESEARCH_COPY.contextPickerMaxReached(MAX_CONTEXT_MATERIALS)}
                </span>
              ) : null}
            </div>
            {catalog.materials.length === 0 ? (
              <p role="status" className="px-1 py-2 text-caption text-muted-foreground">
                {RESEARCH_COPY.contextPickerEmpty}
              </p>
            ) : pickerMaterials.length === 0 ? (
              <p role="status" className="px-1 py-2 text-caption text-muted-foreground">
                {RESEARCH_COPY.contextPickerNoMatch}
              </p>
            ) : (
              <ul
                role="listbox"
                aria-label={RESEARCH_COPY.contextPickerListLabel}
                className="grid max-h-56 gap-0.5 overflow-y-auto"
              >
                {pickerMaterials.map((material, index) => {
                  const checked = referencedIdSet.has(material.materialId.trim().toUpperCase());
                  return (
                    <li key={material.materialId}>
                      <button
                        type="button"
                        role="option"
                        data-context-option={material.materialId}
                        aria-selected={checked}
                        onClick={() => toggleContextMaterial(material.materialId)}
                        onMouseEnter={() => setMaterialPickerActive(index)}
                        className={cn(
                          "grid w-full min-w-0 gap-0.5 rounded-md px-2 py-1.5 text-left text-caption hover:bg-muted/60",
                          index === activePickerIndex && "bg-muted/50",
                          focusRing(),
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={cn(
                              "flex size-3.5 shrink-0 items-center justify-center rounded-sm border",
                              checked
                                ? "border-primary bg-primary text-primary-foreground"
                                : "border-border bg-background",
                            )}
                          >
                            {checked ? <Check className="size-2.5" aria-hidden="true" /> : null}
                          </span>
                          <span className="min-w-0 flex-1 truncate font-medium">
                            {materialDisplayName(material)}
                          </span>
                        </span>
                        <span className="min-w-0 truncate pl-5 text-muted-foreground">
                          {RESEARCH_COPY.contextPickerMeta(
                            material.materialId,
                            material.materialType,
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : null}
        {contextMaterials.length > 0 ? (
          <div data-context-materials className="flex min-w-0 flex-wrap items-center gap-1.5">
            {contextMaterials.map((material) => (
              <span
                key={material.materialId}
                data-context-material={material.materialId}
                className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border bg-muted/30 px-1.5 py-0.5 text-caption"
              >
                <FileText className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 max-w-40 truncate" title={materialDisplayName(material)}>
                  {materialDisplayName(material)}
                </span>
                <button
                  type="button"
                  aria-label={RESEARCH_COPY.contextRemove(materialDisplayName(material))}
                  onClick={() => onRemoveContextMaterial(material.materialId)}
                  className={cn(
                    "rounded-sm p-0.5 text-muted-foreground hover:text-foreground",
                    focusRing(),
                  )}
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <label htmlFor="research-agent-input" className="sr-only">
          {RESEARCH_COPY.agentInputLabel}
        </label>
        <textarea
          id="research-agent-input"
          ref={inputRef}
          data-agent-input
          aria-label={RESEARCH_COPY.agentInputLabel}
          value={prompt}
          onChange={(event) => {
            const value = event.target.value;
            if (value.endsWith("@") && value.length > prompt.length && !prompt.endsWith("@")) {
              setMaterialPickerOpen(true);
            }
            setPrompt(value);
          }}
          rows={2}
          className={cn(inputClass, "min-h-16 resize-none")}
          placeholder={RESEARCH_COPY.agentInputPlaceholder}
          onKeyDown={(event) => {
            if (isImeComposingKey(event)) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div data-agent-toolbar className="flex min-w-0 flex-nowrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-agent-deliver
            title={RESEARCH_COPY.dropHint}
            disabled={sending || delivering}
            aria-busy={delivering || undefined}
            onClick={deliverFromComposer}
            className="shrink-0 px-1.5"
          >
            {delivering ? (
              <LoaderCircle
                className="size-3.5 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : (
              <Plus aria-hidden="true" />
            )}
            {delivering ? RESEARCH_COPY.deliverBusyLabel : RESEARCH_COPY.deliverOpen}
          </Button>
          <span ref={materialTriggerRef} className="shrink-0">
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              data-context-add
              aria-label={RESEARCH_COPY.contextAddLabel}
              title={RESEARCH_COPY.contextAddLabel}
              aria-haspopup="dialog"
              aria-expanded={materialPickerOpen}
              onClick={() => setMaterialPickerOpen((open) => !open)}
              className="text-muted-foreground hover:text-foreground"
            >
              <AtSign aria-hidden="true" />
            </Button>
          </span>
          <button
            ref={scopeTriggerRef}
            type="button"
            data-context-scope={resolvedContext.scope}
            title={capsuleLabel}
            aria-label={capsuleLabel}
            aria-haspopup="dialog"
            aria-expanded={materialPickerOpen}
            onClick={() => setMaterialPickerOpen(true)}
            className={cn(
              "inline-flex h-7 min-w-0 max-w-32 shrink items-center gap-1 rounded-md border border-border bg-background px-1.5 text-caption text-foreground hover:bg-muted/50",
              focusRing(),
            )}
          >
            <BookOpen className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 truncate">{capsuleLabel}</span>
          </button>
          <div className="ml-auto flex min-w-0 shrink items-center gap-1.5">
            {assistantPicker}
            <Button
              type="submit"
              size="xs"
              data-agent-send
              disabled={sending || (prompt.trim().length === 0 && contextMaterials.length === 0)}
              className="shrink-0"
            >
              {sending ? (
                <LoaderCircle
                  className="size-3.5 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
              {sending ? RESEARCH_COPY.agentSending : RESEARCH_COPY.agentSend}
            </Button>
          </div>
        </div>
        {error ? <ErrorLine>{error}</ErrorLine> : null}
      </form>
    </section>
  );
}


function AttachmentPicker({
  label,
  inputLabel,
  onFiles,
  disabled,
  busy,
  className,
  buttonId,
}: {
  label: string;
  inputLabel: string;
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  busy?: boolean;
  className?: string;
  buttonId?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button
        id={buttonId}
        type="button"
        size="xs"
        variant="outline"
        disabled={disabled || busy}
        aria-busy={busy || undefined}
        onClick={() => inputRef.current?.click()}
        className={cn("gap-1 text-foreground", className)}
      >
        {busy ? (
          <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        ) : (
          <Paperclip className="size-3.5" aria-hidden="true" />
        )}
        {label}
      </Button>
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        aria-label={inputLabel}
        disabled={disabled || busy}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length === 0) return;
          event.target.value = "";
          onFiles(files);
        }}
      />
    </>
  );
}


/**
 * Shared material archive flow used by the left delivery panel and the right
 * composer: uploads attachments, creates the MAT-NNN material doc in 01 原始素材
 * and returns the assigned id.
 */
function StagedFiles({
  files,
  onRemove,
  disabled,
  label,
}: {
  files: File[];
  onRemove: (index: number) => void;
  disabled?: boolean;
  label?: string;
}) {
  if (files.length === 0) return null;
  return (
    <ul aria-label={label ?? RESEARCH_COPY.stagedFilesLabel} className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
      {files.map((selected, index) => (
        <li key={`${selected.name}:${selected.size}:${selected.lastModified}:${index}`} className="min-w-0 max-w-full">
          <Badge variant="secondary" className="h-auto max-w-full min-w-0 shrink gap-1 whitespace-normal py-0.5 pr-1">
            <span className="min-w-0 break-all">{selected.name}</span>
            <button
              type="button"
              aria-label={RESEARCH_COPY.attachRemove(selected.name)}
              disabled={disabled}
              onClick={() => onRemove(index)}
              className={cn("shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground", focusRing())}
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </Badge>
        </li>
      ))}
    </ul>
  );
}

function DeliverDialog({
  open,
  onOpenChange,
  wsId,
  catalog,
  onStartImport,
  focusTick,
  entryMode,
  seedNote,
  seedFiles,
  onSeedFilesConsumed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  wsId: string;
  catalog: ProjectKnowledgeBase;
  onStartImport: (input: PipelineCreateInput) => void;
  focusTick: number;
  entryMode: DeliverMode;
  seedNote: string;
  seedFiles?: readonly File[];
  onSeedFilesConsumed?: () => void;
}) {
  const [note, setNote] = useState("");
  const [materialTitle, setMaterialTitle] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const sending = false;
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emptyError, setEmptyError] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const modeRef = useRef(entryMode);
  modeRef.current = entryMode;

  const requestClose = () => {
    onOpenChange(false);
  };

  const handleOpenChange = (next: boolean) => {
    onOpenChange(next);
  };

  useEffect(() => {
    const textarea = noteRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    if (textarea.scrollHeight > 0) {
      textarea.style.height = `${Math.min(textarea.scrollHeight, 176)}px`;
    }
  }, [note, open]);

  useEffect(() => {
    if (!open || focusTick <= 0) return;
    if (seedNote) {
      setNote((current) => (current.trim() ? `${current.trimEnd()}\n${seedNote}` : seedNote));
      setEmptyError(false);
    }
    if (modeRef.current === "file") {
      document.getElementById("research-drop-attachment")?.focus();
      return;
    }
    noteRef.current?.scrollIntoView?.({ block: "center" });
    noteRef.current?.focus();
  }, [focusTick, open, seedNote]);

  const addFiles = (incoming: File[]) => {
    if (incoming.length === 0) return;
    const oversized = oversizedFileName(incoming);
    setFiles((current) => [...current, ...incoming]);
    setEmptyError(false);
    setError(oversized ? `${RESEARCH_COPY.dropFailed}${RESEARCH_COPY.uploadFileTooLarge(oversized)}` : null);
  };

  useEffect(() => {
    if (!open || !seedFiles || seedFiles.length === 0) return;
    addFiles([...seedFiles]);
    onSeedFilesConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, seedFiles]);

  const removeFile = (index: number) => {
    setFiles((current) => current.filter((_, itemIndex) => itemIndex !== index));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!note.trim() && files.length === 0) {
      setEmptyError(true);
      return;
    }
    const oversized = oversizedFileName(files);
    if (oversized) {
      setError(`${RESEARCH_COPY.dropFailed}${RESEARCH_COPY.uploadFileTooLarge(oversized)}`);
      return;
    }
    setError(null);
    setEmptyError(false);
    try {
      const materialsFolderId = catalog.tree.folders.materials.id;
      if (!materialsFolderId || !catalog.exists) {
        throw new Error(RESEARCH_COPY.knowledgeBaseMissing);
      }
      const materialId = nextMaterialId(catalog.materials);
      const primaryFile = files[0];
      const name = deriveMaterialName({
        title: materialTitle,
        note,
        fileNames: files.map((file) => file.name),
        materialId,
        preferFileName: files.length > 0,
      });
      const materialType = primaryFile ? materialTypeForFile(primaryFile.name) : "访谈纪要";
      const input: PipelineCreateInput = {
        mode: "create",
        materialId,
        name,
        materialType,
        source: RESEARCH_COPY.evidenceCapsuleNote,
        collectedAt: todayISO(),
        note,
        files,
        wsId,
        folderId: materialsFolderId,
      };
      setNote("");
      setMaterialTitle("");
      setFiles([]);
      onOpenChange(false);
      onStartImport(input);
    } catch (failure) {
      setError(`${RESEARCH_COPY.dropFailed}${errorText(failure)}`);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        id="research-deliver-panel"
        data-deliver-dialog
        showCloseButton={false}
        initialFocus={() =>
          modeRef.current === "file" ? document.getElementById("research-drop-attachment") : noteRef.current
        }
        className="min-w-0 grid-cols-1 gap-3 sm:max-w-[480px]"
      >
        <DialogHeader className="min-w-0 gap-0">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <DialogTitle className="min-w-0 flex-1 break-words text-caption font-semibold">
              {RESEARCH_COPY.dropTitle}
            </DialogTitle>
            <button
              type="button"
              aria-label={RESEARCH_COPY.deliverClose}
              onClick={requestClose}
              disabled={sending}
              className={cn(
                "shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50",
                focusRing(),
              )}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </DialogHeader>
        <form
          onSubmit={submit}
          aria-label={RESEARCH_COPY.dropTitle}
          className={cn(
            "grid min-w-0 w-full grid-cols-1 gap-2 rounded-md transition-colors duration-150 motion-reduce:transition-none",
            dragActive && "bg-primary/5 ring-1 ring-primary/40",
          )}
          onDragOver={(event) => {
            if (!event.dataTransfer?.types?.includes("Files")) return;
            event.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            setDragActive(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragActive(false);
            if (sending) return;
            addFiles(Array.from(event.dataTransfer?.files ?? []));
          }}
        >
      <p data-drop-hint className="min-w-0 break-words text-caption text-muted-foreground">
        {RESEARCH_COPY.dropHint}
      </p>
      <div className="grid min-w-0 gap-1">
        <label htmlFor="research-drop-title" className="text-caption font-medium text-muted-foreground">
          {RESEARCH_COPY.dropTitleLabel}
        </label>
        <input
          id="research-drop-title"
          data-drop-title
          aria-label={RESEARCH_COPY.dropTitleLabel}
          value={materialTitle}
          onChange={(event) => setMaterialTitle(event.target.value)}
          disabled={sending}
          placeholder={RESEARCH_COPY.dropTitlePlaceholder}
          className={inputClass}
        />
      </div>
      <label htmlFor="research-drop-note" className="sr-only">{RESEARCH_COPY.dropNoteLabel}</label>
      <textarea
        ref={noteRef}
        id="research-drop-note"
        aria-label={RESEARCH_COPY.dropNoteLabel}
        value={note}
        onChange={(event) => {
          setNote(event.target.value);
          setEmptyError(false);
        }}
        rows={3}
        className={cn(inputClass, "max-h-44 min-h-20 min-w-0 max-w-full resize-none overflow-hidden")}
        placeholder={RESEARCH_COPY.dropPlaceholder}
      />
      <div data-drop-actions className="flex min-w-0 flex-wrap items-center gap-2">
        <AttachmentPicker
          buttonId="research-drop-attachment"
          label={RESEARCH_COPY.attachFiles}
          inputLabel={RESEARCH_COPY.materialUpload}
          onFiles={addFiles}
          disabled={sending}
        />
        <StagedFiles files={files} onRemove={removeFile} disabled={sending} />
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="ml-auto shrink-0"
          disabled={sending}
          onClick={requestClose}
        >
          {RESEARCH_COPY.materialCancelEdit}
        </Button>
        <Button type="submit" size="xs" className="shrink-0" disabled={sending}>
          {sending ? RESEARCH_COPY.dropSending : RESEARCH_COPY.dropSend}
        </Button>
      </div>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {!error && emptyError ? <ErrorLine>{RESEARCH_COPY.dropQuestionRequired}</ErrorLine> : null}
      <span className="sr-only">{wsId}</span>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Material detail (verification mode) + entry editor
// ---------------------------------------------------------------------------

function MaterialDetail({
  wsId,
  catalog,
  material,
  extracting,
  refreshKnowledgeBase,
  onExtractMaterial,
  onCancelExtract,
  onCancelImport,
  onLiveStateReset,
  onSelectEntryId,
  highlightAnchor,
}: {
  wsId: string;
  catalog: ProjectKnowledgeBase;
  material: KnowledgeBaseMaterial;
  extracting: boolean;
  refreshKnowledgeBase: () => void;
  onExtractMaterial: (material: DraftMaterialInput) => void;
  onCancelExtract?: () => void;
  onCancelImport?: () => void;
  onLiveStateReset?: () => void;
  onSelectEntryId: (entryId: string) => void;
  highlightAnchor?: string | null;
}) {
  const updateDoc = useUpdateDoc();
  const docId = material.docId;
  const docQuery = useQuery({
    queryKey: ["custom-requirements", "material-doc", "detail", docId ?? "none"],
    queryFn: () => api.getDoc(docId!),
    enabled: Boolean(docId),
    staleTime: 0,
  });
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(() => materialDisplayName(material));
  const [nameOverride, setNameOverride] = useState<string | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [parseBusy, setParseBusy] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [supplementOpen, setSupplementOpen] = useState(false);
  const [supplementText, setSupplementText] = useState("");
  const [supplementError, setSupplementError] = useState<string | null>(null);
  const linkedKnowledge = useMemo(
    () => knowledgeLinkedToMaterial(catalog, material.materialId),
    [catalog, material.materialId],
  );
  const attachments = parseMaterialAttachments(docQuery.data?.content ?? "");
  const materialDoc = docQuery.data;
  const currentMaterialName = materialDisplayName(material);
  const displayName = nameOverride ?? currentMaterialName;
  const meta = parseMaterialMeta(material);
  const paragraphs = useMemo(
    () => splitMaterialParagraphs(material.searchableText, material.speaker),
    [material.searchableText, material.speaker],
  );
  const extractionAttachments = attachments.length > 0 ? attachments : material.attachments;
  const parsingKind = attachmentMediaKind(extractionAttachments[0]?.name ?? "");
  const parseReady = isMaterialParseReady(material);
  const canExtract =
    Boolean(docId) &&
    parseReady &&
    (material.searchableText.trim().length > 0 ||
      hasResolvableMaterialAttachment(extractionAttachments));

  useEffect(() => {
    setRenaming(false);
    setNameOverride(null);
    setNameDraft(currentMaterialName);
    setRenameError(null);
    setParseError(null);
    setSupplementOpen(false);
    setSupplementText("");
    setSupplementError(null);
  }, [material.materialId, material.docId, currentMaterialName]);

  const saveName = async () => {
    if (!docId || renameBusy) return;
    const nextName = nameDraft.trim();
    if (!nextName) {
      setRenameError(RESEARCH_COPY.materialRenameRequired);
      return;
    }
    if (nextName === displayName) {
      setRenaming(false);
      setRenameError(null);
      return;
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      const fresh = await api.getDoc(docId);
      await updateDoc.mutateAsync({
        id: docId,
        baseRevision: fresh.revision,
        title: materialDocTitle(material.materialId, nextName),
        content: fresh.content,
        message: `重命名素材 ${material.materialId}：${nextName}`,
      });
      setNameOverride(nextName);
      refreshKnowledgeBase();
      await docQuery.refetch();
      setRenaming(false);
    } catch (error) {
      setRenameError(`${RESEARCH_COPY.materialRenameFailed}${errorText(error)}`);
    } finally {
      setRenameBusy(false);
    }
  };

  const runRetry = async () => {
    if (!docId || parseBusy) return;
    onLiveStateReset?.();
    setParseBusy(true);
    setParseError(null);
    try {
      const io = createEvidenceIo({
        wsId,
        updateDoc: (input) => updateDoc.mutateAsync(input),
      });
      const result = await retryMaterialParse(io, material, wsId);
      if (result && result.status !== "已解析") {
        setParseError(`${RESEARCH_COPY.evidence.failedPrefix}${result.error}`);
      }
      refreshKnowledgeBase();
      await docQuery.refetch();
    } catch (error) {
      setParseError(`${RESEARCH_COPY.evidence.failedPrefix}${errorText(error)}`);
    } finally {
      setParseBusy(false);
      void materialDoc;
    }
  };

  const saveSupplement = async () => {
    if (!docId || parseBusy) return;
    if (!supplementText.trim()) {
      setSupplementError(RESEARCH_COPY.evidence.supplementBodyEmpty);
      return;
    }
    onLiveStateReset?.();
    setParseBusy(true);
    setSupplementError(null);
    try {
      const io = createEvidenceIo({
        wsId,
        updateDoc: (input) => updateDoc.mutateAsync(input),
      });
      const result = await supplementMaterialBody(io, material, supplementText);
      if (!result.ok) {
        setSupplementError(result.error);
        return;
      }
      setSupplementOpen(false);
      setSupplementText("");
      refreshKnowledgeBase();
      await docQuery.refetch();
    } catch (error) {
      setSupplementError(`${RESEARCH_COPY.evidence.supplementFailed}${errorText(error)}`);
    } finally {
      setParseBusy(false);
    }
  };

  return (
    <section aria-label={RESEARCH_COPY.materialDetailTitle} data-material-detail={material.materialId} data-parse-status={meta.status} data-surface="card" className="grid min-w-0 max-w-full grid-cols-1 gap-3 rounded-xl border border-surface-border bg-surface p-3 shadow-[var(--surface-shadow)]">
      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <h3 className="min-w-0 break-words font-heading text-title-sm font-semibold">
            <span className="mr-2 font-mono text-label text-muted-foreground">{material.materialId}</span>
            {displayName}
          </h3>
          {docId && !renaming ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-material-rename
              onClick={() => {
                setNameDraft(displayName);
                setRenameError(null);
                setRenaming(true);
              }}
            >
              {RESEARCH_COPY.materialRename}
            </Button>
          ) : null}
        </div>
        <p className="mt-1 break-words text-caption text-muted-foreground">
          {RESEARCH_COPY.canvasVerify(displayName)}
        </p>
        <dl className="mt-1 flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 text-caption text-muted-foreground">
          {material.materialType ? (
            <div className="flex gap-1"><dt>{RESEARCH_COPY.materialTypeLabel}</dt><dd className="text-foreground">{material.materialType}</dd></div>
          ) : null}
          <div className="flex gap-1"><dt>{RESEARCH_COPY.materialSourceLabel}</dt><dd className="text-foreground">{material.source || "—"}</dd></div>
          <div className="flex gap-1"><dt>{RESEARCH_COPY.evidence.collectedAtLabel}</dt><dd className="text-foreground">{material.collectedAt || "—"}</dd></div>
          {material.speaker ? (
            <div className="flex gap-1"><dt>{RESEARCH_COPY.evidence.speakerLabel}</dt><dd className="text-foreground">{material.speaker}</dd></div>
          ) : null}
          <div className="flex gap-1">
            <dt>{RESEARCH_COPY.evidence.parseStatusLabel}</dt>
            <dd className="text-foreground" data-material-parse-status>{meta.status}</dd>
          </div>
        </dl>
        {renaming ? (
          <div className="mt-2 grid min-w-0 gap-1.5">
            <label htmlFor="research-material-name" className="text-caption font-medium text-muted-foreground">
              {RESEARCH_COPY.materialRenameLabel}
            </label>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <input
                id="research-material-name"
                aria-label={RESEARCH_COPY.materialRenameLabel}
                value={nameDraft}
                onChange={(event) => {
                  setNameDraft(event.target.value);
                  setRenameError(null);
                }}
                disabled={renameBusy}
                placeholder={RESEARCH_COPY.materialRenamePlaceholder}
                className={cn(inputClass, "min-w-0 flex-1")}
              />
              <Button type="button" size="xs" disabled={renameBusy} onClick={() => void saveName()}>
                {renameBusy ? RESEARCH_COPY.materialRenameSaving : RESEARCH_COPY.materialRenameSave}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={renameBusy}
                onClick={() => {
                  setRenaming(false);
                  setNameDraft(displayName);
                  setRenameError(null);
                }}
              >
                {RESEARCH_COPY.materialCancelEdit}
              </Button>
            </div>
            {renameError ? <ErrorLine>{renameError}</ErrorLine> : null}
          </div>
        ) : null}
      </div>

      {meta.status === "解析失败" ? (
        <section data-parse-failed className="grid min-w-0 grid-cols-1 gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-2">
          <p className="min-w-0 break-words text-label text-destructive">
            {RESEARCH_COPY.evidence.failedPrefix}{meta.error || RESEARCH_COPY.evidence.failNetwork}
          </p>
          {parseError ? <ErrorLine>{parseError}</ErrorLine> : null}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {meta.method !== "补录" ? (
              <Button type="button" size="xs" disabled={!docId || parseBusy} onClick={() => void runRetry()}>
                {parseBusy ? RESEARCH_COPY.evidence.retrying : RESEARCH_COPY.evidence.retryParse}
              </Button>
            ) : null}
            {meta.method !== "补录" ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-supplement-open
                disabled={!docId || parseBusy}
                onClick={() => {
                  setSupplementOpen((open) => !open);
                  setSupplementError(null);
                }}
              >
                {RESEARCH_COPY.evidence.supplementBody}
              </Button>
            ) : null}
          </div>
          {supplementOpen ? (
            <div className="grid min-w-0 gap-1.5">
              <textarea
                aria-label={RESEARCH_COPY.evidence.supplementBody}
                value={supplementText}
                onChange={(event) => setSupplementText(event.target.value)}
                placeholder={RESEARCH_COPY.evidence.supplementPlaceholder}
                rows={5}
                className={inputClass}
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="button" size="xs" disabled={parseBusy} onClick={() => void saveSupplement()}>
                  {parseBusy ? RESEARCH_COPY.evidence.supplementSaving : RESEARCH_COPY.evidence.supplementSave}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={parseBusy}
                  onClick={() => {
                    setSupplementOpen(false);
                    setSupplementError(null);
                  }}
                >
                  {RESEARCH_COPY.evidence.supplementCancel}
                </Button>
              </div>
              {supplementError ? <ErrorLine>{supplementError}</ErrorLine> : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {meta.status === "导入中" || meta.status === "解析中" ? (
        <div
          role="status"
          data-parse-progress
          data-parse-kind={parsingKind}
          className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground"
        >
          <LoaderCircle className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {meta.status === "导入中" ? (
            <>
              <span className="min-w-0 flex-1 break-words">
                {RESEARCH_COPY.evidence.importingProgress(meta.progress)}
              </span>
              {parsingKind === "audio" ? (
                <span data-parse-hint className="min-w-0 break-words text-caption text-muted-foreground">
                  {RESEARCH_COPY.evidence.parsingAudioHint}
                </span>
              ) : null}
              {onCancelImport ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-material-import-cancel
                  className="shrink-0"
                  onClick={onCancelImport}
                >
                  {RESEARCH_COPY.evidence.cancelImport}
                </Button>
              ) : null}
            </>
          ) : parsingKind === "image" ? (
            <>
              <span className="min-w-0 break-words">{RESEARCH_COPY.evidence.parsingImage}</span>
              <span data-parse-hint className="shrink-0">
                {RESEARCH_COPY.evidence.parsingImageEstimate}
              </span>
            </>
          ) : parsingKind === "audio" ? (
            <span className="min-w-0 break-words">{RESEARCH_COPY.evidence.parsingAudio}</span>
          ) : (
            <span className="min-w-0 break-words">{RESEARCH_COPY.evidence.parsingDocument}</span>
          )}
        </div>
      ) : null}

      <section className="grid min-w-0 grid-cols-1 gap-2">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h4 className="text-label font-semibold">{RESEARCH_COPY.materialBodyTitle}</h4>
          <div className="flex flex-wrap items-center gap-2">
            {parseReady ? (
              <span data-readonly-notice className="text-caption text-muted-foreground">
                {RESEARCH_COPY.evidence.readonlyNotice(paragraphs.length)}
              </span>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-material-extract
              disabled={!canExtract || extracting}
              title={!parseReady ? RESEARCH_COPY.evidence.notReadyToExtract : undefined}
              onClick={() =>
                onExtractMaterial({
                  materialId: material.materialId,
                  searchableText: material.searchableText,
                  relatedRequirements: material.relatedRequirements,
                  attachments: extractionAttachments,
                })
              }
            >
              {extracting ? RESEARCH_COPY.materialGeneratingDrafts : RESEARCH_COPY.materialGenerateDrafts}
            </Button>
            {extracting ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-material-extract-cancel
                onClick={onCancelExtract}
              >
                {RESEARCH_COPY.materialCancelExtract}
              </Button>
            ) : null}
          </div>
        </div>
        <MaterialParagraphs
          materialId={material.materialId}
          paragraphs={paragraphs}
          highlightAnchor={highlightAnchor}
        />
        <p className="min-w-0 break-words text-caption text-muted-foreground">{RESEARCH_COPY.materialDraftHint}</p>
        {extracting ? (
          <p
            role="status"
            aria-live="polite"
            data-extract-status
            className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground"
          >
            <LoaderCircle className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <span
              className="min-w-0 truncate"
              title={RESEARCH_COPY.materialExtractGenerating(material.materialId)}
            >
              {RESEARCH_COPY.materialExtractGenerating(material.materialId)}
            </span>
          </p>
        ) : null}
      </section>

      <section aria-label={RESEARCH_COPY.materialAttachmentsTitle} className="grid min-w-0 grid-cols-1 gap-2">
        <h4 className="min-w-0 break-words text-label font-semibold">{RESEARCH_COPY.materialAttachmentsTitle}</h4>
        {!docId ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.materialDocMissing}</p>
        ) : docQuery.isLoading ? (
          <p role="status" className="flex items-center gap-2 text-caption text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {RESEARCH_COPY.loadingKnowledgeBase}
          </p>
        ) : docQuery.isError ? (
          <ErrorLine>{`${RESEARCH_COPY.materialLoadDocFailed}${errorText(docQuery.error)}`}</ErrorLine>
        ) : attachments.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.materialAttachmentsEmpty}</p>
        ) : (
          <ul className="grid min-w-0 grid-cols-1 gap-1">
            {attachments.map((attachment) => (
              <li key={`${attachment.name}:${attachment.url}`} className="min-w-0">
                <a href={materialAttachmentHref(attachment.url)} target="_blank" rel="noreferrer" className={cn("break-words text-label text-primary hover:underline", focusRing())}>{attachment.name}</a>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label={RESEARCH_COPY.materialLinkedKnowledgeTitle} className="grid min-w-0 grid-cols-1 gap-2">
        <h4 className="min-w-0 break-words text-label font-semibold">{RESEARCH_COPY.materialLinkedKnowledgeTitle}</h4>
        {linkedKnowledge.length === 0 ? (
          <p className="text-caption text-muted-foreground">{RESEARCH_COPY.materialLinkedKnowledgeEmpty}</p>
        ) : (
          <ul className="grid min-w-0 grid-cols-1 gap-1">
            {linkedKnowledge.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  data-linked-entry={entry.id}
                  onClick={() => onSelectEntryId(entry.id)}
                  className={cn(
                    "flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-label transition-colors duration-150 motion-reduce:transition-none hover:bg-muted/40",
                    focusRing(),
                  )}
                >
                  <span className="shrink-0 font-mono text-caption text-muted-foreground">{entry.id}</span>
                  <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                  <EntryStatusBadge entry={entry} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}

const CONSTRAINT_CATEGORY_OPTIONS = ["合规", "接口", "性能", "排期", "业务约束", "其他"] as const;
const CONSTRAINT_IMPACT_OPTIONS = ["高", "中", "低"] as const;

function EntryEditor({
  catalog,
  category,
  entry,
  allEntryIds,
  busy,
  onSave,
  onCancel,
}: {
  catalog: ProjectKnowledgeBase;
  category: KnowledgeBaseCategory;
  entry?: KnowledgeBaseEntry;
  allEntryIds: readonly string[];
  busy: boolean;
  onSave: (draft: KnowledgeEntryDraft) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(entry?.title ?? "");
  const [content, setContent] = useState(entry?.content ?? "");
  const [condition, setCondition] = useState(entry?.condition ?? "");
  const [action, setAction] = useState(entry?.action ?? "");
  const [exception, setException] = useState(entry?.exception ?? "");
  const [flowSteps, setFlowSteps] = useState(entry?.flowSteps ?? "");
  const [flowException, setFlowException] = useState(entry?.flowException ?? "");
  const [constraintCategory, setConstraintCategory] = useState(entry?.constraintCategory ?? "");
  const [constraintImpact, setConstraintImpact] = useState(entry?.constraintImpact ?? "");
  const [source, setSource] = useState(entry?.source ?? "");
  const [related, setRelated] = useState(entry?.relatedRequirements.join("、") ?? "");
  const [status, setStatus] = useState(entry?.status || "待确认");
  const [secondaryType, setSecondaryType] = useState(entry?.secondaryType ?? "");
  const [flowStage, setFlowStage] = useState(entry?.flowStage ?? "");
  const [keyPoints, setKeyPoints] = useState((entry?.keyPoints ?? []).join("\n"));
  const [details, setDetails] = useState(entry?.details ?? "");
  const [evidenceRefs, setEvidenceRefs] = useState((entry?.evidenceRefs ?? []).join("；"));
  const [owner, setOwner] = useState(entry?.owner ?? "");
  const [error, setError] = useState<string | null>(null);
  const secondaryTypeOptions = KNOWLEDGE_SECONDARY_TYPES[category.key] ?? [];
  const id = entry?.id ?? nextKnowledgeId(category.prefix, [
    ...allEntryIds,
    ...catalog.knowledge.flatMap((item) => item.entries.map((row) => row.id)),
  ]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) { setError(RESEARCH_COPY.entryTitleRequired); return; }
    if (!content.trim()) { setError(RESEARCH_COPY.entryContentRequired); return; }
    if (!source.trim()) { setError(RESEARCH_COPY.entrySourceRequired); return; }
    const evidenceList = evidenceRefs
      .split(/[；;,\n]/)
      .map((item) => item.trim())
      .filter(Boolean);
    const parsedEvidence = evidenceList.map((item) => parseEvidenceRef(item));
    const invalidEvidence = evidenceList.filter((_, index) => parsedEvidence[index] === null);
    if (invalidEvidence.length > 0) {
      setError(RESEARCH_COPY.knowledge.evidenceInvalid(invalidEvidence.join("、")));
      return;
    }
    setError(null);
    onSave({
      id,
      title: title.trim(),
      content: content.trim(),
      condition: condition.trim(),
      action: action.trim(),
      exception: exception.trim(),
      flowSteps: flowSteps.trim(),
      flowException: flowException.trim(),
      constraintCategory: constraintCategory.trim(),
      constraintImpact: constraintImpact.trim(),
      source: source.trim(),
      relatedRequirements: splitIdField(related),
      status,
      secondaryType: secondaryType.trim(),
      flowStage: category.key === "business_process" ? flowStage.trim().toUpperCase() : "",
      keyPoints: keyPoints
        .split(/[\n；;]/)
        .map((item) => item.trim())
        .filter(Boolean),
      details: details.trim(),
      evidenceRefs: parsedEvidence
        .filter((ref): ref is NonNullable<typeof ref> => ref !== null)
        .map((ref) => `${ref.materialId}#${ref.anchor}`),
      owner: owner.trim(),
      updatedAt: entry?.updatedAt,
      changeLog: entry?.changeLog,
    });
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" role="presentation">
      <form
        role="dialog"
        aria-modal="true"
        aria-label={entry ? RESEARCH_COPY.entryEditTitle : RESEARCH_COPY.entryCreateTitle}
        onSubmit={submit}
        className="grid max-h-[85vh] w-full max-w-2xl gap-3 overflow-y-auto rounded-xl border bg-card p-4 shadow-lg"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-heading text-title-sm font-semibold">{entry ? RESEARCH_COPY.entryEditTitle : RESEARCH_COPY.entryCreateTitle}</h2>
          <Button type="button" size="xs" variant="ghost" aria-label={RESEARCH_COPY.materialCancelEdit} onClick={onCancel}><X aria-hidden="true" /></Button>
        </div>
        <Field id="research-entry-id" label={RESEARCH_COPY.knowledgeIdLabel}>
          <input id="research-entry-id" value={id} readOnly className={inputClass} />
        </Field>
        <Field id="research-entry-title" label={RESEARCH_COPY.entryTitleLabel}>
          <input id="research-entry-title" value={title} onChange={(event) => setTitle(event.target.value)} className={inputClass} />
        </Field>
        <Field id="research-entry-content" label={RESEARCH_COPY.entryContentLabel}>
          <textarea id="research-entry-content" value={content} onChange={(event) => setContent(event.target.value)} rows={4} className={inputClass} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          {secondaryTypeOptions.length > 0 ? (
            <Field id="research-entry-secondary-type" label={RESEARCH_COPY.knowledge.secondaryTypeLabel}>
              <select
                id="research-entry-secondary-type"
                value={secondaryType}
                onChange={(event) => setSecondaryType(event.target.value)}
                className={inputClass}
              >
                <option value="">—</option>
                {secondaryTypeOptions.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </Field>
          ) : null}
          {category.key === "business_process" ? (
            <Field id="research-entry-flow-stage" label={RESEARCH_COPY.knowledge.flowStageLabel}>
              <select
                id="research-entry-flow-stage"
                value={flowStage}
                onChange={(event) => setFlowStage(event.target.value)}
                className={inputClass}
              >
                <option value="">—</option>
                {FLOW_STAGES.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </Field>
          ) : null}
          <Field id="research-entry-owner" label={RESEARCH_COPY.knowledge.ownerLabel}>
            <input id="research-entry-owner" value={owner} onChange={(event) => setOwner(event.target.value)} className={inputClass} />
          </Field>
        </div>
        <Field id="research-entry-key-points" label={RESEARCH_COPY.knowledge.keyPointsLabel}>
          <textarea
            id="research-entry-key-points"
            value={keyPoints}
            onChange={(event) => setKeyPoints(event.target.value)}
            rows={2}
            className={inputClass}
            placeholder="每行一条要点"
          />
        </Field>
        <Field id="research-entry-details" label={RESEARCH_COPY.knowledge.detailsLabel}>
          <textarea
            id="research-entry-details"
            value={details}
            onChange={(event) => setDetails(event.target.value)}
            rows={4}
            className={inputClass}
            placeholder="可按 [[知识页标题]] 引用其他知识页"
          />
        </Field>
        <Field id="research-entry-evidence-refs" label={RESEARCH_COPY.knowledge.evidenceTitle}>
          <input
            id="research-entry-evidence-refs"
            value={evidenceRefs}
            onChange={(event) => setEvidenceRefs(event.target.value)}
            className={inputClass}
            placeholder="MAT-001#p-09；MAT-002#p-03"
          />
        </Field>
        {category.key === "business_rule" || category.key === "open_question" ? (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field id="research-entry-condition" label={RESEARCH_COPY.entryConditionLabel}>
              <input id="research-entry-condition" value={condition} onChange={(event) => setCondition(event.target.value)} className={inputClass} />
            </Field>
            <Field id="research-entry-action" label={RESEARCH_COPY.entryActionLabel}>
              <input id="research-entry-action" value={action} onChange={(event) => setAction(event.target.value)} className={inputClass} />
            </Field>
            <Field id="research-entry-exception" label={RESEARCH_COPY.entryExceptionLabel}>
              <input id="research-entry-exception" value={exception} onChange={(event) => setException(event.target.value)} className={inputClass} />
            </Field>
          </div>
        ) : null}
        {category.key === "business_process" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="research-entry-flow-steps" label={RESEARCH_COPY.entryFlowStepsLabel}>
              <textarea
                id="research-entry-flow-steps"
                value={flowSteps}
                onChange={(event) => setFlowSteps(event.target.value)}
                rows={2}
                className={inputClass}
                placeholder={RESEARCH_COPY.entryFlowStepsPlaceholder}
              />
            </Field>
            <Field id="research-entry-flow-exception" label={RESEARCH_COPY.entryFlowExceptionLabel}>
              <textarea
                id="research-entry-flow-exception"
                value={flowException}
                onChange={(event) => setFlowException(event.target.value)}
                rows={2}
                className={inputClass}
                placeholder={RESEARCH_COPY.entryFlowExceptionPlaceholder}
              />
            </Field>
          </div>
        ) : null}
        {category.key === "pain_goal" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="research-entry-constraint-category" label={RESEARCH_COPY.entryConstraintCategoryLabel}>
              <select
                id="research-entry-constraint-category"
                value={constraintCategory}
                onChange={(event) => setConstraintCategory(event.target.value)}
                className={inputClass}
              >
                <option value="">{RESEARCH_COPY.entryConstraintUnset}</option>
                {CONSTRAINT_CATEGORY_OPTIONS.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </Field>
            <Field id="research-entry-constraint-impact" label={RESEARCH_COPY.entryConstraintImpactLabel}>
              <select
                id="research-entry-constraint-impact"
                value={constraintImpact}
                onChange={(event) => setConstraintImpact(event.target.value)}
                className={inputClass}
              >
                <option value="">{RESEARCH_COPY.entryConstraintUnset}</option>
                {CONSTRAINT_IMPACT_OPTIONS.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </Field>
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="research-entry-source" label={RESEARCH_COPY.entrySourceLabel}>
            <input id="research-entry-source" value={source} onChange={(event) => setSource(event.target.value)} className={inputClass} placeholder={RESEARCH_COPY.knowledgeEntrySourcePlaceholder} />
          </Field>
          <Field id="research-entry-related" label={RESEARCH_COPY.entryRelatedLabel} hint={RESEARCH_COPY.materialRelatedPlaceholder}>
            <input id="research-entry-related" value={related} onChange={(event) => setRelated(event.target.value)} className={inputClass} placeholder={RESEARCH_COPY.materialRelatedPlaceholder} />
          </Field>
        </div>
        <Field id="research-entry-status" label={RESEARCH_COPY.entryStatusLabel} hint={RESEARCH_COPY.knowledgeEntryStatusHint}>
          <select id="research-entry-status" value={status} onChange={(event) => setStatus(event.target.value)} className={inputClass}>
            {KNOWLEDGE_ENTRY_STATUSES.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </Field>
        {error ? <ErrorLine>{error}</ErrorLine> : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" disabled={busy}>{busy ? RESEARCH_COPY.entrySaving : RESEARCH_COPY.entrySave}</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onCancel}>{RESEARCH_COPY.materialCancelEdit}</Button>
        </div>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Output / candidate requirements (unchanged capability)
// ---------------------------------------------------------------------------

function RequirementsZone({
  wsId,
  project,
  candidates,
  selected,
  contracts,
  catalog,
  definitions,
  seed,
  view,
  onViewChange,
  actor,
  onSeedConsumed,
  onSelectRequirement,
  onChanged,
  onOpenWorkbench,
  onGoDocsAnalysis,
  onGoKnowledge,
  onAddMaterial,
  onOpenEvidence,
  onOpenMaterial,
  onOpenKnowledge,
  topActions,
}: {
  topActions: React.ReactNode;
  wsId: string;
  project: Project;
  candidates: readonly WorkbenchRequirement[];
  selected: WorkbenchRequirement | null;
  contracts: readonly ContractRecord[];
  catalog: ProjectKnowledgeBase | null;
  definitions: readonly IssueProperty[];
  seed: CandidateSeed | null;
  view: RequirementViewKey;
  onViewChange: (view: RequirementViewKey) => void;
  actor: string;
  onSeedConsumed: () => void;
  onSelectRequirement: (requirementId: string) => void;
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
  onGoDocsAnalysis: (requirementId?: string | null) => void;
  onGoKnowledge: () => void;
  onAddMaterial: (trigger?: HTMLElement | null) => void;
  onOpenEvidence: (ref: EvidenceRef) => void;
  onOpenMaterial: (materialId: string) => void;
  onOpenKnowledge: (entryId: string) => void;
}) {
  const createIssue = useCreateIssue();
  const updateIssue = useUpdateIssue();
  const labels = useQuery(labelListOptions(wsId));
  const properties = useQuery(propertyListOptions(wsId));
  const workflows = useQuery(issueWorkflowListOptions(wsId));
  const projectDetail = useQuery(projectDetailOptions(wsId, project.id));
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [source, setSource] = useState<RequirementSource>("客户");
  const [priority, setPriority] = useState<IssuePriority>("medium");
  const [targetVersion, setTargetVersion] = useState("");
  const [traceMaterials, setTraceMaterials] = useState<string[]>([]);
  const [traceKnowledge, setTraceKnowledge] = useState<string[]>([]);
  const [feedback, setFeedback] = useState("");
  const [note, setNote] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdNotice, setCreatedNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<RequirementFilter>({
    state: "all",
    priority: "all",
    confirmer: "all",
  });
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const materialOptions = catalog?.materials ?? [];
  const knowledgeOptions = useMemo(
    () => (catalog?.knowledge ?? []).flatMap((category) => category.entries),
    [catalog],
  );
  const selectedCandidate = selected && candidates.some((row) => row.id === selected.id) ? selected : null;
  const filtered = useMemo(
    () => filterRequirements(candidates, filter, definitions),
    [candidates, filter, definitions],
  );
  const propertiesReady = hasRequirementProperties(definitions);
  const stateDefinition = definitions.find((definition) => definition.name.trim() === REQUIREMENT_STATE_PROPERTY_NAME);
  const confirmerDefinition = definitions.find((definition) => definition.name.trim() === CONFIRMER_PROPERTY_NAME);
  const confirming = Boolean(selectedCandidate && confirmingId === selectedCandidate.id);

  useEffect(() => {
    setFilter({ state: "all", priority: "all", confirmer: "all" });
    setConfirmingId(null);
    setWriteError(null);
    setNotice(null);
  }, [project.id]);

  useEffect(() => {
    if (!seed) return;
    setTitle(seed.title);
    setDescription(seed.description);
    setTraceMaterials(Array.from(new Set([...seed.materials, ...(seed.evidenceRefs ?? [])])));
    setTraceKnowledge(seed.knowledge);
    setFeedback("");
    setNote("");
    setShowCreate(true);
    setCreateError(null);
    setCreatedNotice(null);
    onSeedConsumed();
  }, [seed, onSeedConsumed]);

  const toggle = (list: string[], value: string, update: (next: string[]) => void) => {
    update(list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value]);
  };

  const submitCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creating) return;
    if (!title.trim()) { setCreateError(RESEARCH_COPY.candidateTitleRequired); return; }
    const labelIds = resolveRequirementLabels(labels.data ?? [], source);
    if (!labelIds.requirement) { setCreateError(RESEARCH_COPY.candidateLabelMissing); return; }
    setCreating(true);
    setCreateError(null);
    setCreatedNotice(null);
    try {
      const workflow =
        (workflows.data ?? []).find((entry) => entry.id === projectDetail.data?.workflow_id) ??
        (workflows.data ?? []).find((entry) => entry.is_default) ??
        null;
      const status = candidateInitialStatus(
        workflow ? workflowMiddleKeys(workflow) : [],
        workflow ? workflow.steps.some((step) => step.status_key === "backlog") : false,
      );
      const body = withSourceTrace(description, { source, materials: traceMaterials, knowledge: traceKnowledge, feedback, note });
      const propertyIds = resolveRequirementProperties(properties.data ?? [], source);
      const created = await createIssue.mutateAsync({
        title: title.trim(),
        description: body,
        status,
        priority,
        project_id: project.id,
        label_ids: [labelIds.requirement, labelIds.source].filter((id): id is string => typeof id === "string"),
        properties: requirementPropertyValues(propertyIds, targetVersion, { requirementType: "标准", startPhase: "调研", level: "L0", requirementState: "候选" }),
      });
      const createdId = created.identifier || created.id;
      setTitle("");
      setDescription("");
      setTargetVersion("");
      setTraceMaterials([]);
      setTraceKnowledge([]);
      setFeedback("");
      setNote("");
      setShowCreate(false);
      setCreatedNotice(RESEARCH_COPY.candidateCreated(createdId));
      onChanged();
      if (createdId) onSelectRequirement(createdId);
    } catch (error) {
      setCreateError(`${RESEARCH_COPY.candidateCreateFailed}${errorText(error)}`);
    } finally {
      setCreating(false);
    }
  };

  const writeRequirement = async (
    requirement: WorkbenchRequirement,
    nextDescription: string,
    propertySet?: IssuePropertyValues,
  ): Promise<boolean> => {
    const issueId = requirement.issueId ?? requirement.id;
    setBusy(true);
    setWriteError(null);
    try {
      await updateIssue.mutateAsync({
        id: issueId,
        description: nextDescription,
        description_base: requirement.description ?? "",
      });
      if (propertySet && Object.keys(propertySet).length > 0) {
        try {
          await api.batchUpdateIssues([issueId], {}, { properties: { set: propertySet } });
        } catch (propertyError) {
          // The description already landed; refresh so the UI shows the change
          // record and ask the user to retry the property write.
          onChanged();
          setWriteError(`${RESEARCH_COPY.requirementPropertyWriteFailed}${errorText(propertyError)}`);
          return false;
        }
      }
      onChanged();
      return true;
    } catch (error) {
      const conflict = isRevisionConflict(error);
      setWriteError(
        `${RESEARCH_COPY.requirementWriteFailed}${conflict ? RESEARCH_COPY.requirementWriteConflict : errorText(error)}`,
      );
      if (conflict) onChanged();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const transitionRequirement = async (
    requirement: WorkbenchRequirement,
    to: RequirementState,
    options?: { note?: string; confirmation?: RequirementConfirmationInput },
  ) => {
    const from = requirementStateOf(requirement, definitions);
    const result = transitionPatch({
      description: requirement.description ?? "",
      from,
      to,
      actor,
      at: new Date(),
      note: options?.note,
      confirmation: options?.confirmation,
    });
    if (!result.ok) {
      setWriteError(result.reason);
      return;
    }
    const propertySet: IssuePropertyValues = {};
    if (stateDefinition) {
      propertySet[stateDefinition.id] = requirementStateOptionId(definitions, to);
    }
    if (to === "已确认" && options?.confirmation && confirmerDefinition) {
      propertySet[confirmerDefinition.id] = confirmerOptionId(definitions, options.confirmation.role);
    }
    const ok = await writeRequirement(requirement, result.description, propertySet);
    if (ok) {
      setNotice(RESEARCH_COPY.requirementTransitionDone(to));
      setConfirmingId(null);
    }
  };

  const saveSection = async (field: RequirementSectionField, value: string | string[]) => {
    if (!selectedCandidate) return;
    const patch = sectionEditPatch({
      description: selectedCandidate.description ?? "",
      field,
      value,
      actor,
      at: new Date(),
    });
    setNotice(null);
    await writeRequirement(selectedCandidate, patch.description);
  };

  return (
    <div
      data-output-zone
      data-requirements-zone
      className="@container flex min-h-0 min-w-0 flex-1 flex-col gap-4"
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        <div data-output-header className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="font-heading text-title-sm font-semibold">{RESEARCH_COPY.outputTitle}</h2>
            <Badge variant="outline" className="shrink-0 tabular-nums">{RESEARCH_COPY.outputCount(candidates.length)}</Badge>
          </div>
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            {topActions}
            <Button type="button" size="sm" variant="outline" onClick={() => setShowCreate((value) => !value)}>
              {RESEARCH_COPY.newCandidate}
            </Button>
          </div>
        </div>
        <p className="min-w-0 text-caption text-muted-foreground">{RESEARCH_COPY.outputHint}</p>
        {!propertiesReady ? (
          <p role="status" data-requirement-props-missing className="min-w-0 break-words text-caption text-muted-foreground">
            {RESEARCH_COPY.requirementPropsMissing}
          </p>
        ) : null}
      </div>

      {candidates.length > 0 ? (
        <div data-requirement-toolbar className="flex min-w-0 flex-wrap items-center gap-2">
          <div role="group" aria-label={RESEARCH_COPY.requirementViewLabel} className="flex items-center gap-1">
            {(["list", "board"] as const).map((key) => (
              <Button
                key={key}
                type="button"
                size="xs"
                variant={view === key ? "default" : "outline"}
                aria-pressed={view === key}
                data-requirement-view={key}
                onClick={() => onViewChange(key)}
              >
                {key === "list" ? RESEARCH_COPY.requirementViewList : RESEARCH_COPY.requirementViewBoard}
              </Button>
            ))}
          </div>
          <label className="flex min-w-0 items-center gap-1 text-caption text-muted-foreground">
            {RESEARCH_COPY.requirementFilterState}
            <select
              aria-label={RESEARCH_COPY.requirementFilterState}
              value={filter.state}
              onChange={(event) =>
                setFilter((prev) => ({ ...prev, state: event.target.value as RequirementFilter["state"] }))
              }
              className={inputClass}
            >
              <option value="all">{RESEARCH_COPY.requirementFilterAll}</option>
              {REQUIREMENT_STATES.map((state) => (
                <option key={state} value={state}>{state}</option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 items-center gap-1 text-caption text-muted-foreground">
            {RESEARCH_COPY.requirementFilterPriority}
            <select
              aria-label={RESEARCH_COPY.requirementFilterPriority}
              value={filter.priority}
              onChange={(event) =>
                setFilter((prev) => ({ ...prev, priority: event.target.value as RequirementFilter["priority"] }))
              }
              className={inputClass}
            >
              <option value="all">{RESEARCH_COPY.requirementFilterAll}</option>
              {REQUIREMENT_PRIORITIES.map((priorityValue) => (
                <option key={priorityValue} value={priorityValue}>{priorityValue}</option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 items-center gap-1 text-caption text-muted-foreground">
            {RESEARCH_COPY.requirementFilterConfirmer}
            <select
              aria-label={RESEARCH_COPY.requirementFilterConfirmer}
              value={filter.confirmer}
              onChange={(event) =>
                setFilter((prev) => ({ ...prev, confirmer: event.target.value as RequirementFilter["confirmer"] }))
              }
              className={inputClass}
            >
              <option value="all">{RESEARCH_COPY.requirementFilterAll}</option>
              {CONFIRMER_ROLES.map((role) => (
                <option key={role} value={role}>{role}</option>
              ))}
            </select>
          </label>
        </div>
      ) : null}

      {createdNotice ? (
        <p role="status" className="min-w-0 break-words rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground">{createdNotice}</p>
      ) : null}
      {notice ? (
        <p role="status" data-requirement-notice className="min-w-0 break-words rounded-lg border bg-muted/30 px-3 py-2 text-caption text-muted-foreground">{notice}</p>
      ) : null}
      {writeError ? (
        <p role="alert" data-requirement-write-error className="min-w-0 break-words rounded-lg border px-3 py-2 text-caption">
          <ErrorLine>{writeError}</ErrorLine>
        </p>
      ) : null}

      {showCreate ? (
        <form aria-label={RESEARCH_COPY.newCandidate} onSubmit={submitCreate} className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2">
          <Field id="research-candidate-title" label={RESEARCH_COPY.candidateTitleLabel}>
            <input id="research-candidate-title" value={title} onChange={(event) => setTitle(event.target.value)} className={inputClass} />
          </Field>
          <Field id="research-candidate-source" label={RESEARCH_COPY.candidateSourceLabel}>
            <select id="research-candidate-source" value={source} onChange={(event) => setSource(event.target.value as RequirementSource)} className={inputClass}>
              {REQUIREMENT_SOURCES.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </Field>
          <Field id="research-candidate-priority" label={RESEARCH_COPY.candidatePriorityLabel}>
            <select id="research-candidate-priority" value={priority} onChange={(event) => setPriority(event.target.value as IssuePriority)} className={inputClass}>
              {PRIORITY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </Field>
          <Field id="research-candidate-version" label={RESEARCH_COPY.candidateTargetVersionLabel}>
            <input id="research-candidate-version" value={targetVersion} onChange={(event) => setTargetVersion(event.target.value)} className={inputClass} />
          </Field>
          <div className="sm:col-span-2">
            <Field id="research-candidate-description" label={RESEARCH_COPY.candidateDescriptionLabel}>
              <textarea id="research-candidate-description" value={description} onChange={(event) => setDescription(event.target.value)} rows={3} className={inputClass} placeholder={RESEARCH_COPY.candidateDescriptionPlaceholder} />
            </Field>
          </div>
          <fieldset className="grid min-w-0 gap-1.5 rounded-lg border p-3 sm:col-span-2">
            <legend className="px-1 text-label font-medium">{RESEARCH_COPY.candidateTraceMaterialsLabel}</legend>
            {materialOptions.length === 0 ? (
              <p className="text-caption text-muted-foreground">{RESEARCH_COPY.materialEmpty}</p>
            ) : (
              <>
                <p className="text-caption text-muted-foreground">{RESEARCH_COPY.candidateTraceMaterialsHint}</p>
                {traceMaterials.length > 0 ? (
                  <p data-trace-materials-selected className="min-w-0 break-words text-caption text-muted-foreground">
                    {`${RESEARCH_COPY.candidateTraceMaterials}：${traceMaterials.join("、")}`}
                  </p>
                ) : null}
                <div className="grid max-h-56 min-w-0 gap-2 overflow-y-auto sm:grid-cols-2">
                  {materialOptions.map((material) => {
                    const paragraphs = splitMaterialParagraphs(material.searchableText, material.speaker);
                    return (
                      <div key={material.materialId || material.docId} className="grid min-w-0 content-start gap-1 rounded-md border border-surface-border p-2">
                        <label className="flex min-w-0 items-center gap-2 text-label">
                          <input type="checkbox" checked={traceMaterials.includes(material.materialId)} onChange={() => toggle(traceMaterials, material.materialId, setTraceMaterials)} />
                          <span className="min-w-0 truncate">
                            <span className="mr-1 font-mono text-caption text-muted-foreground">{material.materialId}</span>
                            {materialDisplayName(material)}
                          </span>
                        </label>
                        {paragraphs.length > 0 ? (
                          <div className="grid min-w-0 gap-0.5 pl-4">
                            {paragraphs.map((paragraph) => {
                              const ref = `${material.materialId}#${paragraph.anchor}`;
                              return (
                                <label key={paragraph.anchor} data-evidence-option={ref} className="flex min-w-0 items-center gap-2 text-caption text-muted-foreground">
                                  <input type="checkbox" checked={traceMaterials.includes(ref)} onChange={() => toggle(traceMaterials, ref, setTraceMaterials)} />
                                  <span className="min-w-0 truncate" title={paragraph.text}>
                                    <span className="mr-1 font-mono">{RESEARCH_COPY.candidateTraceParagraph(paragraph.anchor)}</span>
                                    {paragraph.text}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </fieldset>
          <fieldset className="grid min-w-0 gap-1.5 rounded-lg border p-3 sm:col-span-2">
            <legend className="px-1 text-label font-medium">{RESEARCH_COPY.candidateTraceKnowledgeLabel}</legend>
            {knowledgeOptions.length === 0 ? (
              <p className="text-caption text-muted-foreground">{RESEARCH_COPY.knowledgeEmpty}</p>
            ) : (
              <div className="grid max-h-36 min-w-0 gap-1 overflow-y-auto sm:grid-cols-2">
                {knowledgeOptions.map((entry) => (
                  <label key={entry.id} className="flex min-w-0 items-center gap-2 text-label">
                    <input type="checkbox" checked={traceKnowledge.includes(entry.id)} onChange={() => toggle(traceKnowledge, entry.id, setTraceKnowledge)} />
                    <span className="min-w-0 truncate">
                      <span className="mr-1 font-mono text-caption text-muted-foreground">{entry.id}</span>
                      {entry.title}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <Field id="research-candidate-feedback" label={RESEARCH_COPY.candidateTraceFeedbackLabel}>
            <input id="research-candidate-feedback" value={feedback} onChange={(event) => setFeedback(event.target.value)} className={inputClass} placeholder={RESEARCH_COPY.candidateTraceFeedbackPlaceholder} />
          </Field>
          <Field id="research-candidate-note" label={RESEARCH_COPY.candidateTraceNoteLabel}>
            <input id="research-candidate-note" value={note} onChange={(event) => setNote(event.target.value)} className={inputClass} />
          </Field>
          <p className="text-caption text-muted-foreground sm:col-span-2">{RESEARCH_COPY.candidateTraceHint}</p>
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <Button type="submit" size="sm" disabled={creating}>{creating ? RESEARCH_COPY.candidateCreating : RESEARCH_COPY.candidateCreate}</Button>
            <Button type="button" size="sm" variant="outline" disabled={creating} onClick={() => { setShowCreate(false); setCreateError(null); }}>
              {RESEARCH_COPY.materialCancelEdit}
            </Button>
            {createError ? <ErrorLine>{createError}</ErrorLine> : null}
          </div>
        </form>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-col gap-3 @4xl:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          {candidates.length === 0 ? (
            <div
              data-zone-empty="requirements"
              className="grid min-h-40 place-items-center rounded-xl border border-dashed p-6 text-center"
            >
              <div className="grid max-w-md justify-items-center gap-2">
                <p className="text-title-sm font-semibold text-foreground">
                  {RESEARCH_COPY.zoneEmpty.requirements.title}
                </p>
                <p className="text-caption text-muted-foreground">
                  {RESEARCH_COPY.zoneEmpty.requirements.hint}
                </p>
                <p className="text-caption text-muted-foreground">{RESEARCH_COPY.outputEmptyHint}</p>
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  <Button type="button" size="sm" variant="outline" onClick={onGoKnowledge}>
                    {RESEARCH_COPY.zoneEmpty.requirements.goKnowledge}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={(event) => onAddMaterial(event.currentTarget)}
                  >
                    {RESEARCH_COPY.zoneEmpty.requirements.addMaterial}
                  </Button>
                </div>
              </div>
            </div>
          ) : view === "board" ? (
            <RequirementBoard
              requirements={filtered}
              definitions={definitions}
              selectedId={selectedCandidate?.id ?? null}
              busy={busy}
              onSelect={onSelectRequirement}
              onTransition={(row, to) => void transitionRequirement(row, to)}
              onRequestConfirm={(row) => {
                onSelectRequirement(row.id);
                setConfirmingId(row.id);
              }}
            />
          ) : (
            <CandidateTable
              candidates={filtered}
              contracts={contracts}
              definitions={definitions}
              selectedId={selectedCandidate?.id ?? null}
              onSelect={onSelectRequirement}
              onGoDocsAnalysis={onGoDocsAnalysis}
              onOpenWorkbench={onOpenWorkbench}
            />
          )}
          {candidates.length > 0 && filtered.length === 0 ? (
            <p data-requirement-filter-empty className="min-w-0 text-caption text-muted-foreground">
              {RESEARCH_COPY.requirementFilterEmpty}
            </p>
          ) : null}
          {candidates.length > 0 && !selectedCandidate ? (
            <div
              data-candidate-select-hint
              className="flex min-w-0 items-center justify-center rounded-xl border bg-card px-4 py-3 text-center text-caption text-muted-foreground"
            >
              {RESEARCH_COPY.candidateSelectHint}
            </div>
          ) : null}
        </div>
        {selectedCandidate ? (
          <div className="flex min-w-0 flex-col gap-3 @4xl:w-[380px] @4xl:shrink-0">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {selectedCandidate.requirementType === "轻量" ? (
                <p className="text-caption text-muted-foreground">{RESEARCH_COPY.candidateLightweightNote}</p>
              ) : (
                <Button type="button" size="xs" variant="outline" onClick={() => onGoDocsAnalysis(selectedCandidate.id)}>
                  <ArrowRight aria-hidden="true" />
                  {RESEARCH_COPY.candidateAnalyze}
                </Button>
              )}
            </div>
            <RequirementDetailPanel
              requirement={selectedCandidate}
              definitions={definitions}
              catalog={catalog}
              projectId={project.id}
              busy={busy}
              confirming={confirming}
              onConfirmingChange={(open) => setConfirmingId(open ? selectedCandidate.id : null)}
              onTransition={(to, options) => void transitionRequirement(selectedCandidate, to, options)}
              onSaveSection={(field, value) => void saveSection(field, value)}
              onOpenEvidence={onOpenEvidence}
              onOpenMaterial={onOpenMaterial}
              onOpenKnowledge={onOpenKnowledge}
            />
          </div>
        ) : null}
      </div>
      <span className="sr-only">{`${project.id} ${wsId}`}</span>
    </div>
  );
}

function CandidateTable({
  candidates,
  contracts,
  definitions,
  selectedId,
  onSelect,
  onGoDocsAnalysis,
  onOpenWorkbench,
}: {
  candidates: readonly WorkbenchRequirement[];
  contracts: readonly ContractRecord[];
  definitions: readonly IssueProperty[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onGoDocsAnalysis: (id?: string | null) => void;
  onOpenWorkbench: (href: string | undefined) => void;
}) {
  const propertiesReady = hasRequirementProperties(definitions);
  return (
    <div
      data-candidate-table
      className="@container min-h-0 min-w-0 flex-1 overflow-y-auto rounded-xl border bg-card"
    >
      <table className="block w-full border-collapse text-left text-label @3xl:table">
        <thead className="hidden @3xl:table-header-group">
          <tr className="bg-muted/40 text-caption text-muted-foreground">
            <th className="whitespace-nowrap px-2.5 py-2 font-medium">{RESEARCH_COPY.colId}</th>
            <th className="px-2.5 py-2 font-medium">{RESEARCH_COPY.colTitle}</th>
            <th className="whitespace-nowrap px-2.5 py-2 font-medium">{RESEARCH_COPY.colStatus}</th>
            <th className="whitespace-nowrap px-2.5 py-2 font-medium">{RESEARCH_COPY.colOrigin}</th>
            <th className="whitespace-nowrap px-2.5 py-2 font-medium">{RESEARCH_COPY.colPriority}</th>
            <th className="whitespace-nowrap px-2.5 py-2 font-medium">{RESEARCH_COPY.colProgress}</th>
            <th className="px-2.5 py-2 font-medium" />
          </tr>
        </thead>
        <tbody className="block @3xl:table-row-group">
          {candidates.map((row) => {
            const rowSelected = row.id === selectedId;
            const progress = requirementProgress(row, contracts);
            const open = (event: MouseEvent | KeyboardEvent) => { event.stopPropagation(); onOpenWorkbench(row.href); };
            const analyze = (event: MouseEvent | KeyboardEvent) => { event.stopPropagation(); onGoDocsAnalysis(row.id); };
            const lightweight = row.requirementType === "轻量";
            return (
              <tr
                key={row.id}
                data-requirement={row.id}
                data-selected={rowSelected}
                tabIndex={0}
                onClick={() => onSelect(row.id)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  onSelect(row.id);
                }}
                className={cn(
                  "flex min-w-0 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1.5 border-t px-3 py-2 transition-colors hover:bg-muted/40 motion-reduce:transition-none @3xl:table-row",
                  focusRing(),
                  rowSelected ? "bg-primary/5" : undefined,
                )}
              >
                <td className="order-1 whitespace-nowrap py-0 font-mono text-caption text-muted-foreground @3xl:table-cell @3xl:px-2.5 @3xl:py-2">
                  {row.id}
                </td>
                <td className="order-3 w-full min-w-0 py-0 font-medium @3xl:table-cell @3xl:w-auto @3xl:px-2.5 @3xl:py-2">
                  <span className="block min-w-0 truncate" title={row.title}>{row.title}</span>
                </td>
                <td className="order-2 ml-auto flex min-w-0 items-center gap-1 whitespace-nowrap py-0 @3xl:table-cell @3xl:ml-0 @3xl:px-2.5 @3xl:py-2">
                  <span className="text-caption text-muted-foreground @3xl:hidden">{`${RESEARCH_COPY.colStatus}：`}</span>
                  <Badge variant="outline">{workbenchSliceLabel("research", row)}</Badge>
                  <Badge
                    variant="outline"
                    data-requirement-state={propertiesReady ? requirementStateOf(row, definitions) : "未设置"}
                  >
                    {propertiesReady ? requirementStateOf(row, definitions) : RESEARCH_COPY.requirementStateUnset}
                  </Badge>
                  {confirmerOf(row, definitions) ? (
                    <Badge variant="outline" data-requirement-confirmer={confirmerOf(row, definitions)}>
                      {confirmerOf(row, definitions)}
                    </Badge>
                  ) : null}
                </td>
                <td className="order-4 whitespace-nowrap py-0 text-caption @3xl:table-cell @3xl:px-2.5 @3xl:py-2 @3xl:text-label">
                  <span className="text-muted-foreground @3xl:hidden">{`${RESEARCH_COPY.colOrigin}：`}</span>
                  {requirementOriginLabel(row)}
                </td>
                <td className="order-5 whitespace-nowrap py-0 text-caption @3xl:table-cell @3xl:px-2.5 @3xl:py-2 @3xl:text-label">
                  <span className="text-muted-foreground @3xl:hidden">{`${RESEARCH_COPY.colPriority}：`}</span>
                  {row.priority}
                </td>
                <td
                  className="order-6 whitespace-nowrap py-0 text-caption tabular-nums @3xl:table-cell @3xl:px-2.5 @3xl:py-2 @3xl:text-label"
                  data-progress={progress ? progress.percent : ""}
                >
                  <span className="text-muted-foreground @3xl:hidden">{`${RESEARCH_COPY.colProgress}：`}</span>
                  {progress ? RESEARCH_COPY.progressValue(progress.percent) : RESEARCH_COPY.progressUnavailable}
                </td>
                <td className="order-7 flex w-full min-w-0 justify-end py-0 @3xl:table-cell @3xl:w-auto @3xl:px-2.5 @3xl:py-2">
                  <div className="flex min-w-0 flex-wrap justify-end gap-1.5">
                    {!lightweight ? (
                      <Button type="button" variant="outline" size="xs" onClick={analyze} onKeyDown={analyze}>{RESEARCH_COPY.candidateAnalyze}</Button>
                    ) : null}
                    {row.href ? (
                      <Button type="button" variant="outline" size="xs" onClick={open} onKeyDown={open}>{RESEARCH_COPY.candidateOpenWorkbench}</Button>
                    ) : null}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
