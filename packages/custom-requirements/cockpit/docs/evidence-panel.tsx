"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { docDetailOptions, useUpdateDoc } from "@multica/core/docs";
import { issueDetailOptions, issueTimelineOptions, useCreateComment } from "@multica/core/issues";
import { AlertCircle, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { analysisArtifacts } from "../../lifecycle";
import { readRootMarkers } from "../../dispatch/markers";
import type { WorkbenchRequirement } from "../workbench-model";
import { buildAnalysisPackage, type AnalysisDisposition } from "./analysis-model";
import { DOCS_COPY } from "./copy";
import {
  buildEvidenceView,
  buildEvidenceWritebackDraft,
  buildOqAnswerDraft,
  buildOqDecisionComment,
  evidenceAgentQuestion,
  findLockedSameTitleEntry,
  type EvidenceKnowledgeItem,
  type EvidenceOqItem,
} from "./evidence-model";
import {
  KNOWLEDGE_ENTRY_STATUSES,
  allKnowledgeEntries,
  categoryDocForWriteback,
  categoryForEntry,
  hasKnowledgeEntry,
  stageDocForRequirement,
  stageDocsForCategory,
  upsertKnowledgeEntry,
  type AnalysisArtifactKind,
  type DocsCatalog,
  type DocsKnowledgeCategory,
  type DocsKnowledgeEntry,
} from "./model";
import {
  detectStaleArtifacts,
  staleReviewMessage,
  writebackRecordComment,
  type ReviewDocSnapshot,
  type ReviewStaleRef,
} from "./review-model";
import { fetchProjectKnowledgeBase } from "./api";
import { useDocsKnowledgeChanges } from "./use-knowledge-base";

const ARTIFACT_KINDS: readonly AnalysisArtifactKind[] = [
  "prd",
  "ued",
  "contract",
  "architecture",
];

export interface EvidenceLocateRequest {
  kind: "knowledge" | "oq";
  id: string;
  nonce: number;
}

export interface EvidencePanelProps {
  wsId: string;
  projectId: string;
  requirement: WorkbenchRequirement;
  catalog: DocsCatalog;
  onRefreshCatalog: () => void;
  onChanged: () => void;
  onOpenStageDoc?: (docId: string) => void;
  onOpenKnowledge?: (categoryKey?: string | null) => void;
  onAskAgent: (prompt: string) => void;
  locate?: EvidenceLocateRequest | null;
}

interface DocPayload {
  content?: string;
  revision?: number;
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

function dispositionText(disposition: AnalysisDisposition | null): string {
  if (!disposition) return DOCS_COPY.evidenceNoDisposition;
  return DOCS_COPY.evidenceDisposition(disposition.decision, disposition.owner, disposition.note);
}

function isLocated(
  locate: EvidenceLocateRequest | null | undefined,
  kind: EvidenceLocateRequest["kind"],
  id: string,
): boolean {
  return Boolean(locate && locate.kind === kind && locate.id.toUpperCase() === id.toUpperCase());
}

export function EvidencePanel({
  wsId,
  projectId,
  requirement,
  catalog,
  onRefreshCatalog,
  onChanged,
  onOpenStageDoc,
  onOpenKnowledge,
  onAskAgent,
  locate,
}: EvidencePanelProps) {
  const issueId = requirement.issueId ?? requirement.id;
  const timeline = useQuery(issueTimelineOptions(issueId));
  const issueDetail = useQuery({
    ...issueDetailOptions(wsId, issueId),
    enabled: Boolean(wsId && issueId),
  });
  const createComment = useCreateComment(issueId);
  const updateDoc = useUpdateDoc();
  const description = issueDetail.data?.description ?? "";
  const comments = useMemo(
    () =>
      (timeline.data ?? []).flatMap((entry) =>
        entry.type === "comment"
          ? [{ content: entry.content, created_at: entry.created_at }]
          : [],
      ),
    [timeline.data],
  );
  const pkg = useMemo(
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

  const markers = useMemo(() => readRootMarkers(comments), [comments]);
  const artifactReport = useMemo(() => analysisArtifacts(markers.artifacts), [markers.artifacts]);
  const stageDocs = useMemo(() => {
    const result: Partial<Record<AnalysisArtifactKind, ReturnType<typeof stageDocForRequirement>>> = {};
    for (const config of [
      { kind: "prd" as const, category: "PRD" },
      { kind: "ued" as const, category: "UED" },
      { kind: "contract" as const, category: "契约与决策" },
      { kind: "architecture" as const, category: "4A 架构" },
    ]) {
      result[config.kind] = stageDocForRequirement(catalog.stageDocs, requirement.id, config.category);
    }
    return result;
  }, [catalog.stageDocs, requirement.id]);
  const projectArchDoc = useMemo(() => {
    const docs = stageDocsForCategory(catalog.stageDocs, "4A 架构").filter((doc) =>
      Boolean(doc.docId),
    );
    if (docs.length === 0) return null;
    return [...docs].sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0))[0] ?? null;
  }, [catalog.stageDocs]);
  const artifactPrdDocId = artifactReport.current.prd?.docId;
  const artifactUedDocId = artifactReport.current.ued?.docId;
  const artifactContractDocId = artifactReport.current.contract?.docId;
  const artifactArchitectureDocId = artifactReport.current.architecture?.docId;
  const projectArchDocId = projectArchDoc?.docId ?? "";
  const artifactDocIds = useMemo<Record<AnalysisArtifactKind, string>>(
    () => ({
      prd: artifactPrdDocId ?? stageDocs.prd?.docId ?? "",
      ued: artifactUedDocId ?? stageDocs.ued?.docId ?? "",
      contract: artifactContractDocId ?? stageDocs.contract?.docId ?? "",
      architecture:
        artifactArchitectureDocId ??
        stageDocs.architecture?.docId ??
        projectArchDocId,
    }),
    [
      artifactArchitectureDocId,
      artifactContractDocId,
      artifactPrdDocId,
      artifactUedDocId,
      projectArchDocId,
      stageDocs,
    ],
  );
  const artifactDetails = useQueries({
    queries: ARTIFACT_KINDS.map((kind) => {
      const docId = artifactDocIds[kind];
      return {
        ...docDetailOptions(wsId, docId),
        enabled: Boolean(wsId && docId),
      };
    }),
  });
  const knowledgeChanges = useDocsKnowledgeChanges(wsId, projectId, catalog.exists);
  const docsSnapshots: Partial<Record<AnalysisArtifactKind, ReviewDocSnapshot>> = {};
  ARTIFACT_KINDS.forEach((kind, index) => {
    const docId = artifactDocIds[kind];
    if (!docId) return;
    const data = artifactDetails[index]?.data as
      | { title?: string; revision?: number; content?: string }
      | undefined;
    const stage = stageDocs[kind];
    docsSnapshots[kind] = {
      docId,
      title: data?.title ?? stage?.docTitle ?? kind,
      revision: data?.revision ?? stage?.revision ?? null,
      content: data?.content ?? "",
    };
  });
  const stale = detectStaleArtifacts({
    docs: docsSnapshots,
    catalog,
    changes: knowledgeChanges,
  });
  const view = useMemo(
    () => buildEvidenceView({ pkg, catalog, stale }),
    // stale is derived from the fetched artifact snapshots and catalog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pkg, catalog, stale.map((item) => `${item.artifactKind}:${item.upstreamDocId}:${item.currentRevision}`).join("|")],
  );

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editStatus, setEditStatus] = useState("待确认");
  const [editError, setEditError] = useState<string | null>(null);
  const [answeringId, setAnsweringId] = useState<string | null>(null);
  const [answerText, setAnswerText] = useState("");
  const [answerError, setAnswerError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setEditingId(null);
    setAnsweringId(null);
    setNotice(null);
    setError(null);
    setEditError(null);
    setAnswerError(null);
  }, [requirement.id]);

  const locatedKey = [
    view.confirmed.map((item) => `k:${item.id}`).join(","),
    view.pending.map((item) => `p:${item.id}`).join(","),
    view.openQuestions.map((item) => `o:${item.id}`).join(","),
  ].join("|");
  useEffect(() => {
    if (!locate) return;
    const match = rootRef.current?.querySelector('[data-evidence-located="true"]') as HTMLElement | null;
    if (!match) return;
    if (typeof match.scrollIntoView === "function") {
      match.scrollIntoView({ block: "nearest" });
    }
    match.focus?.();
  }, [locate, locatedKey]);

  const findEntry = (entryId: string): DocsKnowledgeEntry | null =>
    allKnowledgeEntries(catalog).find(
      (entry) => entry.id.trim().toUpperCase() === entryId.trim().toUpperCase(),
    ) ?? null;

  const resolveTargetDoc = async (
    entryId: string,
    category: DocsKnowledgeCategory | null,
  ): Promise<{ id: string; content: string; revision: number }> => {
    if (!category) throw new Error(DOCS_COPY.evidenceDocRequired);
    for (const summary of category.documents) {
      const doc = (await api.getDoc(summary.id)) as DocPayload;
      if (hasKnowledgeEntry(doc.content ?? "", entryId)) {
        return {
          id: summary.id,
          content: doc.content ?? "",
          revision: doc.revision ?? summary.revision,
        };
      }
    }
    const fallback = categoryDocForWriteback(category);
    if (!fallback) throw new Error(DOCS_COPY.evidenceDocRequired);
    const doc = (await api.getDoc(fallback.id)) as DocPayload;
    return {
      id: fallback.id,
      content: doc.content ?? "",
      revision: doc.revision ?? fallback.revision,
    };
  };

  const persistEntry = async (input: {
    entryId: string;
    title: string;
    status: string;
    source: string;
    draft: Parameters<typeof upsertKnowledgeEntry>[1];
    category: DocsKnowledgeCategory | null;
    message: string;
  }): Promise<{ docId: string; revision: number | null }> => {
    const target = await resolveTargetDoc(input.entryId, input.category);
    let updated: unknown;
    try {
      updated = await updateDoc.mutateAsync({
        id: target.id,
        baseRevision: target.revision,
        content: upsertKnowledgeEntry(target.content, input.draft),
        message: input.message,
      });
    } catch (writeError) {
      if (!isRevisionConflict(writeError)) throw writeError;
      const latest = (await api.getDoc(target.id)) as DocPayload;
      updated = await updateDoc.mutateAsync({
        id: target.id,
        baseRevision: latest.revision ?? 0,
        content: upsertKnowledgeEntry(latest.content ?? "", input.draft),
        message: input.message,
      });
    }
    const revision =
      typeof (updated as { revision?: unknown } | null)?.revision === "number"
        ? (updated as { revision: number }).revision
        : target.revision;
    await createComment.mutateAsync({
      content: writebackRecordComment({
        requirementId: requirement.id,
        entryId: input.entryId,
        docId: target.id,
        revision,
        title: input.title,
        status: input.status,
        source: input.source,
      }),
    });
    return { docId: target.id, revision };
  };

  const refreshAfterWrite = async () => {
    await timeline.refetch();
    onRefreshCatalog();
    onChanged();
  };

  const freshCatalog = async (): Promise<DocsCatalog> => {
    try {
      return await fetchProjectKnowledgeBase(projectId);
    } catch {
      return catalog;
    }
  };

  const checkWritable = async (
    entry: DocsKnowledgeEntry,
    title: string,
  ): Promise<{ blocked: string | null; latest: DocsCatalog }> => {
    const latest = await freshCatalog();
    const freshSelf = allKnowledgeEntries(latest).find(
      (item) => item.id.trim().toUpperCase() === entry.id.trim().toUpperCase(),
    );
    if (freshSelf && (freshSelf.status === "已确认" || freshSelf.status === "已废弃")) {
      return {
        blocked: DOCS_COPY.evidenceAlreadyLocked(entry.id, freshSelf.status),
        latest,
      };
    }
    const locked = findLockedSameTitleEntry(latest, entry.id, title);
    if (locked) {
      return {
        blocked: DOCS_COPY.evidenceConflictBlocked(entry.id, locked.id, locked.status),
        latest,
      };
    }
    return { blocked: null, latest };
  };

  const handleConfirm = async (item: EvidenceKnowledgeItem) => {
    if (busyKey) return;
    const entry = findEntry(item.id);
    if (!entry) return;
    setBusyKey(`confirm:${entry.id}`);
    setNotice(null);
    setError(null);
    try {
      const { blocked } = await checkWritable(entry, entry.title);
      if (blocked) {
        setError(blocked);
        onRefreshCatalog();
        return;
      }
      const draft = buildEvidenceWritebackDraft(entry, { status: "已确认" }, requirement.id);
      await persistEntry({
        entryId: entry.id,
        title: draft.title,
        status: draft.status,
        source: draft.source,
        draft,
        category: categoryForEntry(catalog, entry.id),
        message: `证据确认 ${entry.id}`,
      });
      await refreshAfterWrite();
      setNotice(DOCS_COPY.evidenceConfirmedNotice(entry.id));
    } catch (actionError) {
      setError(`${DOCS_COPY.evidenceActionFailed}${errorText(actionError)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const startRevise = (item: EvidenceKnowledgeItem) => {
    setEditingId(item.id);
    setEditContent(item.content);
    setEditStatus(item.status || "待确认");
    setEditError(null);
    setNotice(null);
    setError(null);
  };

  const submitRevise = async (event: FormEvent, item: EvidenceKnowledgeItem) => {
    event.preventDefault();
    if (busyKey) return;
    if (!editContent.trim()) {
      setEditError(DOCS_COPY.evidenceEditContentRequired);
      return;
    }
    const entry = findEntry(item.id);
    if (!entry) return;
    setBusyKey(`revise:${entry.id}`);
    setEditError(null);
    setError(null);
    setNotice(null);
    try {
      const { blocked } = await checkWritable(entry, entry.title);
      if (blocked) {
        setError(blocked);
        onRefreshCatalog();
        return;
      }
      const draft = buildEvidenceWritebackDraft(
        entry,
        { content: editContent, status: editStatus },
        requirement.id,
      );
      await persistEntry({
        entryId: entry.id,
        title: draft.title,
        status: draft.status,
        source: draft.source,
        draft,
        category: categoryForEntry(catalog, entry.id),
        message: `证据修订 ${entry.id}`,
      });
      setEditingId(null);
      await refreshAfterWrite();
      setNotice(DOCS_COPY.evidenceEditedNotice(entry.id));
    } catch (actionError) {
      setEditError(`${DOCS_COPY.evidenceActionFailed}${errorText(actionError)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const startAnswer = (item: EvidenceOqItem) => {
    setAnsweringId(item.id);
    setAnswerText("");
    setAnswerError(null);
    setNotice(null);
    setError(null);
  };

  const submitAnswer = async (event: FormEvent, item: EvidenceOqItem) => {
    event.preventDefault();
    if (busyKey) return;
    const answer = answerText.trim();
    if (!answer) {
      setAnswerError(DOCS_COPY.evidenceAnswerRequired);
      return;
    }
    const entry = findEntry(item.id);
    if (!entry) return;
    setBusyKey(`answer:${entry.id}`);
    setAnswerError(null);
    setError(null);
    setNotice(null);
    try {
      const draft = buildOqAnswerDraft(entry, answer);
      await persistEntry({
        entryId: entry.id,
        title: draft.title,
        status: draft.status,
        source: draft.source,
        draft,
        category: categoryForEntry(catalog, entry.id),
        message: `OQ 回答 ${entry.id}`,
      });
      await createComment.mutateAsync({
        content: buildOqDecisionComment({
          requirementId: requirement.id,
          decision: pkg.scope,
          id: entry.id,
          choice: "关闭",
          note: `已回答：${answer}`,
        }),
      });
      setAnsweringId(null);
      await refreshAfterWrite();
      setNotice(DOCS_COPY.evidenceAnsweredNotice(entry.id));
    } catch (actionError) {
      setAnswerError(`${DOCS_COPY.evidenceActionFailed}${errorText(actionError)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDefer = async (item: EvidenceOqItem) => {
    if (busyKey) return;
    setBusyKey(`defer:${item.id}`);
    setError(null);
    setNotice(null);
    try {
      const existing = pkg.scope.dispositions[item.id.trim().toUpperCase()];
      await createComment.mutateAsync({
        content: buildOqDecisionComment({
          requirementId: requirement.id,
          decision: pkg.scope,
          id: item.id,
          choice: "延后",
          note: existing?.note || DOCS_COPY.evidenceDeferNote,
        }),
      });
      await refreshAfterWrite();
      setNotice(DOCS_COPY.evidenceDeferredNotice(item.id));
    } catch (actionError) {
      setError(`${DOCS_COPY.evidenceActionFailed}${errorText(actionError)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const busy = busyKey !== null;
  const locatedPending = locate?.kind === "knowledge" ? locate.id.toUpperCase() : null;
  const locatedOq = locate?.kind === "oq" ? locate.id.toUpperCase() : null;
  const locateMissing =
    Boolean(locate) &&
    !view.confirmed.some((item) => item.id.toUpperCase() === locatedPending) &&
    !view.pending.some((item) => item.id.toUpperCase() === locatedPending) &&
    !view.openQuestions.some((item) => item.id.toUpperCase() === locatedOq);
  const missingCategoryKey = locateMissing && locate ? categoryForEntry(catalog, locate.id)?.key ?? null : null;

  const renderKnowledgeItem = (
    item: EvidenceKnowledgeItem,
    group: "confirmed" | "pending",
  ) => {
    const located = isLocated(locate, "knowledge", item.id);
    const confirming = busyKey === `confirm:${item.id}`;
    const editing = editingId === item.id;
    const revising = busyKey === `revise:${item.id}`;
    return (
      <li
        key={item.id}
        data-evidence-confirmed={group === "confirmed" ? item.id : undefined}
        data-evidence-pending={group === "pending" ? item.id : undefined}
        data-evidence-located={located ? "true" : undefined}
        tabIndex={located ? -1 : undefined}
        className={cn(
          "flex min-w-0 flex-col gap-1.5 rounded-lg border p-2.5",
          located ? "border-primary bg-primary/5" : "bg-background",
        )}
      >
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <p className="min-w-0 flex-1 break-words text-label font-medium">
            <span className="mr-1.5 font-mono text-caption text-muted-foreground">{item.id}</span>
            {item.title}
          </p>
          <Badge variant={group === "confirmed" ? "secondary" : "outline"}>{item.status}</Badge>
        </div>
        {item.content ? (
          <p className="whitespace-pre-wrap break-words text-caption text-muted-foreground">
            {item.content}
          </p>
        ) : null}
        <p className="break-words text-caption text-muted-foreground">
          {item.source ? DOCS_COPY.evidenceSource(item.source) : DOCS_COPY.evidenceNoSource}
        </p>
        {item.disposition ? (
          <p className="break-words text-caption text-muted-foreground">
            {dispositionText(item.disposition)}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5">
          {group === "pending" ? (
            <>
              <Button
                type="button"
                size="xs"
                data-evidence-action="confirm"
                data-evidence-id={item.id}
                disabled={busy}
                onClick={() => void handleConfirm(item)}
              >
                {confirming ? (
                  <LoaderCircle
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : null}
                {confirming ? DOCS_COPY.evidenceConfirming : DOCS_COPY.evidenceConfirm}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-evidence-action="revise"
                data-evidence-id={item.id}
                disabled={busy}
                onClick={() => startRevise(item)}
              >
                {DOCS_COPY.evidenceRevise}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-evidence-action="ask-agent"
                data-evidence-id={item.id}
                disabled={busy}
                onClick={() => onAskAgent(evidenceAgentQuestion(item, requirement.id))}
              >
                {DOCS_COPY.evidenceAskAgent}
              </Button>
            </>
          ) : null}
          {item.categoryKey && onOpenKnowledge ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-evidence-action="open"
              data-evidence-id={item.id}
              onClick={() => onOpenKnowledge(item.categoryKey)}
            >
              {DOCS_COPY.evidenceOpenEntry}
            </Button>
          ) : null}
        </div>
        {editing ? (
          <form
            aria-label={DOCS_COPY.evidenceEditTitle(item.id)}
            data-evidence-revise-form={item.id}
            onSubmit={(event) => void submitRevise(event, item)}
            className="grid gap-2 rounded-md border bg-card p-2.5"
          >
            <div className="grid gap-1">
              <label
                htmlFor={`evidence-revise-content-${item.id}`}
                className="text-caption font-medium text-foreground"
              >
                {DOCS_COPY.evidenceEditContentLabel}
              </label>
              <Textarea
                id={`evidence-revise-content-${item.id}`}
                value={editContent}
                onChange={(event) => {
                  setEditContent(event.target.value);
                  setEditError(null);
                }}
                rows={3}
                className="text-caption"
              />
            </div>
            <div className="grid gap-1">
              <label
                htmlFor={`evidence-revise-status-${item.id}`}
                className="text-caption font-medium text-foreground"
              >
                {DOCS_COPY.evidenceEditStatusLabel}
              </label>
              <select
                id={`evidence-revise-status-${item.id}`}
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
            {editError ? (
              <p role="alert" className="text-caption text-destructive">
                {editError}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-1.5">
              <Button type="submit" size="xs" disabled={busy}>
                {revising ? (
                  <LoaderCircle
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : null}
                {revising ? DOCS_COPY.evidenceSaving : DOCS_COPY.evidenceEditSave}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setEditingId(null);
                  setEditError(null);
                }}
              >
                {DOCS_COPY.evidenceCancel}
              </Button>
            </div>
          </form>
        ) : null}
      </li>
    );
  };

  const renderOqItem = (item: EvidenceOqItem) => {
    const located = isLocated(locate, "oq", item.id);
    const answering = answeringId === item.id;
    const submitting = busyKey === `answer:${item.id}`;
    const deferring = busyKey === `defer:${item.id}`;
    return (
      <li
        key={item.id}
        data-evidence-oq={item.id}
        data-evidence-located={located ? "true" : undefined}
        tabIndex={located ? -1 : undefined}
        className={cn(
          "flex min-w-0 flex-col gap-1.5 rounded-lg border p-2.5",
          located ? "border-primary bg-primary/5" : "bg-background",
        )}
      >
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <p className="min-w-0 flex-1 break-words text-label font-medium">
            <span className="mr-1.5 font-mono text-caption text-muted-foreground">{item.id}</span>
            {item.title}
          </p>
          <Badge variant="outline">{item.status}</Badge>
        </div>
        {item.content ? (
          <p className="whitespace-pre-wrap break-words text-caption text-muted-foreground">
            {item.content}
          </p>
        ) : null}
        <p className="break-words text-caption text-muted-foreground">
          {item.source ? DOCS_COPY.evidenceSource(item.source) : DOCS_COPY.evidenceNoSource}
        </p>
        <p className="break-words text-caption text-muted-foreground">
          {dispositionText(item.disposition)}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            data-evidence-action="answer"
            data-evidence-id={item.id}
            disabled={busy}
            onClick={() => startAnswer(item)}
          >
            {DOCS_COPY.evidenceAnswer}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-evidence-action="defer"
            data-evidence-id={item.id}
            disabled={busy}
            onClick={() => void handleDefer(item)}
          >
            {deferring ? (
              <LoaderCircle
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : null}
            {deferring ? DOCS_COPY.evidenceDeferring : DOCS_COPY.evidenceDefer}
          </Button>
          {item.categoryKey && onOpenKnowledge ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-evidence-action="open"
              data-evidence-id={item.id}
              onClick={() => onOpenKnowledge(item.categoryKey)}
            >
              {DOCS_COPY.evidenceOpenEntry}
            </Button>
          ) : null}
        </div>
        {answering ? (
          <form
            aria-label={DOCS_COPY.evidenceAnswerFormLabel(item.id)}
            data-evidence-answer-form={item.id}
            onSubmit={(event) => void submitAnswer(event, item)}
            className="grid gap-2 rounded-md border bg-card p-2.5"
          >
            <div className="grid gap-1">
              <label
                htmlFor={`evidence-answer-${item.id}`}
                className="text-caption font-medium text-foreground"
              >
                {DOCS_COPY.evidenceAnswerLabel}
              </label>
              <Textarea
                id={`evidence-answer-${item.id}`}
                value={answerText}
                onChange={(event) => {
                  setAnswerText(event.target.value);
                  setAnswerError(null);
                }}
                placeholder={DOCS_COPY.evidenceAnswerPlaceholder}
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
              <Button type="submit" size="xs" disabled={busy}>
                {submitting ? (
                  <LoaderCircle
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : null}
                {submitting ? DOCS_COPY.evidenceAnswering : DOCS_COPY.evidenceAnswerSubmit}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setAnsweringId(null);
                  setAnswerError(null);
                }}
              >
                {DOCS_COPY.evidenceCancel}
              </Button>
            </div>
          </form>
        ) : null}
      </li>
    );
  };

  const renderStaleItem = (item: ReviewStaleRef, index: number) => (
    <li
      key={`${item.artifactKind}:${item.upstreamDocId}:${item.changedEntryId ?? ""}:${index}`}
      data-evidence-stale-kind={item.artifactKind}
      data-evidence-stale-upstream={item.upstreamDocId}
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-2.5"
    >
      <p className="break-words text-caption text-destructive">{staleReviewMessage(item)}</p>
      {onOpenStageDoc && item.artifactDocId ? (
        <div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-evidence-action="open-doc"
            data-evidence-id={item.artifactDocId}
            onClick={() => onOpenStageDoc(item.artifactDocId)}
          >
            {DOCS_COPY.evidenceOpenDoc}
          </Button>
        </div>
      ) : null}
    </li>
  );

  const timelineFailed = timeline.isError || issueDetail.isError;
  const timelinePending = timeline.isLoading || issueDetail.isLoading;
  const timelineErrorText = errorText(timeline.error ?? issueDetail.error);

  return (
    <div ref={rootRef} data-evidence-panel className="grid min-w-0 gap-3">
      <div>
        <h3 className="text-label font-semibold">{DOCS_COPY.evidenceTitle}</h3>
        <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.evidenceHint}</p>
      </div>

      {timelineFailed ? (
        <div
          role="alert"
          data-evidence-timeline-state="error"
          className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-caption text-destructive"
        >
          <p className="flex min-w-0 flex-1 items-start gap-1.5">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">
              {DOCS_COPY.evidenceTimelineFailed(timelineErrorText)}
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
        <p
          role="status"
          data-evidence-timeline-state="loading"
          className="flex items-center gap-1.5 rounded-md border border-dashed px-2.5 py-1.5 text-caption text-muted-foreground"
        >
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {DOCS_COPY.evidenceTimelineLoading}
        </p>
      ) : null}

      {notice ? (
        <p
          role="status"
          className="rounded-md border bg-muted/30 px-2.5 py-1.5 text-caption text-muted-foreground"
        >
          {notice}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-caption text-destructive"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      ) : null}
      {locateMissing && locate ? (
        <div
          data-evidence-locate-missing={locate.id}
          className="grid gap-1.5 rounded-md border border-dashed px-2.5 py-1.5 text-caption text-muted-foreground"
        >
          <p className="break-words">{DOCS_COPY.evidenceLocateMissing(locate.id)}</p>
          {onOpenKnowledge ? (
            <div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-evidence-action="open-library"
                data-evidence-id={locate.id}
                onClick={() => onOpenKnowledge(missingCategoryKey)}
              >
                {DOCS_COPY.evidenceLocateOpenLibrary}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <section aria-label={DOCS_COPY.evidenceGroupConfirmed} data-evidence-group="confirmed" className="grid gap-1.5">
        <h4 className="text-caption font-semibold text-foreground">
          {DOCS_COPY.evidenceGroupConfirmed}
        </h4>
        {view.confirmed.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.evidenceConfirmedEmpty}</p>
        ) : (
          <ul className="grid gap-2">
            {view.confirmed.map((item) => renderKnowledgeItem(item, "confirmed"))}
          </ul>
        )}
      </section>

      <section aria-label={DOCS_COPY.evidenceGroupPending} data-evidence-group="pending" className="grid gap-1.5">
        <h4 className="text-caption font-semibold text-foreground">
          {DOCS_COPY.evidenceGroupPending}
        </h4>
        {view.pending.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.evidencePendingEmpty}</p>
        ) : (
          <ul className="grid gap-2">
            {view.pending.map((item) => renderKnowledgeItem(item, "pending"))}
          </ul>
        )}
      </section>

      <section
        aria-label={DOCS_COPY.evidenceGroupOpenQuestions}
        data-evidence-group="openQuestions"
        className="grid gap-1.5"
      >
        <h4 className="text-caption font-semibold text-foreground">
          {DOCS_COPY.evidenceGroupOpenQuestions}
        </h4>
        {view.openQuestions.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.evidenceOqEmpty}</p>
        ) : (
          <ul className="grid gap-2">
            {view.openQuestions.map((item) => renderOqItem(item))}
          </ul>
        )}
      </section>

      <section aria-label={DOCS_COPY.evidenceGroupStale} data-evidence-group="stale" className="grid gap-1.5">
        <h4 className="text-caption font-semibold text-foreground">
          {DOCS_COPY.evidenceGroupStale}
        </h4>
        {view.stale.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DOCS_COPY.evidenceStaleEmpty}</p>
        ) : (
          <ul className="grid gap-2">
            {view.stale.map((item, index) => renderStaleItem(item, index))}
          </ul>
        )}
      </section>
    </div>
  );
}
