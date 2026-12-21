"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useUpdateDoc } from "@multica/core/docs";
import {
  issueDetailOptions,
  issueTimelineOptions,
  useCreateComment,
  useUpdateIssue,
} from "@multica/core/issues";
import type { IssueStatus } from "@multica/core/types";
import { AlertCircle, Check, ChevronDown, ChevronUp, LoaderCircle, Sparkles } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import type { WorkbenchRequirement } from "../workbench-model";
import { ArtifactIndexChip } from "./artifact-index";
import { parseAnalysisDecision } from "./analysis-model";
import { fetchProjectKnowledgeBase, gateProblemsFromError, submitRequirementGate } from "./api";
import { DOCS_COPY } from "./copy";
import {
  buildEvidenceWritebackDraft,
  buildOqAnswerDraft,
  buildOqDecisionComment,
  findLockedSameTitleEntry,
} from "./evidence-model";
import {
  KNOWLEDGE_ENTRY_STATUSES,
  allKnowledgeEntries,
  categoryDocForWriteback,
  categoryForEntry,
  hasKnowledgeEntry,
  upsertKnowledgeEntry,
  type DocsCatalog,
  type DocsKnowledgeEntry,
} from "./model";
import {
  filterPendingDecisions,
  pendingBatchPolicy,
  pendingFilterCounts,
  type PendingDecision,
  type PendingDecisionJump,
  type PendingGateDecision,
  type PendingKindFilter,
  type PendingKnowledgeDecision,
  type PendingOqDecision,
  type PendingWaitFilter,
} from "./pending-model";
import { writebackRecordComment } from "./review-model";
import {
  buildPendingDecisionThreads,
  type ArtifactIndexEntry,
} from "./search-model";
import { formatG3RiskNote } from "./spec-workspace-model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(
    target.closest(
      "[contenteditable='true'], [role='textbox'], [data-global-search-dialog]",
    ),
  );
}

function waitingLabel(minutes: number): string {
  return DOCS_COPY.pending.waitLabel(minutes);
}

function ExpandToggle({
  expanded,
  onToggleExpand,
}: {
  expanded: boolean;
  onToggleExpand?: () => void;
}) {
  if (!onToggleExpand) return null;
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      data-pending-toggle
      aria-expanded={expanded}
      aria-label={
        expanded ? DOCS_COPY.pending.collapseDetails : DOCS_COPY.pending.expandDetails
      }
      onClick={(event) => {
        event.stopPropagation();
        onToggleExpand();
      }}
      className={cn("shrink-0", focusRing())}
    >
      {expanded ? (
        <ChevronUp aria-hidden="true" />
      ) : (
        <ChevronDown aria-hidden="true" />
      )}
    </Button>
  );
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

function isForbidden(error: unknown): boolean {
  const status = errorStatus(error);
  return status === 401 || status === 403;
}

function isRevisionConflict(error: unknown): boolean {
  const record = error as { status?: unknown; body?: { code?: unknown } } | null;
  if (record?.status === 409) return true;
  const code = record?.body?.code;
  return code === "revision_conflict" || code === "doc_merge_conflict";
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest("button, a, input, textarea, select, label, form"));
}

function actionErrorMessage(error: unknown): string {
  if (isForbidden(error)) return DOCS_COPY.pending.forbiddenAction;
  return `${DOCS_COPY.pending.actionFailed}${errorText(error)}`;
}

interface CardContextProps {
  wsId: string;
  projectId: string;
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  variant?: "full" | "inline";
  onRefreshCatalog: () => void;
  onChanged: () => void;
  onHandled?: (key: string) => void;
  onJump?: (jump: PendingDecisionJump) => void;
  onOpenRequirement?: (requirementId: string) => void;
  onOpenKnowledge?: (categoryKey: string | null) => void;
  onOpenEntry?: (kind: "knowledge" | "oq", entryId: string) => void;
  onPrecheckBlocked?: (key: string, problems: readonly string[]) => void;
  registerAction?: (key: string, action: () => Promise<boolean>) => void;
  unregisterAction?: (key: string) => void;
}

interface CardViewProps {
  expanded?: boolean;
  onToggleExpand?: () => void;
  selected?: boolean;
  onSelect?: () => void;
  batchSelected?: boolean;
  onBatchToggle?: () => void;
}

function usePrimaryActionRegistration(
  key: string,
  action: () => Promise<boolean>,
  ctx: Pick<CardContextProps, "registerAction" | "unregisterAction">,
) {
  const actionRef = useRef(action);
  actionRef.current = action;
  const register = ctx.registerAction;
  const unregister = ctx.unregisterAction;
  useEffect(() => {
    if (!register) return;
    register(key, () => actionRef.current());
    return () => unregister?.(key);
  }, [key, register, unregister]);
}

const SUGGESTION_CLASS =
  "flex min-w-0 items-start gap-1.5 rounded-md border border-primary/20 bg-primary/5 px-2.5 py-1.5 text-caption text-foreground";

function SuggestionLine({ suggestion }: { suggestion: string }) {
  return (
    <p data-pending-suggestion className={SUGGESTION_CLASS}>
      <Sparkles className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0 break-words">
        <span className="font-medium">{DOCS_COPY.pending.aiSuggestionLabel}</span>
        {suggestion}
      </span>
    </p>
  );
}

interface JumpButtonProps {
  jump: PendingDecisionJump | null;
  onJump?: (jump: PendingDecisionJump) => void;
}

function JumpButton({ jump, onJump }: JumpButtonProps) {
  if (!jump || !onJump) return null;
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      data-pending-jump
      data-pending-jump-target={jump.ref.docId ?? jump.locateId}
      onClick={(event) => {
        event.stopPropagation();
        onJump(jump);
      }}
    >
      {jump.label}
    </Button>
  );
}

