"use client";

import { useEffect, useMemo, useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import type { ProjectKnowledgeBase } from "./model";
import {
  DIFF_FIELD_LABELS,
  isBatchAcceptable,
  pendingProposals,
  proposalConfidence,
  proposalInExtractionBatch,
  formatExtractionTime,
  type ChangeProposal,
  type ExtractionBatchSummary,
  type ProposalProposed,
  type ReviewConfidence,
  type ReviewStore,
} from "./review-model";
import { EvidenceReferenceCard } from "./evidence-reference-card";
import {
  formatEvidenceRef,
  parseEvidenceRef,
  resolveEvidenceRef,
} from "./evidence-references";
import { ReviewDiff } from "./review-diff";
import { ReviewHistory } from "./review-history";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const inputClass =
  "min-h-8 w-full rounded-md border border-surface-border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

const confidenceDotClass: Record<string, string> = {
  高: "border-success bg-success",
  中: "border-surface-border bg-muted-foreground/40",
  低: "border-warning bg-warning",
};

export interface ReviewQueueProps {
  store: ReviewStore;
  catalog: ProjectKnowledgeBase;
  actor: string;
  busy?: boolean;
  onAccept(proposalId: string, confirmOverwrite?: boolean): void;
  onModifyAccept(proposalId: string, edited: ProposalProposed, confirmOverwrite?: boolean): void;
  onReject(proposalId: string, note: string): void;
  onMarkConflict(proposalId: string, note: string): void;
  onOpenConflict(proposalId: string): void;
  onLocate(ref: string): void;
  onBatchAccept(proposalIds: string[]): void;
  onSaveContinue?: () => void;
  /** Compatibility only: queue tabs are authoritative; the shell no longer toggles history. */
  historyOpen?: boolean;
  /** Compatibility only: queue tabs are authoritative; the shell no longer toggles history. */
  onToggleHistory?: () => void;
  /** Navigate from a review history record to a knowledge page. */
  onLocateEntry?: (entryId: string) => void;
  /** Optional jump from the empty state to the materials zone. */
  onGoMaterials?: () => void;
  /** Latest extraction batch to surface at the top of the queue and badge on matching cards. */
  currentBatch?: ExtractionBatchSummary | null;
  /** Optional jump from the batch strip back to the extracted material. */
  onOpenExtractMaterial?: (materialId: string) => void;
}

type CardMode = "view" | "modify" | "reject" | "conflict";
type ReviewTab = "pending" | "processed" | "history";

export interface ProposalSummaryContext {
  confidence: ReviewConfidence;
  targetMissing: boolean;
  alreadyMarked: boolean;
  materialCount: number;
}

function materialCountOf(proposal: ChangeProposal): number {
  return Math.max(1, new Set(proposal.sources.map((source) => source.materialId).filter(Boolean)).size);
}

function hasTraceableEvidence(proposal: ChangeProposal): boolean {
  const fromQuotes = proposal.sources.some((source) =>
    source.quotes.some((quote) => Boolean(quote.evidenceRef.trim())),
  );
  if (fromQuotes) return true;
  return proposal.diff.added.some((line) => line.evidenceRefs.length > 0);
}

function truncateSummary(text: string, max = 48): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > max ? `${singleLine.slice(0, max)}…` : singleLine;
}

/** One-line change summary shown on the compact queue row. */
export function proposalSummary(
  proposal: ChangeProposal,
  ctx: ProposalSummaryContext,
): string {
  const copy = RESEARCH_COPY.review;
  if (ctx.targetMissing) return copy.targetMissing;
  if (proposal.kind === "conflict") {
    return proposal.conflict?.reason
      ? truncateSummary(proposal.conflict.reason, 40)
      : copy.summaryConflict;
  }
  if (ctx.alreadyMarked) return copy.summaryAlreadyMarked;
  if (proposal.requiresReconfirm) return copy.summaryReconfirm;
  if (ctx.confidence === "低") return copy.lowConfidenceWarning;
  if (!hasTraceableEvidence(proposal)) return copy.summaryUnresolved;
  const added = proposal.diff.added;
  if (added.length === 0) return copy.diffEmpty;
  const primary = added.find((line) => line.field === "content") ?? added[0]!;
  const label = DIFF_FIELD_LABELS[primary.field];
  const text = truncateSummary(primary.text);
  return added.length > 1
    ? copy.summaryMore(label, added.length, text)
    : copy.summaryPrimary(label, text);
}

