"use client";

import { useState, type FormEvent } from "react";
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
import { AlertCircle, Check, LoaderCircle, Sparkles } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import type { WorkbenchRequirement } from "../workbench-model";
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
import type {
  PendingDecision,
  PendingDecisionJump,
  PendingGateDecision,
  PendingKnowledgeDecision,
  PendingOqDecision,
} from "./pending-model";
import { writebackRecordComment } from "./review-model";
import { formatG3RiskNote } from "./spec-workspace-model";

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

function PendingGateCard({ decision, ...ctx }: CardContextProps & { decision: PendingGateDecision }) {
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

  const sign = async () => {
    if (busy || done) return;
    if (!issueId) {
      setError({ message: DOCS_COPY.pending.actionFailed, problems: ["未找到对应需求的 Issue，无法提交门禁签认"] });
      return;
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
    } catch (signError) {
      const forbidden = isForbidden(signError);
      setError({
        message: forbidden
          ? DOCS_COPY.inlineArtifact.gateForbidden
          : `${DOCS_COPY.inlineArtifact.gateFailed}${errorText(signError)}`,
        problems: forbidden ? [] : gateProblemsFromError(signError),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <article
      data-pending-decision="gate"
      data-pending-kind="gate"
      data-pending-key={decision.key}
      data-gate-todo={decision.gateId}
      data-gate-todo-requirement={decision.id}
      data-pending-variant={ctx.variant ?? "full"}
      onClick={(event) => {
        if (isInteractiveTarget(event.target)) return;
        ctx.onOpenRequirement?.(decision.requirementId);
      }}
      className={cn(
        "grid min-w-0 gap-2.5 rounded-xl border p-3",
        done ? "border-primary/40 bg-primary/5" : "border-border bg-card",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge variant="outline" className="shrink-0">
          {DOCS_COPY.pending.kindGate}
        </Badge>
        <Badge variant="outline" className="shrink-0">
          {decision.gateShortLabel}
        </Badge>
        {relatedLabel ? (
          <Badge variant="outline" className="shrink-0">
            {relatedLabel}
          </Badge>
        ) : null}
        <span className="min-w-0 break-words text-label font-medium text-foreground">
          {decision.requirementId} {decision.requirementTitle}
        </span>
        <span className="text-caption text-muted-foreground">{decision.gateTitle}</span>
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
        </div>
      </div>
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
  ...ctx
}: CardContextProps & { decision: PendingKnowledgeDecision }) {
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
  }) => {
    if (busyKey) return;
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
    } catch (writeError) {
      setError(actionErrorMessage(writeError));
    } finally {
      setBusyKey(null);
    }
  };

  const confirm = () =>
    runWrite({
      actionKey: "confirm",
      patch: { status: "已确认" },
      message: `知识确认 ${entry.id}`,
      successNotice: DOCS_COPY.pending.confirmedNotice(entry.id),
      checkLocked: true,
    });

  const reject = () =>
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

  return (
    <article
      data-pending-decision="knowledge"
      data-pending-kind="knowledge"
      data-pending-key={decision.key}
      data-pending-knowledge={entry.id}
      data-pending-variant={ctx.variant ?? "full"}
      onClick={(event) => {
        if (isInteractiveTarget(event.target)) return;
        if (ctx.onOpenEntry) ctx.onOpenEntry("knowledge", entry.id);
        else ctx.onOpenKnowledge?.(decision.categoryKey);
      }}
      className="grid min-w-0 gap-2.5 rounded-xl border bg-card p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge variant="outline" className="shrink-0">
          {DOCS_COPY.pending.kindKnowledge}
        </Badge>
        <span className="min-w-0 break-words text-label font-medium text-foreground">
          <span className="mr-1 font-mono text-caption text-muted-foreground">{entry.id}</span>
          {entry.title}
        </span>
        <Badge variant="outline" className="shrink-0">
          {entry.status || "待确认"}
        </Badge>
      </div>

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
      </div>
    </article>
  );
}

function PendingOqCard({ decision, ...ctx }: CardContextProps & { decision: PendingOqDecision }) {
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

  return (
    <article
      data-pending-decision="oq"
      data-pending-kind="oq"
      data-pending-key={decision.key}
      data-unresolved-oq={entry.id}
      data-pending-variant={ctx.variant ?? "full"}
      onClick={(event) => {
        if (isInteractiveTarget(event.target)) return;
        if (ctx.onOpenEntry) ctx.onOpenEntry("oq", entry.id);
        else ctx.onOpenKnowledge?.(decision.categoryKey);
      }}
      className="grid min-w-0 gap-2.5 rounded-xl border bg-card p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge variant="outline" className="shrink-0">
          {DOCS_COPY.pending.kindOq}
        </Badge>
        <span className="min-w-0 break-words text-label font-medium text-foreground">
          <span className="mr-1 font-mono text-caption text-muted-foreground">{entry.id}</span>
          {entry.title}
        </span>
        <Badge variant="outline" className="shrink-0">
          {entry.status || "待确认"}
        </Badge>
      </div>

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
        <Button
          type="button"
          size="xs"
          data-pending-action="answer-oq"
          data-pending-id={entry.id}
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            setAnswering(true);
            setAnswerError(null);
            setError(null);
            setNotice(null);
          }}
        >
          {DOCS_COPY.pending.oqAnswerOpen}
        </Button>
      </div>
    </article>
  );
}

export function PendingDecisionCard({
  decision,
  ...ctx
}: CardContextProps & { decision: PendingDecision }) {
  if (decision.kind === "gate") return <PendingGateCard decision={decision} {...ctx} />;
  if (decision.kind === "knowledge") return <PendingKnowledgeCard decision={decision} {...ctx} />;
  return <PendingOqCard decision={decision} {...ctx} />;
}

export interface PendingDecisionListProps extends Omit<CardContextProps, "variant"> {
  decisions: readonly PendingDecision[];
  /**
   * Reserved for Stage 7 compact mode: the flat decision list is already
   * decoupled from presentation, so a compact row renderer can be swapped in.
   */
  density?: "comfortable" | "compact";
}

export function PendingDecisionList({
  decisions,
  density = "comfortable",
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