function PendingGateCard({
  decision,
  ...props
}: CardContextProps & CardViewProps & { decision: PendingGateDecision }) {
  const {
    expanded = true,
    onToggleExpand,
    selected,
    onSelect,
    registerAction,
    unregisterAction,
    ...ctx
  } = props;
  const updateIssue = useUpdateIssue();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<{ message: string; problems: string[] } | null>(null);

  const requirement =
    ctx.requirements.find((row) => row.id.toUpperCase() === decision.requirementId.toUpperCase()) ??
    null;
  const issueId = requirement?.issueId ?? requirement?.id ?? null;
  const gateCode = decision.gateId.replace("gate_", "G");
  const approveLabel =
    decision.gateId === "gate_3" && decision.risks.length > 0
      ? DOCS_COPY.inlineArtifact.g3WithRisks(decision.risks.length)
      : DOCS_COPY.inlineArtifact.approveGate(gateCode);
  const relatedLabel = decision.relatedDoc?.category?.trim() || null;

  const sign = async (): Promise<boolean> => {
    if (busy || done) return false;
    if (!issueId) {
      setError({ message: DOCS_COPY.pending.actionFailed, problems: ["未找到对应需求的 Issue，无法提交门禁签认"] });
      return false;
    }
    setBusy(true);
    setError(null);
    try {
      const note =
        decision.gateId === "gate_3" && decision.risks.length > 0
          ? formatG3RiskNote(decision.risks)
          : undefined;
      await submitRequirementGate({
        issueId,
        gateId: decision.gateId,
        ...(note ? { note } : {}),
      });
      try {
        await updateIssue.mutateAsync({
          id: issueId,
          status: decision.gateId as IssueStatus,
          suppress_run: true,
        });
      } catch {
        // Custom workflows may not carry seeded gate columns; the gate comment is recorded.
      }
      setDone(true);
      ctx.onHandled?.(decision.key);
      ctx.onRefreshCatalog();
      ctx.onChanged();
      return true;
    } catch (signError) {
      const forbidden = isForbidden(signError);
      const problems = forbidden ? [] : gateProblemsFromError(signError);
      if (problems.length > 0) ctx.onPrecheckBlocked?.(decision.key, problems);
      setError({
        message: forbidden
          ? DOCS_COPY.inlineArtifact.gateForbidden
          : `${DOCS_COPY.inlineArtifact.gateFailed}${errorText(signError)}`,
        problems,
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  usePrimaryActionRegistration(decision.key, sign, { registerAction, unregisterAction });

  return (
    <article
      data-pending-decision="gate"
      data-pending-kind="gate"
      data-pending-key={decision.key}
      data-gate-todo={decision.gateId}
      data-gate-todo-requirement={decision.id}
      data-pending-variant={ctx.variant ?? "full"}
      data-pending-expanded={expanded ? "true" : "false"}
      data-pending-selected={selected ? "true" : undefined}
      data-pending-high-risk={decision.highRisk ? "true" : undefined}
      tabIndex={-1}
      className={cn(
        "grid min-w-0 gap-2 rounded-xl border p-3",
        done ? "border-primary/40 bg-primary/5" : "border-border bg-card",
        selected && "border-primary/60 bg-primary/5",
        selected && focusRing(),
      )}
    >
      <div
        data-pending-summary
        onClick={(event) => {
          if (isInteractiveTarget(event.target)) return;
          onSelect?.();
          onToggleExpand?.();
        }}
        className="flex min-w-0 flex-wrap items-center gap-1.5"
      >
        <Badge variant="outline" className="shrink-0">
          {DOCS_COPY.pending.kindGate}
        </Badge>
        <Badge variant="outline" className="shrink-0">
          {decision.gateShortLabel}
        </Badge>
        {decision.highRisk ? (
          <Badge
            variant="outline"
            data-pending-high-risk-badge
            title={decision.highRiskReason ?? undefined}
            className="shrink-0 border-warning/40 text-warning"
          >
            {DOCS_COPY.pending.highRiskBadge}
          </Badge>
        ) : null}
        <span className="min-w-0 flex-1 break-words text-label font-medium text-foreground">
          {decision.requirementId} {decision.requirementTitle}
        </span>
        {decision.wait ? (
          <span
            data-pending-wait={decision.wait.bucket}
            className="shrink-0 text-caption text-muted-foreground"
          >
            {waitingLabel(decision.wait.minutes)}
          </span>
        ) : null}
        <Button
          type="button"
          size="xs"
          data-pending-action="sign-gate"
          data-pending-id={decision.id}
          disabled={busy || done}
          onClick={(event) => {
            event.stopPropagation();
            void sign();
          }}
        >
          {busy ? (
            <LoaderCircle
              className="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
          ) : null}
          {busy ? DOCS_COPY.inlineArtifact.approving : approveLabel}
        </Button>
        <ExpandToggle expanded={expanded} onToggleExpand={onToggleExpand} />
      </div>

      {expanded ? (
        <div data-pending-details className="grid min-w-0 gap-2.5">
          {decision.highRisk && decision.highRiskReason ? (
            <p
              data-pending-high-risk-reason
              className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-caption text-foreground"
            >
              {DOCS_COPY.pending.highRiskDisableReason(decision.highRiskReason)}
            </p>
          ) : null}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {relatedLabel ? (
              <Badge variant="outline" className="shrink-0">
                {relatedLabel}
              </Badge>
            ) : null}
            <span className="min-w-0 break-words text-caption text-muted-foreground">
              {decision.gateTitle}
            </span>
          </div>

          <div className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground">
            <span>
              {DOCS_COPY.pendingGateMeta(decision.status, decision.gateTitle)}
            </span>
            {decision.relatedDoc ? (
              <span className="break-words">{`关联产物：${decision.relatedDoc.docTitle}`}</span>
            ) : null}
          </div>

          {decision.risks.length > 0 ? (
            <div
              data-pending-risks={decision.risks.length}
              className="grid gap-0.5 rounded-lg border bg-background p-2 text-caption"
            >
              <p className="font-medium text-foreground">
                {DOCS_COPY.inlineArtifact.softRiskList(decision.risks.length)}
              </p>
              <ul className="list-disc pl-4 text-muted-foreground">
                {decision.risks.map((risk) => (
                  <li key={risk} className="break-words">
                    {risk}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <SuggestionLine suggestion={decision.suggestion} />

          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <p className="text-caption text-muted-foreground">{DOCS_COPY.pending.gateNeedsHuman}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              <JumpButton jump={decision.jump} onJump={ctx.onJump} />
              {ctx.onOpenRequirement ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-pending-open="gate"
                  onClick={(event) => {
                    event.stopPropagation();
                    ctx.onOpenRequirement?.(decision.requirementId);
                  }}
                >
                  {DOCS_COPY.pending.gateOpenRequirement}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {done ? (
        <p data-pending-done={decision.key} className="text-caption text-primary">
          <Check className="mr-1 inline size-3.5" aria-hidden="true" />
          {DOCS_COPY.pending.gateDone(gateCode)}
        </p>
      ) : null}

      {error ? (
        <div
          role="alert"
          data-pending-error={decision.key}
          className="grid gap-1 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-caption text-destructive"
        >
          <p className="flex items-start gap-1.5">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{error.message}</span>
          </p>
          {error.problems.length > 0 ? (
            <ul data-pending-problems className="list-disc pl-4">
              {error.problems.map((problem) => (
                <li key={problem} className="break-words">
                  {problem}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

interface PersistEntryDeps {
  projectId: string;
  catalog: DocsCatalog | null;
  updateDoc: { mutateAsync: (input: { id: string; baseRevision: number; content: string; message: string }) => Promise<unknown> };
  createComment?: { mutateAsync: (input: { content: string }) => Promise<unknown> } | null;
  requirementId?: string | null;
}

async function freshCatalog(projectId: string, fallback: DocsCatalog | null): Promise<DocsCatalog | null> {
  try {
    return await fetchProjectKnowledgeBase(projectId);
  } catch {
    return fallback;
  }
}

async function persistKnowledgeDraft(
  deps: PersistEntryDeps,
  current: DocsKnowledgeEntry,
  draft: Parameters<typeof upsertKnowledgeEntry>[1],
  message: string,
  fresh?: DocsCatalog | null,
): Promise<void> {
  const latestCatalog = fresh ?? (await freshCatalog(deps.projectId, deps.catalog));
  const category = categoryForEntry(latestCatalog, current.id) ?? categoryForEntry(deps.catalog, current.id);
  if (!category) throw new Error(DOCS_COPY.evidenceDocRequired);
  let target: { id: string; content: string; revision: number } | null = null;
  for (const summary of category.documents) {
    const doc = (await api.getDoc(summary.id)) as { content?: string; revision?: number };
    if (hasKnowledgeEntry(doc.content ?? "", current.id)) {
      target = {
        id: summary.id,
        content: doc.content ?? "",
        revision: doc.revision ?? summary.revision,
      };
      break;
    }
  }
  if (!target) {
    const fallback = categoryDocForWriteback(category);
    if (!fallback) throw new Error(DOCS_COPY.evidenceDocRequired);
    const doc = (await api.getDoc(fallback.id)) as { content?: string; revision?: number };
    target = {
      id: fallback.id,
      content: doc.content ?? "",
      revision: doc.revision ?? fallback.revision,
    };
  }
  let updated: unknown;
  try {
    updated = await deps.updateDoc.mutateAsync({
      id: target.id,
      baseRevision: target.revision,
      content: upsertKnowledgeEntry(target.content, draft),
      message,
    });
  } catch (writeError) {
    if (!isRevisionConflict(writeError)) throw writeError;
    const latestDoc = (await api.getDoc(target.id)) as { content?: string; revision?: number };
    updated = await deps.updateDoc.mutateAsync({
      id: target.id,
      baseRevision: latestDoc.revision ?? 0,
      content: upsertKnowledgeEntry(latestDoc.content ?? "", draft),
      message,
    });
  }
  const revision =
    typeof (updated as { revision?: unknown } | null)?.revision === "number"
      ? (updated as { revision: number }).revision
      : target.revision;
  if (deps.requirementId && deps.createComment) {
    await deps.createComment.mutateAsync({
      content: writebackRecordComment({
        requirementId: deps.requirementId,
        entryId: current.id,
        docId: target.id,
        revision,
        title: draft.title,
        status: draft.status,
        source: draft.source,
      }),
    });
  }
}

async function assertKnowledgeWritable(
  deps: PersistEntryDeps,
  entry: DocsKnowledgeEntry,
): Promise<DocsCatalog | null> {
  const latest = await freshCatalog(deps.projectId, deps.catalog);
  const freshSelf = allKnowledgeEntries(latest).find(
    (item) => item.id.trim().toUpperCase() === entry.id.trim().toUpperCase(),
  );
  if (freshSelf && (freshSelf.status === "已确认" || freshSelf.status === "已废弃")) {
    throw new Error(DOCS_COPY.evidenceAlreadyLocked(entry.id, freshSelf.status));
  }
  const locked = findLockedSameTitleEntry(latest, entry.id, entry.title);
  if (locked) {
    throw new Error(DOCS_COPY.evidenceConflictBlocked(entry.id, locked.id, locked.status));
  }
  return latest;
}

function PendingKnowledgeCard({
  decision,
  ...props
}: CardContextProps & CardViewProps & { decision: PendingKnowledgeDecision }) {
  const {
    expanded = true,
    onToggleExpand,
    selected,
    onSelect,
    batchSelected,
    onBatchToggle,
    registerAction,
    unregisterAction,
    ...ctx
  } = props;
  const updateDoc = useUpdateDoc();
  const entry = decision.entry;
  const requirement =
    decision.relatedRequirements
      .map((id) => ctx.requirements.find((row) => row.id.toUpperCase() === id.toUpperCase()) ?? null)
      .find((row): row is WorkbenchRequirement => Boolean(row)) ?? null;
  const createComment = useCreateComment(requirement?.issueId ?? requirement?.id ?? "");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editContent, setEditContent] = useState(entry.content);
  const [editStatus, setEditStatus] = useState(entry.status || "待确认");
  const [formError, setFormError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const deps: PersistEntryDeps = {
    projectId: ctx.projectId,
    catalog: ctx.catalog,
    updateDoc,
    createComment: requirement ? createComment : null,
    requirementId: requirement?.id ?? entry.relatedRequirements[0] ?? null,
  };

  const runWrite = async (input: {
    actionKey: string;
    patch: { content?: string; status?: string };
    message: string;
    successNotice: string;
    checkLocked: boolean;
  }): Promise<boolean> => {
    if (busyKey) return false;
    setBusyKey(input.actionKey);
    setError(null);
    setNotice(null);
    setFormError(null);
    try {
      const fresh = input.checkLocked ? await assertKnowledgeWritable(deps, entry) : null;
      const latestEntry =
        allKnowledgeEntries(fresh).find(
          (item) => item.id.trim().toUpperCase() === entry.id.trim().toUpperCase(),
        ) ?? entry;
      const draft = buildEvidenceWritebackDraft(
        latestEntry,
        input.patch,
        requirement?.id ?? undefined,
      );
      await persistKnowledgeDraft(deps, latestEntry, draft, input.message, fresh);
      setNotice(input.successNotice);
      ctx.onRefreshCatalog();
      ctx.onChanged();
      if (draft.status !== "待确认") ctx.onHandled?.(decision.key);
      if (editing && draft.status !== "待确认") setEditing(false);
      return true;
    } catch (writeError) {
      setError(actionErrorMessage(writeError));
      return false;
    } finally {
      setBusyKey(null);
    }
  };

  const confirm = (): Promise<boolean> =>
    runWrite({
      actionKey: "confirm",
      patch: { status: "已确认" },
      message: `知识确认 ${entry.id}`,
      successNotice: DOCS_COPY.pending.confirmedNotice(entry.id),
      checkLocked: true,
    });

  const reject = (): Promise<boolean> =>
    runWrite({
      actionKey: "reject",
      patch: { status: "已废弃" },
      message: `知识驳回 ${entry.id}`,
      successNotice: DOCS_COPY.pending.rejectedNotice(entry.id),
      checkLocked: true,
    });

  const submitRevise = (event: FormEvent) => {
    event.preventDefault();
    if (!editContent.trim()) {
      setFormError(DOCS_COPY.pending.contentRequired);
      return;
    }
    void runWrite({
      actionKey: "revise",
      patch: { content: editContent, status: editStatus },
      message: `知识修订 ${entry.id}`,
      successNotice: DOCS_COPY.pending.revisedNotice(entry.id),
      checkLocked: true,
    });
  };

  const busy = busyKey !== null;
  usePrimaryActionRegistration(decision.key, confirm, { registerAction, unregisterAction });

  return (
    <article
      data-pending-decision="knowledge"
      data-pending-kind="knowledge"
      data-pending-key={decision.key}
      data-pending-knowledge={entry.id}
      data-pending-variant={ctx.variant ?? "full"}
      data-pending-expanded={expanded ? "true" : "false"}
      data-pending-selected={selected ? "true" : undefined}
      data-pending-batch-selected={batchSelected ? "true" : undefined}
      tabIndex={-1}
      className={cn(
        "grid min-w-0 gap-2 rounded-xl border bg-card p-3",
        selected && "border-primary/60 bg-primary/5",
        selected && focusRing(),
      )}
    >
      <div
        data-pending-summary
        onClick={(event) => {
          if (isInteractiveTarget(event.target)) return;
          onSelect?.();
          onToggleExpand?.();
        }}
        className="flex min-w-0 flex-wrap items-center gap-1.5"
      >
        {onBatchToggle ? (
          <input
            type="checkbox"
            data-pending-batch-select={entry.id}
            aria-label={DOCS_COPY.pending.batchSelectKnowledge(entry.id)}
            checked={Boolean(batchSelected)}
            onChange={() => onBatchToggle()}
            onClick={(event) => event.stopPropagation()}
            className={cn("size-3.5 shrink-0 accent-primary", focusRing())}
          />
        ) : null}
        <Badge variant="outline" className="shrink-0">
          {DOCS_COPY.pending.kindKnowledge}
        </Badge>
        <span className="min-w-0 flex-1 break-words text-label font-medium text-foreground">
          <span className="mr-1 font-mono text-caption text-muted-foreground">{entry.id}</span>
          {entry.title}
        </span>
        <Badge variant="outline" className="shrink-0">
          {entry.status || "待确认"}
        </Badge>
        {decision.wait ? (
          <span
            data-pending-wait={decision.wait.bucket}
            className="shrink-0 text-caption text-muted-foreground"
          >
            {waitingLabel(decision.wait.minutes)}
          </span>
        ) : null}
        <Button
          type="button"
          size="xs"
          data-pending-action="confirm-knowledge"
          data-pending-id={entry.id}
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            void confirm();
          }}
        >
          {busyKey === "confirm" ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <Check aria-hidden="true" />
          )}
          {busyKey === "confirm" ? DOCS_COPY.pending.confirming : DOCS_COPY.pending.confirmKnowledge}
        </Button>
        <ExpandToggle expanded={expanded} onToggleExpand={onToggleExpand} />
      </div>

      {expanded ? (
        <div data-pending-details className="grid min-w-0 gap-2.5">
          <p className="break-words text-caption text-muted-foreground">
            {DOCS_COPY.pending.sourceLabel(decision.source)}
          </p>
          {entry.content ? (
            <p className="whitespace-pre-wrap break-words rounded-lg border bg-background p-2.5 text-caption text-muted-foreground">
              {entry.content}
            </p>
          ) : null}
          {decision.relatedRequirements.length > 0 ? (
            <p className="break-words text-caption text-muted-foreground">
              {DOCS_COPY.pending.relatedLabel(decision.relatedRequirements)}
            </p>
          ) : null}

          <SuggestionLine suggestion={decision.suggestion} />

          {editing ? (
            <form
              aria-label={DOCS_COPY.pending.knowledgeReviseLabel(entry.id)}
              data-pending-revise-form={entry.id}
              onSubmit={submitRevise}
              className="grid gap-2 rounded-lg border bg-background p-2.5"
            >
              <div className="grid gap-1">
                <label
                  htmlFor={`pending-revise-content-${entry.id}`}
                  className="text-caption font-medium text-foreground"
                >
                  {DOCS_COPY.pending.knowledgeContentLabel}
                </label>
                <Textarea
                  id={`pending-revise-content-${entry.id}`}
                  value={editContent}
                  onChange={(event) => {
                    setEditContent(event.target.value);
                    setFormError(null);
                  }}
                  rows={3}
                  className="text-caption"
                />
              </div>
              <div className="grid gap-1">
                <label
                  htmlFor={`pending-revise-status-${entry.id}`}
                  className="text-caption font-medium text-foreground"
                >
                  {DOCS_COPY.pending.knowledgeStatusLabel}
                </label>
                <select
                  id={`pending-revise-status-${entry.id}`}
                  value={editStatus}
                  onChange={(event) => setEditStatus(event.target.value)}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-caption"
                >
                  {KNOWLEDGE_ENTRY_STATUSES.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </div>
              {formError ? (
                <p role="alert" className="text-caption text-destructive">
                  {formError}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="submit" size="xs" disabled={busy} data-pending-submit-revise={entry.id}>
                  {busyKey === "revise" ? (
                    <LoaderCircle
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  ) : null}
                  {busyKey === "revise"
                    ? DOCS_COPY.pending.savingRevision
                    : DOCS_COPY.pending.saveRevision}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setEditing(false);
                    setFormError(null);
                  }}
                >
                  {DOCS_COPY.pending.cancel}
                </Button>
              </div>
            </form>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {ctx.onOpenEntry || ctx.onOpenKnowledge ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-pending-open="knowledge"
                onClick={(event) => {
                  event.stopPropagation();
                  if (ctx.onOpenEntry) ctx.onOpenEntry("knowledge", entry.id);
                  else ctx.onOpenKnowledge?.(decision.categoryKey);
                }}
              >
                {DOCS_COPY.pending.openKnowledgeEntry}
              </Button>
            ) : null}
            <JumpButton jump={decision.jump} onJump={ctx.onJump} />
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-pending-action="revise-knowledge"
              data-pending-id={entry.id}
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                if (!expanded) onToggleExpand?.();
                setEditing(true);
                setEditContent(entry.content);
                setEditStatus(entry.status || "待确认");
                setFormError(null);
              }}
            >
              {DOCS_COPY.pending.reviseKnowledge}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-pending-action="reject-knowledge"
              data-pending-id={entry.id}
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                void reject();
              }}
            >
              {busyKey === "reject" ? (
                <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : null}
              {busyKey === "reject" ? DOCS_COPY.pending.rejecting : DOCS_COPY.pending.rejectKnowledge}
            </Button>
          </div>
        </div>
      ) : null}

      {notice ? (
        <p role="status" data-pending-notice={decision.key} className="text-caption text-primary">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          data-pending-error={decision.key}
          className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-caption text-destructive"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      ) : null}
    </article>
  );
}

function PendingOqCard({
  decision,
  ...props
}: CardContextProps & CardViewProps & { decision: PendingOqDecision }) {
  const {
    expanded = true,
    onToggleExpand,
    selected,
    onSelect,
    registerAction,
    unregisterAction,
    ...ctx
  } = props;
  const updateDoc = useUpdateDoc();
  const entry = decision.entry;
  const requirement =
    decision.relatedRequirementId === null
      ? null
      : (ctx.requirements.find(
          (row) => row.id.toUpperCase() === decision.relatedRequirementId!.toUpperCase(),
        ) ?? null);
  const issueId = requirement?.issueId ?? requirement?.id ?? "";
  const detail = useQuery({
    ...issueDetailOptions(ctx.wsId, issueId),
    enabled: Boolean(ctx.wsId && issueId),
  });
  const timeline = useQuery({
    ...issueTimelineOptions(issueId),
    enabled: Boolean(issueId),
  });
  const createComment = useCreateComment(issueId);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [answering, setAnswering] = useState(false);
  const [answerText, setAnswerText] = useState("");
  const [answerError, setAnswerError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadDecision = async () => {
    if (!requirement || !issueId) return null;
    const [detailRes, timelineRes] = await Promise.all([detail.refetch(), timeline.refetch()]);
    if (detailRes.error || timelineRes.error) {
      throw new Error(DOCS_COPY.pending.oqDecisionUnavailable);
    }
    const nextComments = (timelineRes.data ?? []).flatMap((item) =>
      item.type === "comment" ? [{ content: item.content, created_at: item.created_at }] : [],
    );
    const description = (detailRes.data as { description?: string } | undefined)?.description ?? "";
    return parseAnalysisDecision(nextComments, description);
  };

  const deps: PersistEntryDeps = {
    projectId: ctx.projectId,
    catalog: ctx.catalog,
    updateDoc,
    createComment: requirement ? createComment : null,
    requirementId: requirement?.id ?? null,
  };

  const submitAnswer = async (event: FormEvent) => {
    event.preventDefault();
    if (busyKey) return;
    const answer = answerText.trim();
    if (!answer) {
      setAnswerError(DOCS_COPY.pending.oqAnswerRequired);
      return;
    }
    setBusyKey("answer");
    setAnswerError(null);
    setError(null);
    setNotice(null);
    try {
      const decisionState = await loadDecision();
      const draft = buildOqAnswerDraft(entry, answer);
      await persistKnowledgeDraft(deps, entry, draft, `OQ 回答 ${entry.id}`);
      if (decisionState && requirement) {
        await createComment.mutateAsync({
          content: buildOqDecisionComment({
            requirementId: requirement.id,
            decision: decisionState,
            id: entry.id,
            choice: "关闭",
            note: `已回答：${answer}`,
          }),
        });
      }
      setNotice(DOCS_COPY.pending.oqAnsweredNotice(entry.id));
      setAnswerText("");
      setAnswering(false);
      ctx.onHandled?.(decision.key);
      ctx.onRefreshCatalog();
      ctx.onChanged();
    } catch (writeError) {
      setAnswerError(actionErrorMessage(writeError));
    } finally {
      setBusyKey(null);
    }
  };

  const defer = async () => {
    if (busyKey) return;
    if (!requirement || !issueId) {
      setError(DOCS_COPY.pending.oqDeferUnavailable);
      return;
    }
    setBusyKey("defer");
    setError(null);
    setNotice(null);
    try {
      const decisionState = await loadDecision();
      if (!decisionState) throw new Error(DOCS_COPY.pending.oqDecisionUnavailable);
      const existing = decisionState.dispositions[entry.id.trim().toUpperCase()];
      await createComment.mutateAsync({
        content: buildOqDecisionComment({
          requirementId: requirement.id,
          decision: decisionState,
          id: entry.id,
          choice: "延后",
          note: existing?.note || DOCS_COPY.evidenceDeferNote,
        }),
      });
      setNotice(DOCS_COPY.pending.oqDeferredNotice(entry.id));
      ctx.onRefreshCatalog();
      ctx.onChanged();
    } catch (deferError) {
      setError(actionErrorMessage(deferError));
    } finally {
      setBusyKey(null);
    }
  };

  const busy = busyKey !== null;

  const openAnswer = (): Promise<boolean> => {
    onSelect?.();
    if (!expanded) onToggleExpand?.();
    setAnswering(true);
    setAnswerError(null);
    setError(null);
    setNotice(null);
    return Promise.resolve(true);
  };

  usePrimaryActionRegistration(decision.key, openAnswer, {
    registerAction,
    unregisterAction,
  });

  return (
    <article
      data-pending-decision="oq"
      data-pending-kind="oq"
      data-pending-key={decision.key}
      data-unresolved-oq={entry.id}
      data-pending-variant={ctx.variant ?? "full"}
      data-pending-expanded={expanded ? "true" : "false"}
      data-pending-selected={selected ? "true" : undefined}
      tabIndex={-1}
      className={cn(
        "grid min-w-0 gap-2 rounded-xl border bg-card p-3",
        selected && "border-primary/60 bg-primary/5",
        selected && focusRing(),
      )}
    >
      <div
        data-pending-summary
        onClick={(event) => {
          if (isInteractiveTarget(event.target)) return;
          onSelect?.();
          onToggleExpand?.();
        }}
        className="flex min-w-0 flex-wrap items-center gap-1.5"
      >
        <Badge variant="outline" className="shrink-0">
          {DOCS_COPY.pending.kindOq}
        </Badge>
        <span className="min-w-0 flex-1 break-words text-label font-medium text-foreground">
          <span className="mr-1 font-mono text-caption text-muted-foreground">{entry.id}</span>
          {entry.title}
        </span>
        <Badge variant="outline" className="shrink-0">
          {entry.status || "待确认"}
        </Badge>
        {decision.wait ? (
          <span
            data-pending-wait={decision.wait.bucket}
            className="shrink-0 text-caption text-muted-foreground"
          >
            {waitingLabel(decision.wait.minutes)}
          </span>
        ) : null}
        <Button
          type="button"
          size="xs"
          data-pending-action="answer-oq"
          data-pending-id={entry.id}
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            void openAnswer();
          }}
        >
          {DOCS_COPY.pending.oqAnswerOpen}
        </Button>
        <ExpandToggle expanded={expanded} onToggleExpand={onToggleExpand} />
      </div>

      {expanded ? (
        <div data-pending-details className="grid min-w-0 gap-2.5">
          <p className="break-words text-caption text-muted-foreground">
            {entry.status || "待确认"} · {DOCS_COPY.pending.sourceLabel(decision.source)}
          </p>
          {entry.content ? (
            <p className="whitespace-pre-wrap break-words rounded-lg border bg-background p-2.5 text-caption text-muted-foreground">
              {entry.content}
            </p>
          ) : null}
          {decision.relatedRequirements.length > 0 ? (
            <p className="break-words text-caption text-muted-foreground">
              {DOCS_COPY.pending.relatedLabel(decision.relatedRequirements)}
              {decision.relatedRequirementTitle ? `（${decision.relatedRequirementTitle}）` : ""}
            </p>
          ) : null}

          <SuggestionLine suggestion={decision.suggestion} />

          {answering ? (
            <form
              aria-label={DOCS_COPY.evidenceAnswerFormLabel(entry.id)}
              data-pending-answer-form={entry.id}
              onSubmit={(event) => void submitAnswer(event)}
              className="grid gap-2 rounded-lg border bg-background p-2.5"
            >
              <div className="grid gap-1">
                <label
                  htmlFor={`pending-answer-${entry.id}`}
                  className="text-caption font-medium text-foreground"
                >
                  {DOCS_COPY.pending.oqAnswerLabel}
                </label>
                <Textarea
                  id={`pending-answer-${entry.id}`}
                  value={answerText}
                  onChange={(event) => {
                    setAnswerText(event.target.value);
                    setAnswerError(null);
                  }}
                  placeholder={DOCS_COPY.pending.oqAnswerPlaceholder}
                  rows={2}
                  className="text-caption"
                />
              </div>
              {answerError ? (
                <p role="alert" className="text-caption text-destructive">
                  {answerError}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="submit" size="xs" disabled={busy} data-pending-submit-answer={entry.id}>
                  {busyKey === "answer" ? (
                    <LoaderCircle
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  ) : null}
                  {busyKey === "answer" ? DOCS_COPY.pending.oqAnswering : DOCS_COPY.pending.oqAnswer}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setAnswering(false);
                    setAnswerError(null);
                  }}
                >
                  {DOCS_COPY.pending.cancel}
                </Button>
              </div>
            </form>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {ctx.onOpenEntry || ctx.onOpenKnowledge ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-pending-open="oq"
                onClick={(event) => {
                  event.stopPropagation();
                  if (ctx.onOpenEntry) ctx.onOpenEntry("oq", entry.id);
                  else ctx.onOpenKnowledge?.(decision.categoryKey);
                }}
              >
                {DOCS_COPY.pending.openOqEntry}
              </Button>
            ) : null}
            <JumpButton jump={decision.jump} onJump={ctx.onJump} />
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-pending-action="defer-oq"
              data-pending-id={entry.id}
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                void defer();
              }}
            >
              {busyKey === "defer" ? (
                <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : null}
              {busyKey === "defer" ? DOCS_COPY.pending.oqDeferring : DOCS_COPY.pending.oqDefer}
            </Button>
          </div>
        </div>
      ) : null}

      {notice ? (
        <p role="status" data-pending-notice={decision.key} className="text-caption text-primary">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          data-pending-error={decision.key}
          className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-caption text-destructive"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      ) : null}
    </article>
  );
}

export function PendingDecisionCard({
  decision,
  ...ctx
}: CardContextProps & CardViewProps & { decision: PendingDecision }) {
  if (decision.kind === "gate") return <PendingGateCard decision={decision} {...ctx} />;
  if (decision.kind === "knowledge") return <PendingKnowledgeCard decision={decision} {...ctx} />;
  return <PendingOqCard decision={decision} {...ctx} />;
}

const PENDING_KIND_FILTERS: readonly PendingKindFilter[] = [
  "all",
  "gate",
  "knowledge",
  "oq",
];
const PENDING_WAIT_FILTERS: readonly PendingWaitFilter[] = [
  "all",
  "under1h",
  "1to24h",
  "over24h",
];

const PENDING_KIND_LABELS: Readonly<Record<PendingKindFilter, string>> = {
  all: DOCS_COPY.pending.filterAll,
  gate: DOCS_COPY.pending.kindFilters.gate,
  knowledge: DOCS_COPY.pending.kindFilters.knowledge,
  oq: DOCS_COPY.pending.kindFilters.oq,
};

const PENDING_WAIT_LABELS: Readonly<Record<PendingWaitFilter, string>> = {
  all: DOCS_COPY.pending.filterAll,
  under1h: DOCS_COPY.pending.waitFilters.under1h,
  "1to24h": DOCS_COPY.pending.waitFilters["1to24h"],
  over24h: DOCS_COPY.pending.waitFilters.over24h,
};

type PendingBoardContext = Omit<
  CardContextProps,
  "variant" | "registerAction" | "unregisterAction"
>;

export interface PendingDecisionBoardProps extends PendingBoardContext {
  decisions: readonly PendingDecision[];
  artifactIndex: readonly ArtifactIndexEntry[];
  onOpenArtifact: (entry: ArtifactIndexEntry) => void;
}

export function PendingDecisionBoard({
  decisions,
  artifactIndex,
  onOpenArtifact,
  ...ctx
}: PendingDecisionBoardProps) {
  const [kindFilter, setKindFilter] = useState<PendingKindFilter>("all");
  const [waitFilter, setWaitFilter] = useState<PendingWaitFilter>("all");
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [batchSelectedKeys, setBatchSelectedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [batchBusy, setBatchBusy] = useState(false);
  const actionRegistry = useRef(new Map<string, () => Promise<boolean>>());

  const registerAction = useCallback((key: string, action: () => Promise<boolean>) => {
    actionRegistry.current.set(key, action);
  }, []);
  const unregisterAction = useCallback((key: string) => {
    actionRegistry.current.delete(key);
  }, []);

  const filter = useMemo(
    () => ({ kind: kindFilter, wait: waitFilter }),
    [kindFilter, waitFilter],
  );
  const counts = useMemo(() => pendingFilterCounts(decisions, filter), [decisions, filter]);
  const visible = useMemo(() => filterPendingDecisions(decisions, filter), [decisions, filter]);
  const visibleThreads = useMemo(
    () => buildPendingDecisionThreads(visible, artifactIndex),
    [visible, artifactIndex],
  );
  const orderedVisible = useMemo(
    () => visibleThreads.flatMap((thread) => thread.decisions),
    [visibleThreads],
  );

  const visibleKeySignature = orderedVisible.map((decision) => decision.key).join("|");
  const visibleKnowledgeSignature = orderedVisible
    .filter((decision) => decision.kind === "knowledge")
    .map((decision) => decision.key)
    .join("|");

  useEffect(() => {
    const keys = new Set(visibleKeySignature ? visibleKeySignature.split("|") : []);
    setSelectedKey((current) => (current && keys.has(current) ? current : null));
    setExpandedKeys((current) => {
      const next = new Set([...current].filter((key) => keys.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [visibleKeySignature]);

  useEffect(() => {
    const keys = new Set(visibleKnowledgeSignature ? visibleKnowledgeSignature.split("|") : []);
    setBatchSelectedKeys((current) => {
      const next = new Set([...current].filter((key) => keys.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [visibleKnowledgeSignature]);

  const orderedKeys = orderedVisible.map((decision) => decision.key);
  const orderedKeysRef = useRef(orderedKeys);
  orderedKeysRef.current = orderedKeys;
  const selectedKeyRef = useRef(selectedKey);
  selectedKeyRef.current = selectedKey;
  const expandedKeysRef = useRef(expandedKeys);
  expandedKeysRef.current = expandedKeys;

  useEffect(() => {
    if (!selectedKey) return;
    const escaped = selectedKey.replace(/"/g, '\\"');
    const element = document.querySelector(
      `[data-pending-key="${escaped}"]`,
    ) as HTMLElement | null;
    if (element && typeof element.focus === "function") {
      element.focus({ preventScroll: true });
    }
  }, [selectedKey]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      if (document.querySelector("[data-global-search-dialog]")) return;
      const key = event.key.toLowerCase();
      if (key === "j" || key === "k") {
        const keys = orderedKeysRef.current;
        if (keys.length === 0) return;
        event.preventDefault();
        setSelectedKey((current) => {
          const index = current ? keys.indexOf(current) : -1;
          if (index < 0) return key === "j" ? keys[0]! : keys[keys.length - 1]!;
          const nextIndex =
            key === "j" ? (index + 1) % keys.length : (index - 1 + keys.length) % keys.length;
          return keys[nextIndex]!;
        });
        return;
      }
      if (event.key === "Enter") {
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (target?.closest("button, a, input, textarea, select, [role='button']")) return;
        const current = selectedKeyRef.current;
        if (!current) return;
        event.preventDefault();
        if (!expandedKeysRef.current.has(current)) {
          setExpandedKeys((previous) => new Set(previous).add(current));
        } else {
          void actionRegistry.current.get(current)?.();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const toggleExpanded = useCallback((key: string) => {
    setExpandedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const toggleBatchSelected = useCallback((key: string) => {
    setBatchSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const selectedKnowledge = orderedVisible.filter(
    (decision): decision is PendingKnowledgeDecision =>
      decision.kind === "knowledge" &&
      pendingBatchPolicy(decision).batchable &&
      batchSelectedKeys.has(decision.key),
  );
  const highRiskGateCount = decisions.filter(
    (decision) => decision.kind === "gate" && decision.highRisk,
  ).length;
  const gateBatchReason =
    highRiskGateCount > 0
      ? DOCS_COPY.pending.batchGateReasonHighRisk(highRiskGateCount)
      : DOCS_COPY.pending.batchGateReasonManual;

  const runBatch = async () => {
    if (batchBusy || selectedKnowledge.length === 0) return;
    const keys = selectedKnowledge.map((decision) => decision.key);
    setBatchBusy(true);
    const succeeded: string[] = [];
    try {
      for (const key of keys) {
        const action = actionRegistry.current.get(key);
        if (!action) continue;
        const ok = await action();
        if (ok) succeeded.push(key);
      }
    } finally {
      setBatchSelectedKeys((current) => {
        const next = new Set(current);
        for (const key of succeeded) next.delete(key);
        return next;
      });
      setBatchBusy(false);
    }
  };

  return (
    <section data-pending-board className="grid gap-3">
      <div data-pending-toolbar className="grid gap-2 rounded-xl border bg-background p-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-caption text-muted-foreground">
            {DOCS_COPY.pending.keyboardHint}
          </span>
          <span
            data-pending-count
            className="ml-auto text-caption text-muted-foreground"
          >
            {DOCS_COPY.shell.pendingCountLabel(orderedVisible.length)}
          </span>
        </div>
        <div
          role="group"
          aria-label={DOCS_COPY.pending.filterKindLabel}
          className="flex flex-wrap items-center gap-1.5"
        >
          <span className="text-caption font-medium text-muted-foreground">
            {DOCS_COPY.pending.filterKindLabel}
          </span>
          {PENDING_KIND_FILTERS.map((entry) => {
            const active = kindFilter === entry;
            return (
              <button
                key={entry}
                type="button"
                data-pending-kind-filter={entry}
                aria-pressed={active}
                onClick={() => setKindFilter(entry)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-caption transition-colors duration-150 motion-reduce:transition-none",
                  "hover:bg-muted/40",
                  focusRing(),
                  active
                    ? "border-primary/40 bg-primary/5 font-medium text-foreground"
                    : "border-transparent bg-background text-muted-foreground",
                )}
              >
                {PENDING_KIND_LABELS[entry]}
                <span data-pending-filter-count className="tabular-nums">
                  {counts.kinds[entry]}
                </span>
              </button>
            );
          })}
        </div>
        <div
          role="group"
          aria-label={DOCS_COPY.pending.filterWaitLabel}
          className="flex flex-wrap items-center gap-1.5"
        >
          <span className="text-caption font-medium text-muted-foreground">
            {DOCS_COPY.pending.filterWaitLabel}
          </span>
          {PENDING_WAIT_FILTERS.map((entry) => {
            const active = waitFilter === entry;
            return (
              <button
                key={entry}
                type="button"
                data-pending-wait-filter={entry}
                aria-pressed={active}
                onClick={() => setWaitFilter(entry)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-caption transition-colors duration-150 motion-reduce:transition-none",
                  "hover:bg-muted/40",
                  focusRing(),
                  active
                    ? "border-primary/40 bg-primary/5 font-medium text-foreground"
                    : "border-transparent bg-background text-muted-foreground",
                )}
              >
                {PENDING_WAIT_LABELS[entry]}
                <span data-pending-filter-count className="tabular-nums">
                  {counts.waits[entry]}
                </span>
              </button>
            );
          })}
        </div>
        <div
          data-pending-batch
          className="grid gap-1.5 rounded-lg border border-dashed bg-background p-2"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="text-caption font-medium text-foreground">
              {DOCS_COPY.pending.batchLabel}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-pending-batch-gate
              disabled
              aria-disabled="true"
              title={gateBatchReason}
              className={cn("shrink-0", focusRing())}
            >
              {DOCS_COPY.pending.batchGateDisabled}
            </Button>
            <Button
              type="button"
              size="xs"
              data-pending-batch-knowledge
              disabled={selectedKnowledge.length === 0 || batchBusy}
              onClick={() => void runBatch()}
              className={cn("shrink-0", focusRing())}
            >
              {batchBusy
                ? DOCS_COPY.pending.batchKnowledgeRunning
                : DOCS_COPY.pending.batchKnowledgeAction(selectedKnowledge.length)}
            </Button>
          </div>
          <p
            data-pending-batch-gate-reason
            className="break-words text-caption text-muted-foreground"
          >
            {gateBatchReason}
          </p>
          {selectedKnowledge.length > 0 ? (
            <p data-pending-batch-scope className="break-words text-caption text-foreground">
              {DOCS_COPY.pending.batchKnowledgeScope(
                selectedKnowledge.map((decision) => decision.id),
              )}
            </p>
          ) : (
            <p data-pending-batch-hint className="text-caption text-muted-foreground">
              {DOCS_COPY.pending.batchKnowledgeHint}
            </p>
          )}
        </div>
      </div>

      {orderedVisible.length === 0 ? (
        <div
          data-pending-filter-empty
          className="grid justify-items-center gap-2 rounded-xl border border-dashed p-6 text-center"
        >
          <p className="text-label font-medium text-foreground">
            {DOCS_COPY.pending.filterEmpty}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-pending-filter-reset
            onClick={() => {
              setKindFilter("all");
              setWaitFilter("all");
            }}
          >
            {DOCS_COPY.pending.filterReset}
          </Button>
        </div>
      ) : (
        <section aria-label={DOCS_COPY.shell.pendingTitle} className="grid gap-3">
          {visibleThreads.map((thread) => (
            <section
              key={thread.key}
              data-pending-thread={thread.key}
              aria-label={`${DOCS_COPY.shell.indexThreadLabel} ${thread.title}`}
              className="grid gap-2 rounded-xl border bg-background p-3"
            >
              <div className="min-w-0">
                <p className="break-words text-label font-semibold text-foreground">
                  {thread.title}
                </p>
                <p className="text-caption text-muted-foreground">
                  {DOCS_COPY.shell.pendingCountLabel(thread.decisions.length)}
                </p>
              </div>
              {thread.artifacts.length > 0 ? (
                <ul
                  aria-label={DOCS_COPY.shell.indexPendingArtifactsLabel}
                  data-mixed-thread-artifacts
                  className="grid gap-1.5 sm:grid-cols-2"
                >
                  {thread.artifacts.map((entry) => (
                    <ArtifactIndexChip
                      key={entry.key}
                      entry={entry}
                      onOpen={onOpenArtifact}
                    />
                  ))}
                </ul>
              ) : null}
              <div data-pending-list data-pending-density="compact" className="grid gap-1.5">
                {thread.decisions.map((decision) => (
                  <PendingDecisionCard
                    key={decision.key}
                    decision={decision}
                    {...ctx}
                    registerAction={registerAction}
                    unregisterAction={unregisterAction}
                    expanded={expandedKeys.has(decision.key)}
                    onToggleExpand={() => toggleExpanded(decision.key)}
                    selected={selectedKey === decision.key}
                    onSelect={() => setSelectedKey(decision.key)}
                    batchSelected={
                      decision.kind === "knowledge" &&
                      pendingBatchPolicy(decision).batchable &&
                      batchSelectedKeys.has(decision.key)
                    }
                    onBatchToggle={
                      pendingBatchPolicy(decision).batchable
                        ? () => toggleBatchSelected(decision.key)
                        : undefined
                    }
                  />
                ))}
              </div>
            </section>
          ))}
        </section>
      )}
    </section>
  );
}

export interface PendingDecisionListProps extends Omit<CardContextProps, "variant"> {
  decisions: readonly PendingDecision[];
  density?: "comfortable" | "compact";
}

export function PendingDecisionList({
  decisions,
  density = "compact",
  ...ctx
}: PendingDecisionListProps) {
  return (
    <div
      data-pending-list
      data-pending-density={density}
      className={cn("grid gap-2.5", density === "compact" ? "gap-1.5" : undefined)}
    >
      {decisions.map((decision) => (
        <PendingDecisionCard key={decision.key} decision={decision} {...ctx} />
      ))}
    </div>
  );
}

/** Inline cards placed inside the conversation stream beside related artifacts. */
export function InlinePendingDecisions({
  decisions,
  ...ctx
}: Omit<CardContextProps, "variant"> & { decisions: readonly PendingDecision[] }) {
  if (decisions.length === 0) return null;
  return (
    <div
      data-inline-pending-decisions
      aria-label="待你拍板的关联事项"
      className="ml-9 grid gap-2"
    >
      {decisions.map((decision) => (
        <PendingDecisionCard
          key={decision.key}
          decision={decision}
          {...ctx}
          variant="inline"
        />
      ))}
    </div>
  );
}