/** Whether an update proposal points at a page that no longer exists in the catalog. */
export function proposalTargetMissing(
  proposal: ChangeProposal,
  catalog: ProjectKnowledgeBase,
): boolean {
  if (proposal.target.kind !== "update") return false;
  const entryId = (proposal.target.entryId ?? "").trim().toUpperCase();
  if (!entryId) return false;
  return !catalog.knowledge.some((category) =>
    category.entries.some((entry) => entry.id.trim().toUpperCase() === entryId),
  );
}

/** Batch acceptance rule: same as `isBatchAcceptable`, plus UI-level missing-target exclusion. */
export function queueBatchAcceptable(
  proposal: ChangeProposal,
  candidates: ReviewStore["candidates"],
  catalog: ProjectKnowledgeBase,
): boolean {
  if (!isBatchAcceptable(proposal, candidates)) return false;
  return !proposalTargetMissing(proposal, catalog);
}

function isAlreadyMarked(proposal: ChangeProposal, catalog: ProjectKnowledgeBase): boolean {
  if (proposal.target.kind !== "update" || !proposal.target.entryId) return false;
  const entryId = proposal.target.entryId.trim().toUpperCase();
  const entry = catalog.knowledge
    .flatMap((category) => category.entries)
    .find((item) => item.id.trim().toUpperCase() === entryId);
  return Boolean((entry?.conflict ?? "").trim());
}

