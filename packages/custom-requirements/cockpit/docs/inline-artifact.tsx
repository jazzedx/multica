"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  docCommentsOptions,
  docDetailOptions,
  docVersionsOptions,
  docVersionOptions,
  useUpdateDoc,
} from "@multica/core/docs";
import { issueTimelineOptions, useUpdateIssue } from "@multica/core/issues";
import type { DocVersion, IssueStatus } from "@multica/core/types";
import { AlertCircle, Check, FileText, LoaderCircle, Sparkles } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import {
  ANALYSIS_GATE_SEQUENCE,
  ANALYSIS_GATE_SHORT_LABELS,
  ANALYSIS_GATE_TITLES,
  nextAnalysisGate,
  type AnalysisGateId,
} from "../../lifecycle";
import type { WorkbenchRequirement } from "../workbench-model";
import { ArtifactLedger } from "./artifact-ledger";
import { askWorkshopAssistant, gateProblemsFromError, submitRequirementGate } from "./api";
import { DOCS_COPY } from "./copy";
import { ActionToast } from "./guidance";
import { humanizeRuleLabel } from "./guidance-model";
import {
  buildG3SoftRisks,
  buildInlineDiff,
  buildInlineDocumentView,
  buildInlineSources,
  composeKnowledgeFullText,
  deriveArtifactStatus,
  gateForArtifactKind,
  inlineGateBarState,
  inlineSourceSummary,
  parseGateComments,
  parseGateDocuments,
  selectInlineArtifacts,
  type GateBoundDocument,
  type InlineArtifactRef,
  type InlineArtifactStatus,
  type InlineGateRecord,
  type InlineSourceRef,
} from "./inline-artifact-model";
import { deriveSignOffState, type SignOffState } from "./ledger-model";
import { InlinePendingDecisions } from "./pending-cards";
import {
  artifactReadingProgress,
  buildArtifactReadingSections,
  shouldShowArtifactToc,
} from "./reading-model";
import {
  buildInlinePendingDecisions,
  gateRelatedDoc,
  suggestGateNextStep,
} from "./pending-model";
import { formatG3RiskNote } from "./spec-workspace-model";
import { StageDocEditor, inputClass } from "./stage-doc-editor";
import type { DocsIntent } from "./shell-model";
import {
  buildArtifactRevisionDraft,
  buildArtifactRevisionRequest,
  withPendingRevisionStatus,
  type ArtifactRevisionDraft,
} from "./write-model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function errorStatus(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const record = error as { status?: unknown; response?: { status?: unknown } };
  if (typeof record.status === "number") return record.status;
  if (typeof record.response?.status === "number") return record.response.status;
  return null;
}

function gateTimeLabel(value: string): string {
  const clean = value.trim();
  if (!clean) return "时间未知";
  const normalized = clean.includes("T") ? clean.replace("T", " ") : clean;
  return normalized.slice(0, 16);
}

function gateCode(gateId: AnalysisGateId): string {
  return ANALYSIS_GATE_SHORT_LABELS[gateId];
}

interface GateSignError {
  message: string;
  problems: string[];
}

interface InlineGateContext {
  approvedGates: readonly AnalysisGateId[];
  nextGate: AnalysisGateId | null;
  records: Partial<Record<AnalysisGateId, InlineGateRecord>>;
  g3Risks: string[];
  status: "loading" | "error" | "forbidden" | "ready";
  timelineErrorText: string;
  busyGate: AnalysisGateId | null;
  errors: Record<string, GateSignError>;
  onSign: (gateId: AnalysisGateId) => void;
  onRetryTimeline: () => void;
}

interface InlineGateBarProps {
  gateId: AnalysisGateId;
  state: "passed" | "pending" | "locked" | "loading" | "unavailable";
  record?: InlineGateRecord;
  risks: readonly string[];
  nextGateTitle: string;
  busy: boolean;
  error?: GateSignError;
  signOff?: SignOffState;
  onSign: (gateId: AnalysisGateId) => void;
}

