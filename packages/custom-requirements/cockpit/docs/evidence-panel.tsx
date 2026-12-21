"use client";

import { useEffect, useMemo, useRef } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { docDetailOptions } from "@multica/core/docs";
import { issueDetailOptions, issueTimelineOptions } from "@multica/core/issues";
import { AlertCircle, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { analysisArtifacts } from "../../lifecycle";
import { readRootMarkers } from "../../dispatch/markers";
import type { WorkbenchRequirement } from "../workbench-model";
import { buildAnalysisPackage, type AnalysisDisposition } from "./analysis-model";
import { DOCS_COPY } from "./copy";
import {
  buildEvidenceView,
  evidenceAgentQuestion,
  type EvidenceKnowledgeItem,
  type EvidenceOqItem,
} from "./evidence-model";
import {
  categoryForEntry,
  stageDocForRequirement,
  stageDocsForCategory,
  type AnalysisArtifactKind,
  type DocsCatalog,
} from "./model";
import {
  detectStaleArtifacts,
  staleReviewMessage,
  type ReviewDocSnapshot,
  type ReviewStaleRef,
} from "./review-model";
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
  onOpenResearch?: (
    kind: "knowledge" | "oq",
    entryId: string,
    categoryKey: string | null,
  ) => void;
  onAskAgent: (prompt: string) => void;
  locate?: EvidenceLocateRequest | null;
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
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
  onOpenResearch,
  onAskAgent,
  locate,
}: EvidencePanelProps) {
  const issueId = requirement.issueId ?? requirement.id;
  const timeline = useQuery(issueTimelineOptions(issueId));
  const issueDetail = useQuery({
    ...issueDetailOptions(wsId, issueId),
    enabled: Boolean(wsId && issueId),
  });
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

  const rootRef = useRef<HTMLDivElement | null>(null);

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
    const categoryKey = item.categoryKey ?? categoryForEntry(catalog, item.id)?.key ?? null;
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
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-evidence-action="ask-agent"
              data-evidence-id={item.id}
              onClick={() => onAskAgent(evidenceAgentQuestion(item, requirement.id))}
            >
              {DOCS_COPY.evidenceAskAgent}
            </Button>
          ) : null}
          {categoryKey && onOpenKnowledge ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-evidence-action="open"
              data-evidence-id={item.id}
              onClick={() => onOpenKnowledge(categoryKey)}
            >
              {DOCS_COPY.evidenceOpenEntry}
            </Button>
          ) : null}
          {onOpenResearch ? (
            <Button
              type="button"
              size="xs"
              data-evidence-action="open-research"
              data-evidence-id={item.id}
              onClick={() => onOpenResearch("knowledge", item.id, categoryKey)}
            >
              {DOCS_COPY.evidenceOpenResearch}
            </Button>
          ) : null}
        </div>
      </li>
    );
  };

  const renderOqItem = (item: EvidenceOqItem) => {
    const located = isLocated(locate, "oq", item.id);
    const categoryKey = item.categoryKey ?? categoryForEntry(catalog, item.id)?.key ?? null;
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
          {categoryKey && onOpenKnowledge ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-evidence-action="open"
              data-evidence-id={item.id}
              onClick={() => onOpenKnowledge(categoryKey)}
            >
              {DOCS_COPY.evidenceOpenEntry}
            </Button>
          ) : null}
          {onOpenResearch ? (
            <Button
              type="button"
              size="xs"
              data-evidence-action="open-research"
              data-evidence-id={item.id}
              onClick={() => onOpenResearch("oq", item.id, categoryKey)}
            >
              {DOCS_COPY.evidenceOpenResearch}
            </Button>
          ) : null}
        </div>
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
              onRefreshCatalog();
              onChanged();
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

      {locateMissing && locate ? (
        <div
          data-evidence-locate-missing={locate.id}
          className="grid gap-1.5 rounded-md border border-dashed px-2.5 py-1.5 text-caption text-muted-foreground"
        >
          <p className="break-words">{DOCS_COPY.evidenceLocateMissing(locate.id)}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            {onOpenKnowledge ? (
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
            ) : null}
            {onOpenResearch ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-evidence-action="open-research"
                data-evidence-id={locate.id}
                onClick={() => onOpenResearch(locate.kind, locate.id, missingCategoryKey)}
              >
                {DOCS_COPY.evidenceOpenResearch}
              </Button>
            ) : null}
          </div>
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