function ProposalRow({
  proposal,
  store,
  catalog,
  busy,
  selected,
  selectable,
  onSelect,
  onAccept,
  onModifyAccept,
  onReject,
  onMarkConflict,
  onOpenConflict,
  onLocate,
  inCurrentBatch,
  expanded,
  onToggleExpand,
}: {
  proposal: ChangeProposal;
  store: ReviewStore;
  catalog: ProjectKnowledgeBase;
  busy?: boolean;
  selected: boolean;
  selectable: boolean;
  onSelect: (checked: boolean) => void;
  onAccept: (confirmOverwrite?: boolean) => void;
  onModifyAccept: (edited: ProposalProposed, confirmOverwrite?: boolean) => void;
  onReject: (note: string) => void;
  onMarkConflict: (note: string) => void;
  onOpenConflict: () => void;
  onLocate: (ref: string) => void;
  inCurrentBatch?: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
}) {
  const [mode, setMode] = useState<CardMode>("view");
  const [reconfirmed, setReconfirmed] = useState(false);
  const [note, setNote] = useState("");
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [title, setTitle] = useState(proposal.proposed.title);
  const [content, setContent] = useState(proposal.proposed.content);
  const [keyPoints, setKeyPoints] = useState(proposal.proposed.keyPoints.join("\n"));
  const [details, setDetails] = useState(proposal.proposed.details);
  const copy = RESEARCH_COPY.review;
  const category = catalog.knowledge.find((item) => item.key === proposal.target.categoryKey);
  const categoryTitle = category?.title ?? proposal.target.categoryKey;
  const targetEntry = proposal.target.entryId
    ? catalog.knowledge
        .flatMap((item) => item.entries)
        .find((entry) => entry.id.toUpperCase() === (proposal.target.entryId ?? "").toUpperCase())
    : undefined;
  const targetMissing = proposalTargetMissing(proposal, catalog);
  const isConflict = proposal.kind === "conflict";
  const confidence = proposalConfidence(proposal, store.candidates);
  const confidenceLabel =
    confidence === "高" ? copy.confidence.high : confidence === "中" ? copy.confidence.mid : copy.confidence.low;
  const alreadyMarked = isAlreadyMarked(proposal, catalog);
  const targetLabel =
    proposal.target.kind === "update"
      ? copy.targetUpdate(proposal.target.entryId ?? "", targetEntry?.title ?? proposal.proposed.title)
      : copy.targetNew(categoryTitle, proposal.proposed.title);
  const materialCount = materialCountOf(proposal);
  const kindLabel = isConflict
    ? copy.kindConflict(materialCount)
    : proposal.target.kind === "new"
      ? copy.kindNew(materialCount)
      : materialCount > 1
        ? copy.kindMerge(materialCount)
        : copy.kindUpdate(materialCount);
  const kindShort = isConflict
    ? copy.kindShort.conflict
    : proposal.target.kind === "new"
      ? copy.kindShort.new
      : copy.kindShort.update;
  const reconfirmPending = proposal.requiresReconfirm && !reconfirmed;
  const conflictNote = note.trim();
  const canSubmitConflict = conflictNote.length > 0;
  const summary = proposalSummary(proposal, {
    confidence,
    targetMissing,
    alreadyMarked,
    materialCount,
  });
  const materialNameById = new Map<string, string>();
  for (const material of catalog.materials) {
    const id = (material.materialId ?? "").trim().toUpperCase();
    if (id) materialNameById.set(id, material.name || material.docTitle || material.materialId);
  }
  const sourceMaterialIds: string[] = [];
  for (const source of proposal.sources) {
    const id = source.materialId.trim().toUpperCase();
    if (id && !sourceMaterialIds.includes(id)) sourceMaterialIds.push(id);
  }
  const materialNames = sourceMaterialIds.map((id) => materialNameById.get(id) ?? id);
  const quoteCount = proposal.sources.reduce((total, source) => total + source.quotes.length, 0);
  const blockedReason = selectable
    ? undefined
    : isConflict
      ? copy.selectBlockedConflict
      : targetMissing
        ? copy.selectBlockedTargetMissing
        : proposal.requiresReconfirm
          ? copy.selectBlockedReconfirm
          : confidence === "低"
            ? copy.selectBlockedLowConfidence
            : !hasTraceableEvidence(proposal)
              ? copy.selectBlockedUntraceable
              : copy.batchHint;

  const submitModify = () => {
    if (proposal.requiresReconfirm && !reconfirmed) return;
    const points = keyPoints
      .split("\n")
      .map((item) => item.trim())
      .filter(Boolean);
    const edited: ProposalProposed = {
      ...proposal.proposed,
      title: title.trim(),
      content: content.trim(),
      keyPoints: points,
      details: details.trim(),
    };
    if (proposal.requiresReconfirm) onModifyAccept(edited, true);
    else onModifyAccept(edited);
    setMode("view");
  };

  return (
    <article
      data-review-card={proposal.id}
      data-review-kind={proposal.kind}
      data-review-expanded={expanded ? "true" : "false"}
      aria-label={proposal.id}
      data-review-in-batch={inCurrentBatch ? "true" : undefined}
      className={cn(
        "min-w-0 rounded-xl border border-surface-border bg-background",
        inCurrentBatch && "border-primary/40 bg-primary/5",
        expanded && "bg-background",
      )}
    >
      <div className="flex min-w-0 items-start gap-2 p-2.5">
        <Checkbox
          checked={selected}
          onCheckedChange={(value) => onSelect(value === true)}
          aria-label={copy.selectProposal(proposal.id)}
          data-review-select={proposal.id}
          disabled={busy || !selectable}
          title={blockedReason}
          className="mt-0.5"
        />
        <button
          type="button"
          data-review-expand
          aria-expanded={expanded}
          aria-label={`${expanded ? copy.collapse : copy.expand} ${proposal.id}`}
          onClick={onToggleExpand}
          className={cn(
            "flex min-w-0 flex-1 items-start gap-2 rounded-md text-left",
            focusRing,
          )}
        >
          <Badge
            variant="outline"
            data-review-kind-label
            className={cn(
              "shrink-0",
              isConflict && "border-warning/40 text-warning",
              !isConflict && proposal.target.kind === "new" && "border-primary/40 text-primary",
              !isConflict && proposal.target.kind === "update" && "text-muted-foreground",
            )}
          >
            {kindShort}
          </Badge>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="min-w-0 truncate text-label font-medium text-foreground">
                {targetLabel}
              </span>
              {inCurrentBatch ? (
                <Badge
                  variant="outline"
                  data-review-batch-badge
                  className="shrink-0 border-primary/40 text-primary"
                >
                  {copy.currentBatchBadge}
                </Badge>
              ) : null}
            </span>
            <span className="min-w-0 truncate text-caption text-muted-foreground">{summary}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5 pt-0.5">
            <span
              data-review-confidence={confidence}
              title={confidenceLabel}
              aria-label={confidenceLabel}
              className={cn(
                "inline-block h-2 w-2 shrink-0 rounded-full border",
                confidenceDotClass[confidence],
              )}
            />
            <span className="whitespace-nowrap text-caption text-muted-foreground">
              {copy.materialCount(materialCount)}
            </span>
            <span
              aria-hidden="true"
              className={cn(
                "text-caption text-muted-foreground transition-transform",
                expanded && "rotate-180",
              )}
            >
              {"▾"}
            </span>
          </span>
        </button>
      </div>

      {expanded ? (
        <div data-review-detail className="grid min-w-0 gap-2.5 border-t border-surface-border px-2.5 py-2.5">
          {isConflict && proposal.conflict ? (
            <section
              data-review-conflict
              className="grid min-w-0 gap-1 rounded-md border border-warning/40 bg-warning/10 p-2 text-caption"
            >
              <span className="font-medium text-foreground">{copy.arbitrateReason}</span>
              <span className="min-w-0 break-words text-foreground">{proposal.conflict.reason}</span>
              <span className="text-caption text-muted-foreground">{copy.conflictNoWriteHint}</span>
            </section>
          ) : (
            <section className="grid min-w-0 gap-1">
              <h4 className="text-caption font-medium text-muted-foreground">{copy.changeTitle}</h4>
              <ReviewDiff diff={proposal.diff} onLocate={onLocate} removedDefaultOpen={false} />
            </section>
          )}

          {proposal.sources.length > 0 ? (
            <section className="grid min-w-0 gap-1.5">
              <button
                type="button"
                data-review-evidence-toggle
                aria-expanded={evidenceOpen}
                onClick={() => setEvidenceOpen((value) => !value)}
                className={cn(
                  "flex min-w-0 items-start gap-2 rounded-md text-left",
                  focusRing,
                )}
              >
                <span className="min-w-0 flex-1 break-words text-caption text-muted-foreground">
                  {copy.evidenceSummary(materialCount, materialNames.join("、"))}
                </span>
                <span className="shrink-0 text-caption text-primary">
                  {evidenceOpen ? copy.evidenceCollapse : copy.evidenceToggle(quoteCount)}
                </span>
              </button>
              {evidenceOpen ? (
                <ul className="grid min-w-0 gap-1.5">
                  {proposal.sources.map((source) => {
                    const sourceName =
                      materialNameById.get(source.materialId.trim().toUpperCase()) ?? source.materialId;
                    return (
                      <li
                        key={source.materialId}
                        data-review-source={source.materialId}
                        className="grid min-w-0 gap-1"
                      >
                        <span className="min-w-0 break-words text-caption text-muted-foreground">
                          {sourceName}
                        </span>
                        {source.quotes.length === 0 ? (
                          <span className="text-caption text-muted-foreground">{copy.sourceNoQuote}</span>
                        ) : (
                          source.quotes.map((quote, index) => {
                            const ref = quote.evidenceRef ? parseEvidenceRef(quote.evidenceRef) : null;
                            const resolved = ref ? resolveEvidenceRef(catalog, ref) : null;
                            if (ref && resolved) {
                              return (
                                <EvidenceReferenceCard
                                  key={`${quote.evidenceRef}-${index}`}
                                  evidence={resolved}
                                  reviewLocate={formatEvidenceRef(ref)}
                                  onOpen={(next) => onLocate(formatEvidenceRef(next))}
                                />
                              );
                            }
                            return (
                              <div
                                key={`${quote.evidenceRef}-${index}`}
                                className="flex min-w-0 flex-wrap items-start gap-1.5 rounded-md border border-surface-border bg-surface px-2 py-1.5"
                              >
                                <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-caption text-foreground">
                                  {quote.quote || copy.sourceNoQuote}
                                </p>
                                {quote.evidenceRef ? (
                                  <button
                                    type="button"
                                    data-review-locate={quote.evidenceRef}
                                    aria-label={copy.locateRef(quote.evidenceRef)}
                                    onClick={() => onLocate(quote.evidenceRef)}
                                    className={cn(
                                      "shrink-0 rounded-sm font-mono text-caption text-primary underline underline-offset-2",
                                      focusRing,
                                    )}
                                  >
                                    {copy.locate}
                                  </button>
                                ) : (
                                  <span data-review-unresolved className="shrink-0 text-caption text-warning">
                                    {copy.unresolvedRef}
                                  </span>
                                )}
                              </div>
                            );
                          })
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </section>
          ) : null}

          <div
            data-review-metadata
            className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-micro text-muted-foreground"
          >
            <span>{`${copy.metadataLabels.category}：${categoryTitle}`}</span>
            <span aria-hidden="true">·</span>
            <span>{`${copy.metadataLabels.kind}：${kindLabel}`}</span>
            <span aria-hidden="true">·</span>
            <span>{`${copy.metadataLabels.confidence}：${copy.confidenceShort[confidence] ?? confidence}`}</span>
            <span aria-hidden="true">·</span>
            <span>
              {`${copy.metadataLabels.target}：${
                proposal.target.kind === "update"
                  ? copy.metaTargetUpdate(proposal.target.entryId ?? "")
                  : copy.metaTargetNew(categoryTitle)
              }`}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">{`${copy.metadataLabels.id}：${proposal.id}`}</span>
            {proposal.requiresReconfirm ? (
              <span data-review-reconfirm className="text-warning">
                · {copy.reconfirmBadge}
              </span>
            ) : null}
            {confidence === "低" ? (
              <span className="text-warning">· {copy.lowConfidenceWarning}</span>
            ) : null}
            {!hasTraceableEvidence(proposal) ? (
              <span className="text-warning">· {copy.unresolvedWarning}</span>
            ) : null}
          </div>

          {targetMissing ? (
            <p role="alert" className="text-caption text-destructive" data-review-target-missing>
              {copy.targetMissing}
            </p>
          ) : null}

          {proposal.requiresReconfirm && mode !== "reject" && mode !== "conflict" ? (
            <label
              data-review-reconfirm-box
              className="flex min-w-0 items-start gap-1.5 rounded-md border border-warning/40 bg-warning/10 px-2 py-1.5 text-caption text-foreground"
            >
              <Checkbox
                checked={reconfirmed}
                onCheckedChange={(value) => setReconfirmed(value === true)}
                aria-label={copy.reconfirmConfirm}
                data-review-reconfirm-check
                disabled={busy}
              />
              <span className="min-w-0 break-words">{copy.reconfirmTitle}</span>
            </label>
          ) : null}

          {mode === "modify" ? (
            <section className="grid min-w-0 gap-2 rounded-lg border border-primary/30 bg-surface p-2.5">
              <h4 className="text-caption font-medium text-foreground">{copy.modifyPanelTitle}</h4>
              <div className="grid min-w-0 gap-2">
                <label className="grid gap-1 text-caption">
                  <span className="font-medium text-foreground">{copy.modifyTitle}</span>
                  <input
                    type="text"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    className={inputClass}
                    data-review-edit="title"
                  />
                </label>
                <label className="grid gap-1 text-caption">
                  <span className="font-medium text-foreground">{copy.modifyContent}</span>
                  <textarea
                    value={content}
                    rows={2}
                    onChange={(event) => setContent(event.target.value)}
                    className={cn(inputClass, "resize-y")}
                    data-review-edit="content"
                  />
                </label>
                <label className="grid gap-1 text-caption">
                  <span className="font-medium text-foreground">{copy.modifyKeyPoints}</span>
                  <textarea
                    value={keyPoints}
                    rows={2}
                    onChange={(event) => setKeyPoints(event.target.value)}
                    className={cn(inputClass, "resize-y")}
                    data-review-edit="keyPoints"
                  />
                </label>
                <label className="grid gap-1 text-caption">
                  <span className="font-medium text-foreground">{copy.modifyDetails}</span>
                  <textarea
                    value={details}
                    rows={2}
                    onChange={(event) => setDetails(event.target.value)}
                    className={cn(inputClass, "resize-y")}
                    data-review-edit="details"
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  disabled={busy || !title.trim() || !content.trim() || (proposal.requiresReconfirm && !reconfirmed)}
                  onClick={submitModify}
                >
                  {copy.saveModified}
                </Button>
                <Button type="button" size="xs" variant="ghost" onClick={() => setMode("view")}>
                  {copy.cancel}
                </Button>
              </div>
            </section>
          ) : null}

          {mode === "reject" ? (
            <section className="grid min-w-0 gap-2 rounded-lg border border-surface-border bg-surface p-2.5">
              <h4 className="text-caption font-medium text-foreground">{copy.rejectPanelTitle}</h4>
              <label className="grid gap-1 text-caption">
                <span className="font-medium text-foreground">{copy.rejectNote}</span>
                <input
                  type="text"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  className={inputClass}
                  data-review-note="reject"
                />
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => {
                    onReject(note.trim());
                    setMode("view");
                    setNote("");
                  }}
                >
                  {copy.rejectConfirm}
                </Button>
                <Button type="button" size="xs" variant="ghost" onClick={() => setMode("view")}>
                  {copy.cancel}
                </Button>
              </div>
            </section>
          ) : null}

          {mode === "conflict" ? (
            <section className="grid min-w-0 gap-2 rounded-lg border border-surface-border bg-surface p-2.5">
              <h4 className="text-caption font-medium text-foreground">{copy.conflictPanelTitle}</h4>
              <label className="grid gap-1 text-caption">
                <span className="font-medium text-foreground">{copy.conflictNote}</span>
                <textarea
                  value={note}
                  rows={2}
                  placeholder={copy.conflictNotePlaceholder}
                  onChange={(event) => setNote(event.target.value)}
                  className={cn(inputClass, "resize-y")}
                  data-review-note="conflict"
                />
              </label>
              {!canSubmitConflict ? (
                <p className="text-caption text-muted-foreground">{copy.conflictNoteRequired}</p>
              ) : null}
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  disabled={busy || !canSubmitConflict}
                  onClick={() => {
                    onMarkConflict(conflictNote);
                    setMode("view");
                    setNote("");
                  }}
                >
                  {copy.markConflict}
                </Button>
                <Button type="button" size="xs" variant="ghost" onClick={() => setMode("view")}>
                  {copy.cancel}
                </Button>
              </div>
            </section>
          ) : null}

          <footer className="flex min-w-0 flex-wrap items-center gap-1.5">
            {isConflict ? (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={onOpenConflict}
                data-review-action="arbitrate"
              >
                {copy.goArbitrate}
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || targetMissing || reconfirmPending}
                  title={reconfirmPending ? copy.reconfirmBlocked : undefined}
                  onClick={() => {
                    if (reconfirmPending) return;
                    if (proposal.requiresReconfirm) onAccept(true);
                    else onAccept();
                  }}
                  data-review-action="accept"
                >
                  {copy.accept}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy || targetMissing}
                  onClick={() => setMode(mode === "modify" ? "view" : "modify")}
                  data-review-action="modify"
                >
                  {copy.modifyAccept}
                </Button>
              </>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setNote("");
                setMode(mode === "reject" ? "view" : "reject");
              }}
              data-review-action="reject"
            >
              {copy.reject}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy || targetMissing || alreadyMarked}
              onClick={() => {
                setNote("");
                setMode(mode === "conflict" ? "view" : "conflict");
              }}
              data-review-action="mark-conflict"
            >
              {copy.markConflict}
            </Button>
          </footer>
        </div>
      ) : null}
    </article>
  );
}

/**
 * Review queue: compact summary rows with a single-open accordion for the
 * pending change proposals (update / new page / conflict). Pending, processed
 * and history live in tabs; only proposals that are not conflicts, not low
 * confidence, not reconfirmed/untraceable and not missing targets can be
 * accepted in bulk.
 */
export function ReviewQueue({
  store,
  catalog,
  actor,
  busy,
  onAccept,
  onModifyAccept,
  onReject,
  onMarkConflict,
  onOpenConflict,
  onLocate,
  onBatchAccept,
  onSaveContinue,
  onLocateEntry,
  onGoMaterials,
  currentBatch,
  onOpenExtractMaterial,
}: ReviewQueueProps) {
  const copy = RESEARCH_COPY.review;
  const pending = useMemo(() => {
    const list = pendingProposals(store);
    if (!currentBatch) return list;
    const inBatch = list.filter((proposal) => proposalInExtractionBatch(proposal, currentBatch));
    const rest = list.filter((proposal) => !proposalInExtractionBatch(proposal, currentBatch));
    return [...inBatch, ...rest];
  }, [store, currentBatch]);
  const pendingInBatch = useMemo(
    () => (currentBatch ? pending.filter((proposal) => proposalInExtractionBatch(proposal, currentBatch)) : []),
    [pending, currentBatch],
  );
  const [batchOnly, setBatchOnly] = useState(false);
  useEffect(() => {
    setBatchOnly(false);
  }, [currentBatch?.id]);
  const visiblePending = batchOnly && currentBatch ? pendingInBatch : pending;
  const visibleIds = useMemo(() => visiblePending.map((proposal) => proposal.id), [visiblePending]);
  const [expandedId, setExpandedId] = useState<string | null>(() => visibleIds[0] ?? null);
  useEffect(() => {
    setExpandedId((previous) =>
      previous && visibleIds.includes(previous) ? previous : (visibleIds[0] ?? null),
    );
  }, [visibleIds]);
  const [tab, setTab] = useState<ReviewTab>("pending");
  const currentBatchName = currentBatch
    ? catalog.materials.find(
        (material) => material.materialId.trim().toUpperCase() === currentBatch.materialId,
      )?.name ||
      currentBatch.materialName ||
      currentBatch.materialId
    : "";
  const processed = useMemo(
    () => store.proposals.filter((item) => item.status !== "待审核").slice(-20).reverse(),
    [store.proposals],
  );
  const conflictCount = pending.filter((item) => item.kind === "conflict").length;
  const sourceMaterialIds = useMemo(() => {
    const ids = new Set<string>();
    for (const proposal of pending) {
      for (const source of proposal.sources) {
        if (source.materialId.trim()) ids.add(source.materialId.trim().toUpperCase());
      }
    }
    return Array.from(ids);
  }, [pending]);
  const selectableIds = useMemo(
    () =>
      pending
        .filter((proposal) => queueBatchAcceptable(proposal, store.candidates, catalog))
        .map((proposal) => proposal.id),
    [pending, store.candidates, catalog],
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const activeSelected = Array.from(selected).filter((id) => selectableIds.includes(id));
  const allSelected = selectableIds.length > 0 && activeSelected.length === selectableIds.length;
  const tabs: { id: ReviewTab; label: string; count: number }[] = [
    { id: "pending", label: copy.tabPending(pending.length), count: pending.length },
    { id: "processed", label: copy.tabProcessed(processed.length), count: processed.length },
    { id: "history", label: copy.tabHistory(store.records.length), count: store.records.length },
  ];

  return (
    <section
      data-review-queue
      aria-label={copy.queueTitle}
      data-review-actor={actor}
      className="grid min-w-0 content-start gap-2"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="text-title-sm font-semibold text-foreground">{copy.queueTitle}</h3>
        <span
          data-review-summary
          data-review-source
          className="min-w-0 break-words text-caption text-muted-foreground"
        >
          {copy.queueSummaryLine(sourceMaterialIds.length, pending.length, conflictCount)}
        </span>
        {onSaveContinue ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onSaveContinue}
            className="ml-auto"
            data-review-save-continue
          >
            {copy.saveContinue}
          </Button>
        ) : null}
      </header>
      <p data-review-description className="text-caption text-muted-foreground">
        {copy.queueDescriptionShort}
      </p>
      {currentBatch ? (
        <section
          data-review-current-batch={currentBatch.id}
          aria-label={copy.currentBatchTitle(currentBatchName)}
          className="grid min-w-0 gap-1.5 rounded-lg border border-primary/30 bg-primary/5 p-2.5"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="min-w-0 break-words text-label font-medium text-foreground">
              {copy.currentBatchTitle(currentBatchName)}
            </span>
            <span data-review-batch-time className="shrink-0 text-caption text-muted-foreground">
              {copy.currentBatchTime(formatExtractionTime(currentBatch.at))}
            </span>
            {onOpenExtractMaterial ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-review-batch-material
                onClick={() => onOpenExtractMaterial(currentBatch.materialId)}
              >
                {copy.currentBatchMaterial(currentBatch.materialId)}
              </Button>
            ) : null}
            {pendingInBatch.length > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-review-batch-filter
                aria-pressed={batchOnly}
                className="ml-auto"
                onClick={() => setBatchOnly((value) => !value)}
              >
                {batchOnly ? copy.currentBatchFilterOff : copy.currentBatchFilter(pendingInBatch.length)}
              </Button>
            ) : null}
          </div>
          <p data-review-batch-stats className="min-w-0 break-words text-caption text-muted-foreground">
            {copy.currentBatchStats(
              currentBatch.addedCandidates,
              currentBatch.addedProposals,
              currentBatch.skipped,
            )}
          </p>
          {currentBatch.outcome === "empty" ? (
            <p data-review-batch-empty className="text-caption text-muted-foreground">
              {copy.currentBatchEmpty}
            </p>
          ) : null}
        </section>
      ) : null}

      <div
        role="tablist"
        aria-label={copy.queueTitle}
        className="flex min-w-0 flex-wrap items-center gap-1 border-b border-surface-border"
      >
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            data-review-tab={item.id}
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={cn(
              "-mb-px shrink-0 rounded-t-md border-b-2 px-2.5 py-1.5 text-caption",
              tab === item.id
                ? "border-primary font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
              focusRing,
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div data-review-tab-panel={tab} className="grid min-w-0 content-start gap-2">
        {tab === "pending" ? (
          visiblePending.length === 0 ? (
            <div
              data-review-empty
              className="grid min-w-0 justify-items-center gap-1.5 rounded-xl border border-dashed border-surface-border p-6 text-center"
            >
              <p className="text-label font-medium text-foreground">{copy.emptyTitle}</p>
              <p className="text-body text-muted-foreground">{copy.queueEmpty}</p>
              {onGoMaterials ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={onGoMaterials}
                  data-review-go-materials
                >
                  {copy.emptyGoMaterials}
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              <div
                role="group"
                aria-label={copy.batchAccept(activeSelected.length)}
                className={cn(
                  "grid min-w-0 gap-1.5 rounded-lg border px-2.5 py-2",
                  activeSelected.length > 0
                    ? "border-primary/40 bg-primary/5"
                    : "border-surface-border bg-surface/60",
                )}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
                  <label className="flex items-center gap-1.5 text-caption text-foreground">
                    <Checkbox
                      checked={allSelected}
                      onCheckedChange={(value) =>
                        setSelected(value === true ? new Set(selectableIds) : new Set())
                      }
                      aria-label={copy.selectAll}
                      data-review-select-all
                      disabled={busy || selectableIds.length === 0}
                    />
                    {copy.selectAll}
                  </label>
                  <span
                    data-review-batch-selectable
                    className="text-caption text-muted-foreground"
                  >
                    {copy.batchSelectable(selectableIds.length)}
                  </span>
                  {activeSelected.length > 0 ? (
                    <span data-review-batch-selected className="text-caption text-primary">
                      {copy.batchSelected(activeSelected.length)}
                    </span>
                  ) : null}
                  <span className="ml-auto flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      disabled={busy || activeSelected.length === 0}
                      onClick={() => {
                        onBatchAccept(activeSelected);
                        setSelected(new Set());
                      }}
                      data-review-batch-accept
                    >
                      {copy.batchAccept(activeSelected.length)}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={busy || selectableIds.length === 0}
                      onClick={() => {
                        onBatchAccept(selectableIds);
                        setSelected(new Set());
                      }}
                      data-review-accept-all
                    >
                      {copy.acceptAll}
                    </Button>
                  </span>
                </div>
                <p className="min-w-0 break-words text-micro text-muted-foreground">
                  {copy.batchHint}
                </p>
              </div>
              <ul className="grid min-w-0 gap-1.5">
                {visiblePending.map((proposal) => (
                  <li key={proposal.id} className="min-w-0">
                    <ProposalRow
                      proposal={proposal}
                      store={store}
                      catalog={catalog}
                      busy={busy}
                      selected={selected.has(proposal.id)}
                      selectable={selectableIds.includes(proposal.id)}
                      onSelect={(checked) =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (checked) next.add(proposal.id);
                          else next.delete(proposal.id);
                          return next;
                        })
                      }
                      onAccept={(confirmOverwrite) =>
                        confirmOverwrite === undefined
                          ? onAccept(proposal.id)
                          : onAccept(proposal.id, confirmOverwrite)
                      }
                      onModifyAccept={(edited, confirmOverwrite) =>
                        confirmOverwrite === undefined
                          ? onModifyAccept(proposal.id, edited)
                          : onModifyAccept(proposal.id, edited, confirmOverwrite)
                      }
                      onReject={(value) => onReject(proposal.id, value)}
                      onMarkConflict={(value) => onMarkConflict(proposal.id, value)}
                      onOpenConflict={() => onOpenConflict(proposal.id)}
                      onLocate={onLocate}
                      inCurrentBatch={proposalInExtractionBatch(proposal, currentBatch)}
                      expanded={expandedId === proposal.id}
                      onToggleExpand={() =>
                        setExpandedId((previous) => (previous === proposal.id ? null : proposal.id))
                      }
                    />
                  </li>
                ))}
              </ul>
            </>
          )
        ) : null}

        {tab === "processed" ? (
          processed.length === 0 ? (
            <p data-review-processed-empty className="text-caption text-muted-foreground">
              {copy.processedEmpty}
            </p>
          ) : (
            <section
              data-review-processed
              aria-label={copy.processedTitle(processed.length)}
              className="grid min-w-0 gap-1.5"
            >
              <h4 className="text-caption font-medium text-muted-foreground">
                {copy.processedTitle(processed.length)}
              </h4>
              <ul className="grid min-w-0 gap-1">
                {processed.map((proposal) => (
                  <li
                    key={proposal.id}
                    data-review-processed-item={proposal.id}
                    data-review-processed-status={proposal.status}
                    className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-lg border border-surface-border bg-background px-2.5 py-1.5 text-caption"
                  >
                    <span className="font-mono text-muted-foreground">{proposal.id}</span>
                    <span className="min-w-0 flex-1 truncate text-foreground">
                      {proposal.target.kind === "update"
                        ? copy.targetUpdate(proposal.target.entryId ?? "", proposal.proposed.title)
                        : copy.targetNew(proposal.target.categoryKey, proposal.proposed.title)}
                    </span>
                    <Badge variant="outline" className="shrink-0">
                      {proposal.status}
                    </Badge>
                  </li>
                ))}
              </ul>
            </section>
          )
        ) : null}

        {tab === "history" ? (
          <ReviewHistory records={store.records} onLocate={onLocateEntry} />
        ) : null}
      </div>
    </section>
  );
}