function InlineGateBar({
  gateId,
  state,
  record,
  risks,
  nextGateTitle,
  busy,
  error,
  signOff,
  onSign,
}: InlineGateBarProps) {
  const title = ANALYSIS_GATE_TITLES[gateId];
  const code = gateCode(gateId);
  const approveLabel =
    gateId === "gate_3" && risks.length > 0
      ? DOCS_COPY.inlineArtifact.g3WithRisks(risks.length)
      : DOCS_COPY.inlineArtifact.approveGate(title);
  const memberRequired = signOff?.disabledReason === "member-required";
  const canSign = state === "pending" ? (signOff ? signOff.canSign : !busy) : false;
  const pendingReason = memberRequired
    ? DOCS_COPY.inlineArtifact.signOffMemberRequired
    : busy
      ? DOCS_COPY.inlineArtifact.approving
      : null;
  return (
    <section
      aria-label={DOCS_COPY.inlineArtifact.gateSectionLabel(title)}
      data-inline-gate={gateId}
      data-gate-state={state}
      data-signoff-state={signOff?.kind ?? state}
      className={cn(
        "grid gap-1.5 rounded-lg border p-2.5",
        state === "passed"
          ? "border-primary/30 bg-primary/5"
          : state === "pending"
            ? "border-primary bg-background"
            : "border-dashed bg-background",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge variant="outline" className="shrink-0">
          {code}
        </Badge>
        <p className="min-w-0 break-words text-label font-medium text-foreground">{title}</p>
        {state === "passed" ? (
          <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
        ) : null}
      </div>

      {state === "passed" && record ? (
        <div
          data-gate-record={gateId}
          className="grid gap-0.5 text-caption text-muted-foreground"
        >
          <p className="break-words">
            {DOCS_COPY.inlineArtifact.gateRecord(
              record.signer,
              gateTimeLabel(record.approvedAt),
            )}
          </p>
          <p className="break-words">{DOCS_COPY.inlineArtifact.gateResult(record.result)}</p>
          {record.risks && record.risks.length > 0 ? (
            <div data-gate-risks={record.risks.length} className="grid gap-0.5">
              <p className="text-caption font-medium text-foreground">
                {DOCS_COPY.inlineArtifact.gateRiskRecord(record.risks.length)}
              </p>
              <ul className="list-disc pl-4">
                {record.risks.map((risk) => (
                  <li key={risk} className="break-words">
                    {risk}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
      {state === "passed" && !record ? (
        <p data-gate-record={gateId} className="text-caption text-muted-foreground">
          {DOCS_COPY.inlineArtifact.gateRecordSyncing}
        </p>
      ) : null}

      {state === "pending" ? (
        <div className="grid gap-1.5">
          <p className="text-caption text-muted-foreground">
            {DOCS_COPY.inlineArtifact.gateNeedsHuman}
          </p>
          {gateId === "gate_3" && risks.length > 0 ? (
            <div data-gate-soft-risks={risks.length} className="grid gap-0.5 text-caption">
              <p className="text-muted-foreground">
                {DOCS_COPY.inlineArtifact.softRiskList(risks.length)}
              </p>
              <ul className="list-disc pl-4 text-muted-foreground">
                {risks.map((risk) => (
                  <li key={risk} className="break-words">
                    {risk}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="grid gap-1">
            <div>
              <Button
                type="button"
                size="xs"
                data-gate-sign={gateId}
                data-gate-sign-blocked={memberRequired ? "member-required" : undefined}
                disabled={!canSign}
                onClick={() => {
                  if (canSign) onSign(gateId);
                }}
              >
                {busy && !memberRequired ? DOCS_COPY.inlineArtifact.approving : approveLabel}
              </Button>
            </div>
            {pendingReason && memberRequired ? (
              <p data-gate-sign-reason="member-required" className="text-caption text-muted-foreground">
                {pendingReason}
              </p>
            ) : null}
          </div>
          {error ? (
            <div
              role="alert"
              data-gate-error={gateId}
              className="grid gap-1 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive"
            >
              <p className="flex items-start gap-1.5">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{error.message}</span>
              </p>
              {error.problems.length > 0 ? (
                <ul data-gate-problems className="list-disc pl-4">
                  {error.problems.map((problem) => (
                    <li key={problem} className="break-words">
                      {problem}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {error ? (
            <ActionToast
              tone="error"
              message={DOCS_COPY.guidance.toast.failed}
              next={DOCS_COPY.guidance.toast.retry}
              onNext={() => onSign(gateId)}
            />
          ) : null}
        </div>
      ) : null}

      {state === "locked" ? (
        <p className="text-caption text-muted-foreground">
          {DOCS_COPY.inlineArtifact.gateLocked(nextGateTitle)}
        </p>
      ) : null}
      {state === "loading" ? (
        <p role="status" className="flex items-center gap-1.5 text-caption text-muted-foreground">
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {DOCS_COPY.inlineArtifact.gateLoading}
        </p>
      ) : null}
      {state === "unavailable" ? (
        <div className="grid gap-1">
          <p className="text-caption text-muted-foreground">
            {DOCS_COPY.inlineArtifact.gateUnavailable}
          </p>
          {memberRequired ? (
            <div className="grid gap-1">
              <div>
                <Button
                  type="button"
                  size="xs"
                  data-gate-sign={gateId}
                  data-gate-sign-blocked="member-required"
                  disabled
                >
                  {approveLabel}
                </Button>
              </div>
              <p data-gate-sign-reason="member-required" className="text-caption text-muted-foreground">
                {DOCS_COPY.inlineArtifact.signOffGateDisabled}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function tabButtonClass(active: boolean): string {
  return cn(
    "rounded-md border px-2.5 py-1 text-caption transition-colors duration-150",
    "motion-reduce:transition-none",
    active ? "border-primary/40 bg-primary/5 font-medium text-foreground" : "bg-background",
    focusRing(),
  );
}

function gateStateFor(
  gateId: AnalysisGateId,
  gate: InlineGateContext,
): "passed" | "pending" | "locked" | "loading" | "unavailable" {
  if (gate.status === "loading") return "loading";
  if (gate.status === "error" || gate.status === "forbidden") return "unavailable";
  return inlineGateBarState({ approvedGates: gate.approvedGates, gateId });
}

interface InlineArtifactCardProps {
  wsId: string;
  projectId?: string;
  catalog: NonNullable<InlineArtifactStreamProps["catalog"]>;
  ref: InlineArtifactRef;
  requirements: readonly WorkbenchRequirement[];
  gate?: InlineGateContext;
  onChanged?: () => void;
  onRefreshCatalog?: () => void;
  /** Enter the low-frequency focused review mode from the artifact header. */
  onFocusReview?: (ref: InlineArtifactRef) => void;
  /** Section heading or rule id located from global search / pending jumps. */
  highlightId?: string | null;
}

function revisionSourcesText(draft: ArtifactRevisionDraft): string {
  if (draft.sources.length === 0) return DOCS_COPY.inlineArtifact.revisionSourcesEmpty;
  if (draft.sources.every((source) => source.fromCurrent)) {
    return DOCS_COPY.inlineArtifact.revisionSourcesCurrent(
      draft.sources.map((source) => source.id).join("、"),
    );
  }
  return DOCS_COPY.inlineArtifact.revisionSourcesCited(
    draft.sources
      .map((source) =>
        source.title && source.title !== source.id ? `${source.id}《${source.title}》` : source.id,
      )
      .join("、"),
  );
}

function InlineArtifactCard({
  wsId,
  projectId,
  catalog,
  ref,
  requirements,
  gate,
  onChanged,
  onRefreshCatalog,
  onFocusReview,
  highlightId,
}: InlineArtifactCardProps) {
  const [activeTab, setActiveTab] = useState<"body" | "diff" | "sources" | "comments">("body");
  const [expanded, setExpanded] = useState(false);
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  const [pendingAnchor, setPendingAnchor] = useState<{ id: string; nonce: number } | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const [wireframeOpen, setWireframeOpen] = useState(false);
  const [compareOn, setCompareOn] = useState(true);
  const [locatedId, setLocatedId] = useState<string | null>(null);
  const [written, setWritten] = useState<{ revision: number; content: string } | null>(null);
  const [statusOverride, setStatusOverride] = useState<InlineArtifactStatus | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualNotice, setManualNotice] = useState<string | null>(null);
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [revisionTarget, setRevisionTarget] = useState("");
  const [revisionInstruction, setRevisionInstruction] = useState("");
  const [revisionBusy, setRevisionBusy] = useState(false);
  const [revisionDraft, setRevisionDraft] = useState<ArtifactRevisionDraft | null>(null);
  const [revisionError, setRevisionError] = useState<string | null>(null);
  const [revisionErrorKind, setRevisionErrorKind] = useState<
    "validation" | "unavailable" | "error" | "conflict" | null
  >(null);
  const [lastAttempt, setLastAttempt] = useState<{ target: string; instruction: string } | null>(
    null,
  );
  const [applyingRevision, setApplyingRevision] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [diffVersion, setDiffVersion] = useState<number | null>(null);
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);
  const [actionToast, setActionToast] = useState<{
    tone: "success" | "error";
    message: string;
    next?: string;
    onNext?: () => void;
  } | null>(null);
  const updateDoc = useUpdateDoc();

  const docId = ref.docId ?? "";
  const hasDoc = Boolean(docId);
  const detail = useQuery({
    ...docDetailOptions(wsId, docId),
    enabled: Boolean(wsId && hasDoc),
  });
  const commentsQuery = useQuery({
    ...docCommentsOptions(wsId, docId),
    enabled: Boolean(wsId && hasDoc),
  });
  const versionsQuery = useQuery({
    ...docVersionsOptions(wsId, docId),
    enabled: Boolean(wsId && hasDoc && ledgerOpen),
  });
  const detailData = detail.data as { content?: string; revision?: number } | undefined;
  const serverRevision =
    typeof detailData?.revision === "number" ? detailData.revision : (ref.revision ?? 0);
  const currentRevision =
    written && written.revision > serverRevision ? written.revision : serverRevision;
  const previousNumber = currentRevision > 1 ? currentRevision - 1 : 0;
  const defaultCompareEnabled =
    activeTab === "diff" && compareOn && diffVersion === null && previousNumber > 0 && hasDoc;
  const versionCompareEnabled =
    activeTab === "diff" && compareOn && diffVersion !== null && hasDoc;
  const baseVersionNumber =
    diffVersion === null ? previousNumber || 1 : diffVersion > 1 ? diffVersion - 1 : 1;
  const baseVersionQuery = useQuery({
    ...docVersionOptions(wsId, docId, baseVersionNumber),
    enabled: Boolean(wsId && hasDoc && (defaultCompareEnabled || versionCompareEnabled)),
  });
  const targetVersionQuery = useQuery({
    ...docVersionOptions(
      wsId,
      docId,
      diffVersion !== null && diffVersion > 1 ? diffVersion : 0,
    ),
    enabled: Boolean(
      wsId &&
        hasDoc &&
        versionCompareEnabled &&
        diffVersion !== null &&
        diffVersion > 1 &&
        diffVersion < currentRevision,
    ),
  });
  const baseVersionData = baseVersionQuery.data as { content?: string } | null | undefined;
  const baseVersionContent =
    typeof baseVersionData?.content === "string" ? baseVersionData.content : null;
  const targetVersionData = targetVersionQuery.data as { content?: string } | null | undefined;
  const targetVersionContent =
    typeof targetVersionData?.content === "string" ? targetVersionData.content : null;

  const content = useMemo(() => {
    if (ref.kind === "knowledge") return ref.entry ? composeKnowledgeFullText(ref.entry) : "";
    if (written && written.revision >= serverRevision) return written.content;
    return detailData?.content ?? "";
  }, [ref.kind, ref.entry, written, serverRevision, detailData?.content]);
  const normalizedHighlight = highlightId?.trim().toLowerCase() ?? "";
  const highlightMatches = (value: string | null | undefined): boolean =>
    Boolean(normalizedHighlight) && Boolean(value) && value!.toLowerCase().includes(normalizedHighlight);

  useEffect(() => {
    if (!normalizedHighlight) return;
    setActiveTab("body");
    setExpanded(true);
    if (ref.kind === "ued") setWireframeOpen(true);
  }, [normalizedHighlight, ref.kind]);
  const view = useMemo(() => buildInlineDocumentView(ref.kind, content), [ref.kind, content]);
  const sections = useMemo(() => buildArtifactReadingSections(content), [content]);
  const showToc = shouldShowArtifactToc(sections);
  const sectionByLine = useMemo(
    () => new Map(sections.map((section) => [section.lineIndex, section])),
    [sections],
  );
  const activeSectionIndex = Math.max(
    0,
    sections.findIndex((section) => section.id === activeSectionId),
  );
  const activeSection = sections[activeSectionIndex] ?? null;
  const readingProgress = artifactReadingProgress(activeSectionIndex, sections.length);

  useEffect(() => {
    if (sections.length === 0) {
      if (activeSectionId !== null) setActiveSectionId(null);
      return;
    }
    if (!activeSectionId || !sections.some((section) => section.id === activeSectionId)) {
      setActiveSectionId(sections[0]!.id);
    }
  }, [sections, activeSectionId]);

  useEffect(() => {
    if (!pendingAnchor || !expanded) return;
    const root = articleRef.current;
    if (!root) return;
    const target = root.querySelector(
      `[data-artifact-section-anchor="${pendingAnchor.id}"]`,
    ) as HTMLElement | null;
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "start" });
    }
    setPendingAnchor(null);
  }, [pendingAnchor, expanded, content]);

  useEffect(() => {
    if (!showToc || !expanded) return;
    const root = articleRef.current;
    if (!root) return;
    const scrollParent = root.closest("[data-main-scroll]");
    const fulltext = root.querySelector("[data-artifact-fulltext]") as HTMLElement | null;
    const onScroll = () => {
      const anchors: { sectionId: string; node: HTMLElement }[] = [];
      for (const section of sections) {
        const node = root.querySelector(
          `[data-artifact-section-anchor="${section.id}"]`,
        ) as HTMLElement | null;
        if (node) anchors.push({ sectionId: section.id, node });
      }
      if (anchors.length === 0) return;
      let measured = false;
      let currentId = anchors[0]!.sectionId;
      for (const anchor of anchors) {
        const rect = anchor.node.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0 && rect.top === 0) continue;
        measured = true;
        const container = fulltext && fulltext.contains(anchor.node) ? fulltext : scrollParent;
        const containerTop = container ? container.getBoundingClientRect().top : 0;
        if (rect.top <= containerTop + 72) currentId = anchor.sectionId;
        else break;
      }
      if (measured) setActiveSectionId(currentId);
    };
    const eventTarget: EventTarget = scrollParent ?? window;
    eventTarget.addEventListener("scroll", onScroll, { passive: true });
    fulltext?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      eventTarget.removeEventListener("scroll", onScroll);
      fulltext?.removeEventListener("scroll", onScroll);
    };
  }, [sections, showToc, expanded]);

  const jumpToSection = (sectionId: string) => {
    setActiveTab("body");
    setActiveSectionId(sectionId);
    if (!expanded) setExpanded(true);
    setPendingAnchor((current) => ({ id: sectionId, nonce: (current?.nonce ?? 0) + 1 }));
  };
  const sources = useMemo(
    () => buildInlineSources({ ref, catalog, content }),
    [ref, catalog, content],
  );
  const diff = useMemo(() => {
    if (diffVersion !== null) {
      if (diffVersion === 1) return null;
      const right = diffVersion === currentRevision ? content : targetVersionContent;
      if (baseVersionContent === null || right === null) return null;
      return buildInlineDiff(baseVersionContent, right);
    }
    return baseVersionContent === null ? null : buildInlineDiff(baseVersionContent, content);
  }, [diffVersion, currentRevision, content, baseVersionContent, targetVersionContent]);

  const approvedGates = gate?.approvedGates ?? [];
  const status = statusOverride ?? deriveArtifactStatus(ref, approvedGates);
  const versionText =
    ref.kind === "knowledge"
      ? ref.entry?.status || "—"
      : currentRevision > 0
        ? `v${currentRevision}`
        : ref.versionNote || "—";
  const relatedText = ref.relatedRequirements.join("、");
  const relatedTitle =
    relatedText && requirements.length > 0
      ? ref.relatedRequirements
          .map((id) => {
            const row = requirements.find((candidate) => candidate.id === id);
            return row ? `${id} ${row.title}` : id;
          })
          .join("、")
      : relatedText;
  const sourceSummary = inlineSourceSummary(ref, sources);
  const located: InlineSourceRef | null =
    locatedId === null ? null : (sources.find((source) => source.id === locatedId) ?? null);

  const mappedGate = gateForArtifactKind(ref.kind);
  const comments = commentsQuery.data ?? [];
  const signOffState: SignOffState | null = mappedGate
    ? deriveSignOffState({
        gateId: mappedGate,
        gateStatus: gate?.status ?? "loading",
        approvedGates,
        nextGate: gate?.nextGate ?? null,
        busy: gate?.busyGate === mappedGate,
      })
    : null;

  const openVersionDiff = (version: number) => {
    setDiffVersion(version);
    setCompareOn(true);
    setActiveTab("diff");
    setLedgerOpen(false);
  };

  const restoreVersionTo = async (version: number) => {
    if (!hasDoc || restoringVersion !== null) return;
    setRestoringVersion(version);
    setRestoreError(null);
    setRestoreNotice(null);
    try {
      const updated = (await updateDoc.mutateAsync({
        id: docId,
        baseRevision: currentRevision,
        action: "restore",
        actionRef: version,
        message: `留痕修订：恢复为 v${version}`,
      })) as { revision?: unknown; content?: unknown } | undefined;
      const restoredRevision =
        typeof updated?.revision === "number" ? updated.revision : null;
      const restoredContent =
        typeof updated?.content === "string" && updated.content.trim() ? updated.content : null;
      if (restoredContent && restoredRevision !== null) {
        setWritten({ revision: restoredRevision, content: restoredContent });
      }
      setRestoreNotice(DOCS_COPY.inlineArtifact.ledgerRestoreDone(restoredRevision, version));
      setStatusOverride(null);
      setDiffVersion(null);
      await Promise.all([
        detail.refetch(),
        ledgerOpen ? versionsQuery.refetch() : Promise.resolve(),
      ]);
      onRefreshCatalog?.();
      onChanged?.();
    } catch (error) {
      if (errorStatus(error) === 409) {
        setRestoreError(DOCS_COPY.inlineArtifact.ledgerRestoreConflict);
        await detail.refetch();
      } else {
        setRestoreError(DOCS_COPY.inlineArtifact.ledgerRestoreFailed(errorText(error)));
      }
    } finally {
      setRestoringVersion(null);
    }
  };

  const runRevision = async (attempt: { target: string; instruction: string }) => {
    if (!projectId || !hasDoc || revisionBusy) return;
    const request = buildArtifactRevisionRequest({
      kindLabel: ref.kindLabel,
      title: ref.title,
      content,
      instruction: attempt.instruction,
      target: attempt.target,
    });
    if (!request.ok) {
      setRevisionDraft(null);
      setRevisionError(request.error);
      setRevisionErrorKind("validation");
      return;
    }
    setRevisionBusy(true);
    setRevisionError(null);
    setRevisionErrorKind(null);
    setApplyError(null);
    setRevisionDraft(null);
    try {
      const reply = await askWorkshopAssistant({ projectId, message: request.message });
      if (!reply.available) {
        setRevisionError(DOCS_COPY.inlineArtifact.revisionUnavailable(reply.reason));
        setRevisionErrorKind("unavailable");
        return;
      }
      const built = buildArtifactRevisionDraft({
        ref,
        catalog,
        content,
        baseRevision: currentRevision,
        target: attempt.target,
        instruction: attempt.instruction,
        revised: reply.reply,
        citations: reply.citations ?? [],
      });
      if (!built.ok) {
        setRevisionError(DOCS_COPY.inlineArtifact.revisionFailed(built.error));
        setRevisionErrorKind("error");
        setActionToast({
          tone: "error",
          message: `${DOCS_COPY.guidance.toast.failed}：${built.error}`,
          next: DOCS_COPY.guidance.toast.retry,
          onNext: () => void runRevision(attempt),
        });
        return;
      }
      setRevisionDraft(built.draft);
      setActionToast({ tone: "success", message: DOCS_COPY.guidance.toast.revised });
    } catch (error) {
      setRevisionError(DOCS_COPY.inlineArtifact.revisionFailed(errorText(error)));
      setRevisionErrorKind("error");
      setActionToast({
        tone: "error",
        message: `${DOCS_COPY.guidance.toast.failed}：${errorText(error)}`,
        next: DOCS_COPY.guidance.toast.retry,
        onNext: () => void runRevision(attempt),
      });
    } finally {
      setRevisionBusy(false);
    }
  };

  const submitRevision = () => {
    const attempt = { target: revisionTarget, instruction: revisionInstruction };
    if (!attempt.instruction.trim()) {
      setRevisionDraft(null);
      setRevisionError(DOCS_COPY.inlineArtifact.revisionErrorEmpty);
      setRevisionErrorKind("validation");
      return;
    }
    setLastAttempt(attempt);
    void runRevision(attempt);
  };

  const retryRevision = () => {
    if (!lastAttempt || revisionBusy) return;
    void runRevision(lastAttempt);
  };

  const confirmRevision = async () => {
    if (!revisionDraft || !hasDoc || applyingRevision) return;
    setApplyingRevision(true);
    setApplyError(null);
    try {
      const updated = (await updateDoc.mutateAsync({
        id: docId,
        baseRevision: revisionDraft.baseRevision,
        content: revisionDraft.content,
        message: `AI 修订：${revisionDraft.whatChanged}`,
      })) as { revision?: unknown; content?: unknown } | undefined;
      const updatedRevision =
        typeof updated?.revision === "number" ? updated.revision : revisionDraft.nextRevision;
      const updatedContent =
        typeof updated?.content === "string" && updated.content.trim()
          ? updated.content
          : revisionDraft.content;
      setWritten({ revision: updatedRevision, content: updatedContent });
      setStatusOverride("待确认");
      setRevisionDraft(null);
      setRevisionError(null);
      setRevisionErrorKind(null);
      setLastAttempt(null);
      setRevisionOpen(false);
      setRevisionInstruction("");
      setRevisionTarget("");
      setManualNotice(DOCS_COPY.inlineArtifact.revisionSaved(updatedRevision));
      setActionToast({
        tone: "success",
        message: DOCS_COPY.guidance.toast.revised,
        next: DOCS_COPY.guidance.toast.next,
        onNext: () => {
          setActionToast(null);
          onFocusReview?.(ref);
        },
      });
      await Promise.all([detail.refetch(), ledgerOpen ? versionsQuery.refetch() : Promise.resolve()]);
      onRefreshCatalog?.();
      onChanged?.();
    } catch (error) {
      if (errorStatus(error) === 409) {
        setRevisionDraft(null);
        setRevisionError(DOCS_COPY.inlineArtifact.revisionConflict);
        setRevisionErrorKind("conflict");
        await detail.refetch();
      } else {
        setApplyError(DOCS_COPY.inlineArtifact.revisionApplyFailed(errorText(error)));
      }
      setActionToast({
        tone: "error",
        message: `${DOCS_COPY.guidance.toast.failed}：${errorText(error)}`,
        next: DOCS_COPY.guidance.toast.retry,
        onNext: () => void confirmRevision(),
      });
    } finally {
      setApplyingRevision(false);
    }
  };

  const renderDetailError = () => {
    const forbidden = errorStatus(detail.error) === 403 || errorStatus(detail.error) === 401;
    return (
      <div
        role="alert"
        data-artifact-state={forbidden ? "forbidden" : "error"}
        className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive"
      >
        <p className="flex min-w-0 flex-1 items-start gap-1.5">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">
            {forbidden
              ? DOCS_COPY.inlineArtifact.contentForbidden
              : `${DOCS_COPY.inlineArtifact.contentFailed}${errorText(detail.error)}`}
          </span>
        </p>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-artifact-retry
          onClick={() => void detail.refetch()}
        >
          {DOCS_COPY.inlineArtifact.retry}
        </Button>
      </div>
    );
  };

  const renderBody = () => {
    if (hasDoc && detail.isLoading) {
      return (
        <p
          role="status"
          data-artifact-state="loading"
          className="flex items-center gap-1.5 text-caption text-muted-foreground"
        >
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {DOCS_COPY.inlineArtifact.loadingContent}
        </p>
      );
    }
    if (hasDoc && detail.isError) return renderDetailError();
    return (
      <div data-artifact-body className="grid gap-2">
        {ref.kind === "prd" && view.rules.length > 0 ? (
          <div data-prd-rules className="grid gap-1.5">
            {view.rules.map((rule) => {
              const ruleMatch = highlightMatches(rule.id) || highlightMatches(rule.title);
              return (
                <div
                  key={rule.id}
                  {...(ruleMatch ? { "data-artifact-locate-match": highlightId ?? undefined } : {})}
                  className={cn(
                    "grid gap-0.5 rounded-lg border bg-background p-2 text-caption",
                    ruleMatch && "border-primary bg-primary/5",
                  )}
                >
                  <p className="font-medium text-foreground">
                    <span className="mr-1 font-mono text-muted-foreground">
                      {humanizeRuleLabel(`规则 ${rule.id}`)}
                    </span>
                    {rule.title}
                  </p>
                  {rule.rules.length > 0 ? (
                    <ul className="list-disc pl-4 text-muted-foreground">
                      {rule.rules.map((item) => (
                        <li key={item} className="break-words">
                          {humanizeRuleLabel(item)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {rule.acceptance.length > 0 ? (
                    <ul className="list-disc pl-4 text-muted-foreground">
                      {rule.acceptance.map((item) => (
                        <li key={item} className="break-words">
                          {DOCS_COPY.inlineArtifact.acceptanceLine(item)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {ref.kind === "prd" && view.gwt.length > 0 ? (
          <ul data-prd-gwt className="grid gap-1 text-caption">
            {view.gwt.map((entry) => {
              const gwtMatch =
                highlightMatches(entry.id) || highlightMatches(DOCS_COPY.inlineArtifact.gwtLine(entry));
              return (
                <li
                  key={entry.id}
                  {...(gwtMatch ? { "data-artifact-locate-match": highlightId ?? undefined } : {})}
                  className={cn("rounded-lg border bg-background p-2", gwtMatch && "border-primary bg-primary/5")}
                >
                  <span className="mr-1 font-mono text-muted-foreground">{entry.id}</span>
                  <span className="break-words">
                    {DOCS_COPY.inlineArtifact.gwtLine(entry)}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}

        {ref.kind === "ued" ? (
          <div className="grid gap-1.5">
            <div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-wireframe-toggle
                aria-expanded={wireframeOpen}
                onClick={() => setWireframeOpen((value) => !value)}
              >
                {wireframeOpen
                  ? DOCS_COPY.inlineArtifact.collapseWireframe
                  : DOCS_COPY.inlineArtifact.expandWireframe}
              </Button>
            </div>
            {wireframeOpen ? (
              <section
                aria-label={DOCS_COPY.inlineArtifact.wireframeTitle}
                data-artifact-wireframe
                className="grid gap-2 rounded-lg border border-dashed bg-background p-2"
              >
                {view.wireframe.length === 0 ? (
                  <p className="text-caption text-muted-foreground">{DOCS_COPY.inlineArtifact.empty}</p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {view.wireframe.map((slot) => {
                      const slotMatch = highlightMatches(slot.heading);
                      return (
                        <div
                          key={slot.heading}
                          data-wireframe-slot={slot.heading}
                          {...(slotMatch ? { "data-artifact-locate-match": highlightId ?? undefined } : {})}
                          className={cn(
                            "grid gap-1 rounded-md border bg-muted/20 p-2",
                            slotMatch && "border-primary bg-primary/5",
                          )}
                        >
                          <p className="text-caption font-medium text-foreground">{slot.heading}</p>
                        {slot.items.length === 0 ? (
                          <p className="text-caption text-muted-foreground">
                            {DOCS_COPY.inlineArtifact.wireframePending}
                          </p>
                        ) : (
                          <ul className="list-disc pl-4 text-caption text-muted-foreground">
                            {slot.items.map((item) => (
                              <li key={item} className="break-words">
                                {item}
                              </li>
                            ))}
                          </ul>
                        )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            ) : null}
          </div>
        ) : null}

        {ref.kind === "contract" && view.contractSnippet.length > 0 ? (
          <pre
            data-contract-snippet
            {...(highlightMatches(view.contractSnippet.join("\n"))
              ? { "data-artifact-locate-match": highlightId ?? undefined }
              : {})}
            className={cn(
              "max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/20 p-2 font-mono text-caption text-foreground",
              highlightMatches(view.contractSnippet.join("\n")) && "border-primary bg-primary/5",
            )}
          >
            {view.contractSnippet.join("\n")}
          </pre>
        ) : null}

        {view.summary ? (
          <p data-artifact-summary className="break-words text-caption text-muted-foreground">
            {view.summary}
          </p>
        ) : null}

        <div
          role="group"
          aria-label={DOCS_COPY.inlineArtifact.readingModeLabel}
          data-artifact-reading-mode={expanded ? "full" : "summary"}
          className="flex min-w-0 flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            data-artifact-mode="summary"
            aria-pressed={!expanded}
            onClick={() => setExpanded(false)}
            className={tabButtonClass(!expanded)}
          >
            {DOCS_COPY.inlineArtifact.readingModeSummary}
          </button>
          <button
            type="button"
            data-artifact-mode="full"
            data-artifact-expand
            aria-pressed={expanded}
            aria-label={DOCS_COPY.inlineArtifact.readingModeFull}
            onClick={() => setExpanded((value) => !value)}
            className={tabButtonClass(expanded)}
          >
            {expanded
              ? DOCS_COPY.inlineArtifact.collapseFull
              : DOCS_COPY.inlineArtifact.expandFull}
          </button>
        </div>
        {expanded ? (
          <pre
            data-artifact-fulltext
            className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-background p-2 text-caption text-foreground"
          >
            {content.split("\n").map((line, index) => {
              const lineMatch = highlightMatches(line);
              const section = sectionByLine.get(index);
              return (
                <span
                  key={`${index}-${line}`}
                  {...(lineMatch ? { "data-artifact-locate-match": highlightId ?? undefined } : {})}
                  {...(section
                    ? {
                        "data-artifact-section-anchor": section.id,
                        "data-artifact-section-heading": "true",
                      }
                    : {})}
                  className={cn("block", section && "scroll-mt-28", lineMatch && "bg-primary/10")}
                >
                  {line}
                  {"\n"}
                </span>
              );
            })}
          </pre>
        ) : null}
      </div>
    );
  };

  const renderDiff = () => {
    if (hasDoc && detail.isLoading) {
      return (
        <p role="status" className="flex items-center gap-1.5 text-caption text-muted-foreground">
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {DOCS_COPY.inlineArtifact.loadingContent}
        </p>
      );
    }
    if (hasDoc && detail.isError) return renderDetailError();
    if (diffVersion === null && (!hasDoc || previousNumber === 0)) {
      return (
        <p data-diff-empty className="text-caption text-muted-foreground">
          {DOCS_COPY.inlineArtifact.diffEmpty(Math.max(0, currentRevision - 1))}
        </p>
      );
    }
    const needsTargetQuery = diffVersion !== null && diffVersion > 1 && diffVersion < currentRevision;
    const activeLoading =
      diffVersion === null
        ? baseVersionQuery.isLoading
        : diffVersion === 1
          ? baseVersionQuery.isLoading
          : baseVersionQuery.isLoading || (needsTargetQuery && targetVersionQuery.isLoading);
    const activeFailed =
      diffVersion === null
        ? baseVersionQuery.isError
        : diffVersion === 1
          ? baseVersionQuery.isError
          : baseVersionQuery.isError || (needsTargetQuery && targetVersionQuery.isError);
    const activeErrorText = baseVersionQuery.isError
      ? errorText(baseVersionQuery.error)
      : needsTargetQuery && targetVersionQuery.isError
        ? errorText(targetVersionQuery.error)
        : "";
    const retryActive = () => {
      void baseVersionQuery.refetch();
      if (needsTargetQuery) void targetVersionQuery.refetch();
    };
    const renderDiffState = () => {
      if (activeLoading) {
        return (
          <p role="status" className="flex items-center gap-1.5 text-caption text-muted-foreground">
            <LoaderCircle
              className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            {DOCS_COPY.inlineArtifact.diffLoading}
          </p>
        );
      }
      if (activeFailed) {
        return (
          <div
            role="alert"
            data-diff-state="error"
            className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive"
          >
            <p className="min-w-0 flex-1 break-words">
              {`${DOCS_COPY.inlineArtifact.diffFailed}${activeErrorText}`}
            </p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={retryActive}
            >
              {DOCS_COPY.inlineArtifact.retry}
            </Button>
          </div>
        );
      }
      if (diff) {
        return (
          <div
            data-diff-view
            className="max-h-72 overflow-auto rounded-lg border bg-background font-mono text-caption"
          >
            {diff.lines.map((line, index) => (
              <div
                key={`${line.type}-${index}-${line.text}`}
                data-diff-line={line.type}
                className={cn(
                  "whitespace-pre-wrap break-words px-2 py-0.5",
                  line.type === "added" && "bg-primary/10 text-foreground",
                  line.type === "removed" && "bg-destructive/10 text-destructive",
                  line.type === "same" && "text-muted-foreground",
                )}
              >
                {`${line.type === "added" ? "+ " : line.type === "removed" ? "- " : "  "}${line.text}`}
              </div>
            ))}
          </div>
        );
      }
      return (
        <p data-diff-empty className="text-caption text-muted-foreground">
          {DOCS_COPY.inlineArtifact.diffEmpty(previousNumber)}
        </p>
      );
    };
    if (diffVersion !== null) {
      return (
        <div
          data-artifact-diff
          data-diff-target-version={diffVersion}
          className="grid gap-2"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-diff-clear-version
                onClick={() => {
                  setDiffVersion(null);
                  setCompareOn(true);
                }}
              >
                {DOCS_COPY.inlineArtifact.diffBackCurrent}
              </Button>
              <span data-diff-target-label className="text-caption text-muted-foreground">
                {diffVersion === 1
                  ? DOCS_COPY.inlineArtifact.diffInitialVersion
                  : DOCS_COPY.inlineArtifact.diffVersionTarget(
                      `v${diffVersion - 1}`,
                      `v${diffVersion}`,
                    )}
              </span>
            </div>
            {diff ? (
              <span data-diff-summary className="text-caption text-muted-foreground">
                {diff.summary}
              </span>
            ) : null}
          </div>
          {diffVersion === 1 && !activeLoading && !activeFailed && baseVersionContent !== null ? (
            <pre
              data-diff-initial-version
              className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-background p-2 font-mono text-caption text-foreground"
            >
              {baseVersionContent}
            </pre>
          ) : (
            renderDiffState()
          )}
        </div>
      );
    }
    return (
      <div data-artifact-diff className="grid gap-2">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-compare-toggle
            aria-pressed={compareOn}
            onClick={() => setCompareOn((value) => !value)}
          >
            {DOCS_COPY.inlineArtifact.compareToggle(previousNumber)}
          </Button>
          {diff && compareOn ? (
            <span data-diff-summary className="text-caption text-muted-foreground">
              {diff.summary}
            </span>
          ) : null}
        </div>
        {!compareOn ? (
          <p data-diff-off className="text-caption text-muted-foreground">
            {DOCS_COPY.inlineArtifact.diffOff(currentRevision)}
          </p>
        ) : (
          renderDiffState()
        )}
      </div>
    );
  };

  const renderSources = () => (
    <div data-artifact-sources className="grid gap-2">
      {sources.length === 0 ? (
        <p data-sources-empty className="text-caption text-muted-foreground">
          {DOCS_COPY.inlineArtifact.sourcesEmpty}
        </p>
      ) : (
        <ul className="flex min-w-0 flex-wrap gap-1.5">
          {sources.map((source) => (
            <li key={source.id} className="min-w-0">
              <button
                type="button"
                data-source-locate={source.id}
                aria-pressed={located?.id === source.id}
                onClick={() => setLocatedId(source.id)}
                className={cn(tabButtonClass(located?.id === source.id))}
              >
                {DOCS_COPY.inlineArtifact.locateAction(source.id)}
              </button>
            </li>
          ))}
        </ul>
      )}
      {located ? (
        <section
          aria-label={DOCS_COPY.inlineArtifact.locateAction(located.id)}
          data-source-located={located.id}
          className="grid gap-1 rounded-lg border bg-background p-2 text-caption"
        >
          <p className="font-medium text-foreground">
            {DOCS_COPY.inlineArtifact.locateAction(located.id)} · {located.title}
          </p>
          {located.detail ? (
            <p className="break-words text-muted-foreground">{located.detail}</p>
          ) : null}
          {located.status ? (
            <p className="text-muted-foreground">
              {DOCS_COPY.inlineArtifact.locateStatus(located.status)}
            </p>
          ) : null}
          {located.source ? (
            <p className="text-muted-foreground">
              {DOCS_COPY.inlineArtifact.locateSource(located.source)}
            </p>
          ) : null}
          {!located.resolvable ? (
            <p className="text-muted-foreground">{DOCS_COPY.inlineArtifact.locateMissing}</p>
          ) : null}
        </section>
      ) : null}
    </div>
  );

  const renderComments = () => {
    if (!hasDoc) {
      return (
        <p data-artifact-comments data-comments-state="empty" className="text-caption text-muted-foreground">
          {DOCS_COPY.inlineArtifact.commentsEmpty}
        </p>
      );
    }
    if (commentsQuery.isLoading) {
      return (
        <p role="status" className="flex items-center gap-1.5 text-caption text-muted-foreground">
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {DOCS_COPY.inlineArtifact.commentsLoading}
        </p>
      );
    }
    if (commentsQuery.isError) {
      return (
        <div
          role="alert"
          className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive"
        >
          <p className="min-w-0 flex-1 break-words">
            {`${DOCS_COPY.inlineArtifact.commentsFailed}${errorText(commentsQuery.error)}`}
          </p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void commentsQuery.refetch()}
          >
            {DOCS_COPY.inlineArtifact.retry}
          </Button>
        </div>
      );
    }
    if (comments.length === 0) {
      return (
        <p data-artifact-comments data-comments-state="empty" className="text-caption text-muted-foreground">
          {DOCS_COPY.inlineArtifact.commentsEmpty}
        </p>
      );
    }
    return (
      <ul data-artifact-comments className="grid gap-1.5">
        {comments.map((comment) => (
          <li
            key={comment.id}
            data-artifact-comment={comment.id}
            className="grid gap-0.5 rounded-lg border bg-background p-2 text-caption"
          >
            <p className="break-words text-foreground">{comment.content}</p>
            <p className="text-muted-foreground">
              {comment.authorId} · {gateTimeLabel(comment.createdAt)}
            </p>
          </li>
        ))}
      </ul>
    );
  };

  const gateBarState = mappedGate && gate ? gateStateFor(mappedGate, gate) : null;
  const gateRisks =
    mappedGate === "gate_3"
      ? (gate?.records.gate_3?.risks ?? gate?.g3Risks ?? [])
      : [];

  return (
    <article
      ref={articleRef}
      aria-label={`${ref.kindLabel} ${ref.title}`}
      data-inline-artifact={ref.key}
      data-artifact-kind={ref.kind}
      data-artifact-status={status}
      data-artifact-reading-mode={expanded ? "full" : "summary"}
      data-artifact-highlight={highlightId ?? undefined}
      className="grid gap-2 rounded-xl border bg-card p-3"
    >
      {actionToast ? (
        <ActionToast
          tone={actionToast.tone}
          message={actionToast.message}
          next={actionToast.next}
          onNext={actionToast.onNext}
        />
      ) : null}
      {showToc && activeSection ? (
        <nav
          aria-label={DOCS_COPY.inlineArtifact.tocLabel}
          data-artifact-toc
          className="sticky top-0 z-20 -mx-3 -mt-3 mb-1 grid min-w-0 gap-1.5 rounded-t-xl border-b bg-card/95 px-3 py-2 backdrop-blur"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-caption text-muted-foreground">
            <span data-artifact-progress-label>
              {DOCS_COPY.inlineArtifact.tocProgress(activeSectionIndex + 1, sections.length)}
            </span>
          </div>
          <div
            role="progressbar"
            aria-label={DOCS_COPY.inlineArtifact.tocProgressLabel}
            aria-valuemin={1}
            aria-valuemax={sections.length}
            aria-valuenow={activeSectionIndex + 1}
            data-artifact-progress
            className="h-1 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${readingProgress}%` }}
            />
          </div>
          <div className="flex min-w-0 flex-wrap gap-1">
            {sections.map((section) => {
              const active = section.id === activeSection.id;
              return (
                <button
                  key={section.id}
                  type="button"
                  data-artifact-toc-item={section.id}
                  aria-current={active ? "true" : undefined}
                  title={DOCS_COPY.inlineArtifact.tocJump(section.title)}
                  onClick={() => jumpToSection(section.id)}
                  className={cn(
                    "min-w-0 max-w-full break-words rounded-md border px-2 py-0.5 text-left text-caption",
                    active
                      ? "border-primary bg-primary/5 text-foreground"
                      : "border-transparent bg-muted/30 text-muted-foreground hover:bg-muted/50",
                    focusRing(),
                  )}
                >
                  {section.title}
                </button>
              );
            })}
          </div>
        </nav>
      ) : null}
      <header className="flex min-w-0 items-start gap-2">
        <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
          <FileText className="size-3.5" aria-hidden="true" />
        </span>
        <div className="grid min-w-0 flex-1 gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="shrink-0">
              {ref.kindLabel}
            </Badge>
            <h4 data-artifact-title className="min-w-0 break-words text-label font-semibold">
              {ref.title}
            </h4>
          </div>
          <p className="flex min-w-0 flex-wrap gap-x-2 gap-y-0.5 text-caption text-muted-foreground">
            <span data-artifact-status-label>
              {DOCS_COPY.inlineArtifact.statusLine(status)}
            </span>
            <span data-artifact-version>
              {DOCS_COPY.inlineArtifact.versionLine(versionText)}
            </span>
            {signOffState && signOffState.kind !== "no-gate" ? (
              <span data-artifact-signoff={signOffState.kind} className="text-muted-foreground">
                {DOCS_COPY.inlineArtifact.signOffStates[signOffState.kind]}
              </span>
            ) : null}
            {relatedTitle ? (
              <span data-artifact-related>
                {DOCS_COPY.inlineArtifact.relatedLine(relatedTitle)}
              </span>
            ) : null}
          </p>
          <p
            data-artifact-source-summary
            className="break-words text-caption text-muted-foreground"
          >
            {DOCS_COPY.inlineArtifact.sourceLine(sourceSummary)}
          </p>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {onFocusReview ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-artifact-focus-review
                aria-label={DOCS_COPY.inlineArtifact.focusReviewAria(ref.title)}
                onClick={() => onFocusReview(ref)}
              >
                {DOCS_COPY.inlineArtifact.focusReview}
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-artifact-ledger-toggle
              aria-expanded={ledgerOpen}
              onClick={() => setLedgerOpen((value) => !value)}
            >
              {ledgerOpen
                ? DOCS_COPY.inlineArtifact.ledgerClose
                : DOCS_COPY.inlineArtifact.ledgerToggle}
            </Button>
          </div>
        </div>
      </header>

      {ledgerOpen ? (
        <ArtifactLedger
          wsId={wsId}
          artifactRef={ref}
          currentRevision={currentRevision}
          hasDoc={hasDoc}
          versions={(versionsQuery.data ?? []) as DocVersion[]}
          versionsState={
            !hasDoc
              ? "no-doc"
              : versionsQuery.isLoading
                ? "loading"
                : versionsQuery.isError
                  ? "error"
                  : "ready"
          }
          versionsErrorText={versionsQuery.isError ? errorText(versionsQuery.error) : ""}
          onRetryVersions={() => void versionsQuery.refetch()}
          gateAvailable={Boolean(gate)}
          gateStatus={gate?.status ?? "loading"}
          gateErrorText={gate?.timelineErrorText ?? ""}
          onRetryGate={() => gate?.onRetryTimeline()}
          approvedGates={approvedGates}
          nextGate={gate?.nextGate ?? null}
          records={gate?.records ?? {}}
          onJumpToVersion={openVersionDiff}
          onRestoreVersion={(version) => void restoreVersionTo(version)}
          restoringVersion={restoringVersion}
          restoreError={restoreError}
          restoreNotice={restoreNotice}
        />
      ) : null}

      {hasDoc ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {projectId ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-artifact-ai-edit
              aria-expanded={revisionOpen}
              onClick={() => {
                setRevisionOpen((value) => !value);
                setRevisionError(null);
                setRevisionErrorKind(null);
                setApplyError(null);
              }}
            >
              {revisionOpen
                ? DOCS_COPY.inlineArtifact.aiEditClose
                : DOCS_COPY.inlineArtifact.aiEdit}
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-artifact-manual-edit
            aria-expanded={manualOpen}
            onClick={() => setManualOpen((value) => !value)}
          >
            {manualOpen
              ? DOCS_COPY.inlineArtifact.manualEditClose
              : DOCS_COPY.inlineArtifact.manualEdit}
          </Button>
        </div>
      ) : null}

      {manualNotice ? (
        <p role="status" data-artifact-write-notice className="text-caption text-muted-foreground">
          {manualNotice}
        </p>
      ) : null}

      {revisionOpen && hasDoc && projectId ? (
        <section
          aria-label={DOCS_COPY.inlineArtifact.revisionTitle}
          data-artifact-ai-revision
          className="grid gap-2 rounded-lg border bg-background p-2.5"
        >
          <p className="text-caption font-medium text-foreground">
            {DOCS_COPY.inlineArtifact.revisionTitle}
          </p>
          <label className="grid gap-1">
            <span className="text-caption text-muted-foreground">
              {DOCS_COPY.inlineArtifact.revisionTargetLabel}
            </span>
            <input
              type="text"
              data-revision-target
              value={revisionTarget}
              onChange={(event) => setRevisionTarget(event.target.value)}
              placeholder={DOCS_COPY.inlineArtifact.revisionTargetPlaceholder}
              className={inputClass}
            />
          </label>
          <label className="grid gap-1">
            <span className="text-caption text-muted-foreground">
              {DOCS_COPY.inlineArtifact.revisionInstructionLabel}
            </span>
            <Textarea
              data-revision-instruction
              aria-label={DOCS_COPY.inlineArtifact.revisionInstructionLabel}
              value={revisionInstruction}
              onChange={(event) => setRevisionInstruction(event.target.value)}
              placeholder={DOCS_COPY.inlineArtifact.revisionInstructionPlaceholder}
              rows={2}
              className="text-caption"
            />
          </label>
          <div>
            <Button
              type="button"
              size="xs"
              data-revision-submit
              disabled={revisionBusy}
              onClick={() => submitRevision()}
            >
              {revisionBusy ? (
                <LoaderCircle
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
              {revisionBusy
                ? DOCS_COPY.inlineArtifact.revisionSubmitting
                : DOCS_COPY.inlineArtifact.revisionSubmit}
            </Button>
          </div>

          {revisionError ? (
            <div
              role="alert"
              data-revision-error
              data-revision-error-kind={revisionErrorKind ?? "error"}
              className="grid gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive"
            >
              <p className="flex items-start gap-1.5">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{revisionError}</span>
              </p>
              {lastAttempt && revisionErrorKind !== "conflict" ? (
                <div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-revision-retry
                    disabled={revisionBusy}
                    onClick={() => retryRevision()}
                  >
                    {DOCS_COPY.inlineArtifact.revisionRetry}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {revisionDraft ? (
            <div
              data-revision-draft
              className="grid gap-2 rounded-lg border border-primary/30 bg-primary/5 p-2.5 text-caption"
            >
              <p className="font-medium text-foreground">
                {DOCS_COPY.inlineArtifact.revisionDraftTitle}
              </p>
              <section className="grid gap-0.5">
                <p className="font-medium text-foreground">
                  {DOCS_COPY.inlineArtifact.revisionWhatChanged}
                </p>
                <p data-revision-summary className="break-words text-muted-foreground">
                  {revisionDraft.changeSummary}
                </p>
                {revisionDraft.changeItems.length > 0 ? (
                  <ul className="list-disc pl-4 font-mono text-muted-foreground">
                    {revisionDraft.changeItems.map((item, index) => (
                      <li key={`${index}-${item}`} className="break-words">
                        {item}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
              <section className="grid gap-0.5">
                <p className="font-medium text-foreground">
                  {DOCS_COPY.inlineArtifact.revisionSources}
                </p>
                <p data-revision-sources className="break-words text-muted-foreground">
                  {revisionSourcesText(revisionDraft)}
                </p>
              </section>
              <section data-revision-risks className="grid gap-0.5">
                <p className="font-medium text-foreground">
                  {DOCS_COPY.inlineArtifact.revisionRisks}
                </p>
                {revisionDraft.risks.length === 0 ? (
                  <p className="text-muted-foreground">
                    {DOCS_COPY.inlineArtifact.revisionRisksEmpty}
                  </p>
                ) : (
                  <ul className="list-disc pl-4 text-muted-foreground">
                    {revisionDraft.risks.map((risk) => (
                      <li key={risk} className="break-words">
                        {risk}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section className="grid gap-1">
                <p className="font-medium text-foreground">
                  {DOCS_COPY.inlineArtifact.revisionDiffTitle}
                </p>
                <div
                  data-revision-diff
                  className="max-h-72 overflow-auto rounded-lg border bg-background font-mono text-caption"
                >
                  {revisionDraft.diff.lines.map((line, index) => (
                    <div
                      key={`${line.type}-${index}-${line.text}`}
                      data-revision-diff-line={line.type}
                      className={cn(
                        "whitespace-pre-wrap break-words px-2 py-0.5",
                        line.type === "added" && "bg-primary/10 text-foreground",
                        line.type === "removed" && "bg-destructive/10 text-destructive",
                        line.type === "same" && "text-muted-foreground",
                      )}
                    >
                      {`${line.type === "added" ? "+ " : line.type === "removed" ? "- " : "  "}${line.text}`}
                    </div>
                  ))}
                </div>
              </section>
              <p className="text-muted-foreground">
                {DOCS_COPY.inlineArtifact.revisionVersionNote(
                  revisionDraft.baseRevision,
                  revisionDraft.nextRevision,
                )}
              </p>
              {applyError ? (
                <p
                  role="alert"
                  data-revision-apply-error
                  className="flex items-start gap-1.5 text-destructive"
                >
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words">{applyError}</span>
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  data-revision-confirm
                  disabled={applyingRevision}
                  onClick={() => void confirmRevision()}
                >
                  {applyingRevision ? (
                    <LoaderCircle
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  ) : null}
                  {applyingRevision
                    ? DOCS_COPY.inlineArtifact.revisionConfirming
                    : DOCS_COPY.inlineArtifact.revisionConfirm}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-revision-cancel
                  disabled={applyingRevision}
                  onClick={() => {
                    setRevisionDraft(null);
                    setApplyError(null);
                  }}
                >
                  {DOCS_COPY.inlineArtifact.revisionCancel}
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {manualOpen && hasDoc ? (
        <section
          aria-label={DOCS_COPY.inlineArtifact.manualEdit}
          data-artifact-manual-editor
          className="grid gap-2 rounded-lg border bg-background p-2.5"
        >
          <p className="text-caption text-muted-foreground">
            {DOCS_COPY.inlineArtifact.manualEditHint}
          </p>
          <StageDocEditor
            wsId={wsId}
            docId={docId}
            transformContent={(draftContent, baseRevision) =>
              withPendingRevisionStatus(draftContent, baseRevision + 1)
            }
            onSaved={() => {
              setStatusOverride("待确认");
              setManualNotice(DOCS_COPY.inlineArtifact.manualSaved);
              void detail.refetch();
              if (ledgerOpen) void versionsQuery.refetch();
              onRefreshCatalog?.();
              onChanged?.();
            }}
          />
        </section>
      ) : null}

      <div role="group" aria-label="产物标签页" className="flex flex-wrap gap-1.5">
        {(
          [
            ["body", DOCS_COPY.inlineArtifact.bodyTab],
            ["diff", DOCS_COPY.inlineArtifact.diffTab],
            ["sources", DOCS_COPY.inlineArtifact.sourcesTab(sources.length)],
            ["comments", DOCS_COPY.inlineArtifact.commentsTab],
          ] as const
        ).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            data-artifact-tab={tab}
            aria-pressed={activeTab === tab}
            onClick={() => setActiveTab(tab)}
            className={tabButtonClass(activeTab === tab)}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === "body" ? renderBody() : null}
      {activeTab === "diff" ? renderDiff() : null}
      {activeTab === "sources" ? renderSources() : null}
      {activeTab === "comments" ? renderComments() : null}

      {mappedGate && gate && gateBarState ? (
        <InlineGateBar
          gateId={mappedGate}
          state={gateBarState}
          record={gate.records[mappedGate]}
          risks={gateRisks}
          nextGateTitle={
            gate.nextGate ? ANALYSIS_GATE_TITLES[gate.nextGate] : DOCS_COPY.inlineArtifact.allGatesPassed
          }
          busy={gate.busyGate === mappedGate}
          error={gate.errors[mappedGate]}
          signOff={signOffState ?? undefined}
          onSign={gate.onSign}
        />
      ) : null}
    </article>
  );
}

export interface InlineArtifactPreviewProps {
  wsId: string;
  projectId?: string;
  catalog: NonNullable<InlineArtifactStreamProps["catalog"]>;
  ref: InlineArtifactRef;
  requirements: readonly WorkbenchRequirement[];
  locateId?: string | null;
  onChanged?: () => void;
  onRefreshCatalog?: () => void;
  onFocusReview?: (ref: InlineArtifactRef) => void;
}

/** Standalone inline artifact card used by pending-card jump targets. */
export function InlineArtifactPreview({
  wsId,
  projectId,
  catalog,
  ref,
  requirements,
  locateId,
  onChanged,
  onRefreshCatalog,
  onFocusReview,
}: InlineArtifactPreviewProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = rootRef.current;
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "nearest" });
    }
  }, [ref.key, locateId]);
  return (
    <div
      ref={rootRef}
      data-inline-artifact-preview={ref.key}
      data-inline-artifact-locate={locateId ?? undefined}
      className="grid gap-1.5"
    >
      {locateId ? (
        <p className="text-caption text-muted-foreground">
          {DOCS_COPY.pending.locateTarget(locateId)}
        </p>
      ) : null}
      <InlineArtifactCard
        wsId={wsId}
        projectId={projectId}
        catalog={catalog}
        ref={ref}
        requirements={requirements}
        onChanged={onChanged}
        onRefreshCatalog={onRefreshCatalog}
        onFocusReview={onFocusReview}
        highlightId={locateId}
      />
    </div>
  );
}

export interface InlineArtifactStreamProps {
  wsId: string;
  projectId: string;
  catalog: import("./model").DocsCatalog | null;
  catalogLoading: boolean;
  catalogError: boolean;
  catalogErrorText: string;
  onRetryCatalog: () => void;
  requirements: readonly WorkbenchRequirement[];
  requirementId: string | null;
  intent: DocsIntent;
  message: string;
  onChanged: () => void;
  onGateApproved?: (gateId: AnalysisGateId) => void;
  onFocusReview?: (ref: InlineArtifactRef) => void;
  /** Opens focus review for the requirement shown in the inline requirement gate card. */
  onEnterFocusReview?: (requirementId: string) => void;
}

export function InlineArtifactStream({
  wsId,
  projectId,
  catalog,
  catalogLoading,
  catalogError,
  catalogErrorText,
  onRetryCatalog,
  requirements,
  requirementId,
  intent,
  message,
  onChanged,
  onGateApproved,
  onFocusReview,
  onEnterFocusReview,
}: InlineArtifactStreamProps) {
  const updateIssue = useUpdateIssue();
  const [localApprovals, setLocalApprovals] = useState<{
    approvedGates: AnalysisGateId[];
    records: Partial<Record<AnalysisGateId, InlineGateRecord>>;
  }>({ approvedGates: [], records: {} });
  const [busyGate, setBusyGate] = useState<AnalysisGateId | null>(null);
  const [gateErrors, setGateErrors] = useState<Record<string, GateSignError>>({});
  const [handledPendingKeys, setHandledPendingKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [streamToast, setStreamToast] = useState<{
    tone: "success" | "error";
    message: string;
    next?: string;
    onNext?: () => void;
  } | null>(null);

  const requirement =
    requirementId === null
      ? null
      : (requirements.find(
          (row) => row.id.toUpperCase() === requirementId.toUpperCase(),
        ) ?? null);
  const effectiveRequirement = requirement ?? null;
  const issueId = effectiveRequirement?.issueId ?? null;
  const timeline = useQuery({
    ...issueTimelineOptions(issueId ?? ""),
    enabled: Boolean(issueId),
  });

  const timelineComments = useMemo(
    () => (timeline.data ?? []).filter((entry) => entry.type === "comment"),
    [timeline.data],
  );

  const parsedGates = useMemo(
    () => parseGateComments(timelineComments),
    [timelineComments],
  );
  const g3CatalogRisks = useMemo(
    () =>
      buildG3SoftRisks({
        catalog,
        requirementId: effectiveRequirement?.id ?? null,
      }),
    [catalog, effectiveRequirement?.id],
  );

  const approvedGates = useMemo(() => {
    const merged = new Set<string>([...parsedGates.approvedGates, ...localApprovals.approvedGates]);
    return ANALYSIS_GATE_SEQUENCE.filter((gate) => merged.has(gate));
  }, [parsedGates.approvedGates, localApprovals.approvedGates]);
  const nextGate = useMemo(() => nextAnalysisGate(approvedGates), [approvedGates]);
  const records = useMemo(() => {
    const merged: Partial<Record<AnalysisGateId, InlineGateRecord>> = {
      ...localApprovals.records,
    };
    for (const gateId of ANALYSIS_GATE_SEQUENCE) {
      const parsed = parsedGates.records[gateId];
      if (!parsed) continue;
      const local = merged[gateId];
      merged[gateId] = {
        ...local,
        ...parsed,
        ...(parsed.documents && parsed.documents.length > 0
          ? { documents: parsed.documents }
          : local?.documents && local.documents.length > 0
            ? { documents: local.documents }
            : {}),
      };
    }
    return merged;
  }, [localApprovals.records, parsedGates.records]);
  const g3Risks = parsedGates.g3Risks ?? g3CatalogRisks;

  const timelineStatus: InlineGateContext["status"] = !issueId
    ? "ready"
    : timeline.isLoading && !timeline.data
      ? "loading"
      : timeline.isError
        ? errorStatus(timeline.error) === 403 || errorStatus(timeline.error) === 401
          ? "forbidden"
          : "error"
        : "ready";
  const timelineErrorText = timeline.isError ? errorText(timeline.error) : "";

  const gateContext: InlineGateContext | undefined = effectiveRequirement
    ? {
        approvedGates,
        nextGate,
        records,
        g3Risks,
        status: timelineStatus,
        timelineErrorText,
        busyGate,
        errors: gateErrors,
        onSign: (gateId) => {
          void signGate(gateId);
        },
        onRetryTimeline: () => {
          void timeline.refetch();
        },
      }
    : undefined;

  const signGate = async (gateId: AnalysisGateId) => {
    if (!issueId || busyGate) return;
    if (nextAnalysisGate(approvedGates) !== gateId) return;
    setBusyGate(gateId);
    setGateErrors((current) => {
      if (!(gateId in current)) return current;
      const next = { ...current };
      delete next[gateId];
      return next;
    });
    try {
      const risks =
        gateId === "gate_3"
          ? buildG3SoftRisks({
              catalog,
              requirementId: effectiveRequirement?.id ?? null,
            })
          : [];
      const note = gateId === "gate_3" && risks.length > 0 ? formatG3RiskNote(risks) : undefined;
      const result = await submitRequirementGate({
        issueId,
        gateId,
        ...(note ? { note } : {}),
      });
      const boundDocuments: GateBoundDocument[] =
        result.recordedDocuments.length > 0
          ? result.recordedDocuments.map((doc) => ({
              kind: doc.kind,
              docId: doc.docId,
              title: doc.title,
              revision: doc.revision,
            }))
          : parseGateDocuments(result.comment);
      const record: InlineGateRecord = {
        gateId,
        approvedAt: new Date().toISOString(),
        signer: "当前成员",
        result:
          gateId === "gate_3" && risks.length > 0
            ? `记录 ${risks.length} 项风险并通过`
            : "已通过",
        ...(gateId === "gate_3" && risks.length > 0 ? { risks } : {}),
        ...(boundDocuments.length > 0 ? { documents: boundDocuments } : {}),
      };
      setLocalApprovals((current) => {
        const merged = new Set<string>([
          ...current.approvedGates,
          ...result.approvedGates,
          gateId,
        ]);
        const approved = ANALYSIS_GATE_SEQUENCE.filter((gate) => merged.has(gate));
        return {
          approvedGates: approved,
          records: { ...current.records, [gateId]: record },
        };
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
      await timeline.refetch();
      onGateApproved?.(gateId);
      onChanged();
      setStreamToast({
        tone: "success",
        message: DOCS_COPY.guidance.toast.signed,
        next: DOCS_COPY.guidance.toast.next,
        onNext: () => setStreamToast(null),
      });
    } catch (error) {
      const forbidden = errorStatus(error) === 403 || errorStatus(error) === 401;
      setGateErrors((current) => ({
        ...current,
        [gateId]: {
          message: forbidden
            ? DOCS_COPY.inlineArtifact.gateForbidden
            : `${DOCS_COPY.inlineArtifact.gateFailed}${errorText(error)}`,
          problems: forbidden ? [] : gateProblemsFromError(error),
        },
      }));
      setStreamToast({
        tone: "error",
        message: DOCS_COPY.guidance.toast.failed,
        next: DOCS_COPY.guidance.toast.retry,
        onNext: () => void signGate(gateId),
      });
    } finally {
      setBusyGate(null);
    }
  };

  const refs = useMemo(
    () =>
      selectInlineArtifacts({
        catalog,
        requirementId: effectiveRequirement?.id ?? requirementId,
        message,
        intent,
      }),
    [catalog, effectiveRequirement?.id, requirementId, message, intent],
  );
  const inlinePendingDecisions = useMemo(
    () =>
      buildInlinePendingDecisions({
        catalog,
        requirements,
        requirementId: effectiveRequirement?.id ?? requirementId,
        sourceKnowledgeIds: refs.flatMap((ref) => [...ref.sourceKnowledgeIds]),
        dismissed: handledPendingKeys,
      }),
    [catalog, requirements, effectiveRequirement?.id, requirementId, refs, handledPendingKeys],
  );
  const nextGateSuggestion = useMemo(() => {
    if (!nextGate || !effectiveRequirement) return null;
    const risks =
      nextGate === "gate_3"
        ? buildG3SoftRisks({ catalog, requirementId: effectiveRequirement.id })
        : [];
    return suggestGateNextStep({
      gateId: nextGate,
      requirementTitle: effectiveRequirement.title,
      risks,
      relatedDoc: gateRelatedDoc(catalog, effectiveRequirement.id, nextGate),
    });
  }, [nextGate, effectiveRequirement, catalog]);

  if (catalogLoading && !catalog) {
    return (
      <div
        data-inline-artifacts
        data-inline-state="loading"
        role="status"
        className="ml-9 flex items-center gap-1.5 rounded-xl border border-dashed px-3 py-2 text-caption text-muted-foreground"
      >
        <LoaderCircle
          className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
        {DOCS_COPY.inlineArtifact.loading}
      </div>
    );
  }
  if (catalogError) {
    return (
      <div
        data-inline-artifacts
        data-inline-state="error"
        role="alert"
        className="ml-9 flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-caption text-destructive"
      >
        <p className="flex min-w-0 flex-1 items-start gap-1.5">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">
            {`${DOCS_COPY.inlineArtifact.catalogFailed}${catalogErrorText}`}
          </span>
        </p>
        <Button type="button" size="xs" variant="outline" onClick={onRetryCatalog}>
          {DOCS_COPY.inlineArtifact.retry}
        </Button>
      </div>
    );
  }
  if (!catalog) return null;

  const requirementGateCard = effectiveRequirement ? (
    <section
      aria-label={DOCS_COPY.inlineArtifact.sessionGateTitle}
      data-inline-requirement-gate={effectiveRequirement.id}
      className="grid gap-2 rounded-xl border bg-background p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <Sparkles className="size-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-label font-semibold text-foreground">
              {DOCS_COPY.inlineArtifact.sessionGateTitle}
            </p>
            <p className="break-words text-caption text-muted-foreground">
              {`${effectiveRequirement.id} ${effectiveRequirement.title}`}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Badge variant="outline" className="shrink-0">
            {effectiveRequirement.status}
          </Badge>
          {onEnterFocusReview ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-inline-focus-review-enter
              aria-label={DOCS_COPY.focusReview.enterAria(
                `${effectiveRequirement.id} ${effectiveRequirement.title}`,
              )}
              onClick={() => onEnterFocusReview(effectiveRequirement.id)}
            >
              {DOCS_COPY.focusReview.enter}
            </Button>
          ) : null}
        </div>
      </div>
      <p className="text-caption text-muted-foreground">
        {DOCS_COPY.inlineArtifact.sessionGateHint}
      </p>
      {nextGateSuggestion ? (
        <p
          data-inline-gate-suggestion={nextGate}
          className="rounded-md border border-primary/20 bg-primary/5 px-2.5 py-1.5 text-caption text-foreground"
        >
          <Sparkles className="mr-1 inline size-3.5 text-primary" aria-hidden="true" />
          {DOCS_COPY.pending.aiSuggestionLabel}
          {nextGateSuggestion}
        </p>
      ) : null}

      <ol data-inline-gate-progress className="flex flex-wrap gap-1.5">
        {ANALYSIS_GATE_SEQUENCE.map((gateId) => {
          const state =
            timelineStatus === "ready"
              ? inlineGateBarState({ approvedGates, gateId })
              : "locked";
          return (
            <li
              key={gateId}
              data-inline-gate-step={gateId}
              data-gate-step-state={state}
              className={cn(
                "rounded-md border px-2 py-0.5 text-caption",
                state === "passed" && "border-primary/30 bg-primary/5 text-foreground",
                state === "pending" && "border-primary text-foreground",
                state === "locked" && "border-dashed text-muted-foreground",
              )}
            >
              {`${gateCode(gateId)} ${DOCS_COPY.inlineArtifact.stepStates[state]}`}
            </li>
          );
        })}
      </ol>

      {onEnterFocusReview ? (
        <p data-inline-focus-review-hint className="break-words text-caption text-muted-foreground">
          {DOCS_COPY.inlineArtifact.gateProgressFocusHint}
        </p>
      ) : null}

      {timelineStatus === "loading" ? (
        <p
          role="status"
          data-inline-gate-state="loading"
          className="flex items-center gap-1.5 text-caption text-muted-foreground"
        >
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {DOCS_COPY.inlineArtifact.gateTimelineLoading}
        </p>
      ) : null}
      {timelineStatus === "error" || timelineStatus === "forbidden" ? (
        <div
          role="alert"
          data-inline-gate-state={timelineStatus}
          className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive"
        >
          <p className="flex min-w-0 flex-1 items-start gap-1.5">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">
              {timelineStatus === "forbidden"
                ? DOCS_COPY.inlineArtifact.gateTimelineForbidden
                : DOCS_COPY.inlineArtifact.gateTimelineFailed(timelineErrorText)}
            </span>
          </p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-inline-gate-retry
            onClick={() => void timeline.refetch()}
          >
            {DOCS_COPY.inlineArtifact.retry}
          </Button>
        </div>
      ) : null}

      {timelineStatus === "ready" ? (
        <>
          <InlineGateBar
            gateId="gate_2"
            state={gateContext ? gateStateFor("gate_2", gateContext) : "unavailable"}
            record={records.gate_2}
            risks={[]}
            nextGateTitle={nextGate ? ANALYSIS_GATE_TITLES[nextGate] : DOCS_COPY.inlineArtifact.allGatesPassed}
            busy={busyGate === "gate_2"}
            error={gateErrors.gate_2}
            signOff={deriveSignOffState({
              gateId: "gate_2",
              gateStatus: gateContext?.status ?? "error",
              approvedGates,
              nextGate,
              busy: busyGate === "gate_2",
            })}
            onSign={(gateId) => {
              void signGate(gateId);
            }}
          />
          {nextGate === null ? (
            <p data-inline-all-gates-passed className="text-caption text-muted-foreground">
              {DOCS_COPY.inlineArtifact.allGatesPassed}
            </p>
          ) : nextGate !== "gate_2" ? (
            <p data-inline-gate-hint className="text-caption text-muted-foreground">
              {DOCS_COPY.inlineArtifact.currentGateHint(ANALYSIS_GATE_TITLES[nextGate])}
            </p>
          ) : null}
          {nextGate && approvedGates.length > 0 ? (
            <p
              data-inline-next-step={nextGate}
              className="rounded-md border bg-muted/30 px-2.5 py-1.5 text-caption text-foreground"
            >
              {DOCS_COPY.inlineArtifact.nextStep(ANALYSIS_GATE_TITLES[nextGate])}
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  ) : null;

  return (
    <div
      aria-label={DOCS_COPY.inlineArtifact.streamLabel}
      data-inline-artifacts
      className="ml-9 grid gap-2"
    >
      {streamToast ? (
        <ActionToast
          tone={streamToast.tone}
          message={streamToast.message}
          next={streamToast.next}
          onNext={streamToast.onNext}
        />
      ) : null}
      {requirementGateCard}
      {inlinePendingDecisions.length > 0 ? (
        <InlinePendingDecisions
          decisions={inlinePendingDecisions}
          wsId={wsId}
          projectId={projectId}
          catalog={catalog}
          requirements={requirements}
          onRefreshCatalog={onRetryCatalog}
          onChanged={onChanged}
          onHandled={(key) =>
            setHandledPendingKeys((current) => {
              if (current.has(key)) return current;
              const next = new Set(current);
              next.add(key);
              return next;
            })
          }
        />
      ) : null}
      {refs.length === 0 ? (
        <p
          data-inline-artifacts-empty
          className="rounded-xl border border-dashed bg-background px-3 py-2 text-caption text-muted-foreground"
        >
          {DOCS_COPY.inlineArtifact.empty}
        </p>
      ) : (
        refs.map((ref) => (
          <InlineArtifactCard
            key={ref.key}
            wsId={wsId}
            projectId={projectId}
            catalog={catalog}
            ref={ref}
            requirements={requirements}
            gate={gateContext}
            onChanged={onChanged}
            onRefreshCatalog={onRetryCatalog}
            onFocusReview={onFocusReview}
          />
        ))
      )}
    </div>
  );
}
