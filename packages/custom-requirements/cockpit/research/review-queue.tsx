"use client";

import { useEffect, useMemo, useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import type { ProjectKnowledgeBase } from "./model";
import {
  isBatchAcceptable,
  pendingProposals,
  proposalConfidence,
  proposalInExtractionBatch,
  formatExtractionTime,
  type ChangeProposal,
  type ExtractionBatchSummary,
  type ProposalProposed,
  type ReviewStore,
} from "./review-model";
import { EvidenceReferenceCard } from "./evidence-reference-card";
import {
  formatEvidenceRef,
  parseEvidenceRef,
  resolveEvidenceRef,
} from "./evidence-references";
import { ReviewDiff } from "./review-diff";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const inputClass =
  "min-h-8 w-full rounded-md border border-surface-border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

const confidenceClass: Record<string, string> = {
  高: "border-success/40 text-success",
  中: "border-surface-border text-muted-foreground",
  低: "border-warning/40 text-warning",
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
  historyOpen?: boolean;
  onToggleHistory?: () => void;
  /** Latest extraction batch to surface at the top of the queue and badge on matching cards. */
  currentBatch?: ExtractionBatchSummary | null;
  /** Optional jump from the batch strip back to the extracted material. */
  onOpenExtractMaterial?: (materialId: string) => void;
}

type CardMode = "view" | "modify" | "reject" | "conflict";

function ProposalCard({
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
}) {
  const [mode, setMode] = useState<CardMode>("view");
  const [reconfirmed, setReconfirmed] = useState(false);
  const [note, setNote] = useState("");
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
  const targetMissing = proposal.target.kind === "update" && !targetEntry;
  const isConflict = proposal.kind === "conflict";
  const confidence = proposalConfidence(proposal, store.candidates);
  const confidenceLabel =
    confidence === "高" ? copy.confidence.high : confidence === "中" ? copy.confidence.mid : copy.confidence.low;
  const alreadyMarked = Boolean((targetEntry?.conflict ?? "").trim());
  const targetLabel =
    proposal.target.kind === "update"
      ? copy.targetUpdate(proposal.target.entryId ?? "", targetEntry?.title ?? proposal.proposed.title)
      : copy.targetNew(categoryTitle, proposal.proposed.title);
  const materialCount = Math.max(
    1,
    new Set(proposal.sources.map((source) => source.materialId).filter(Boolean)).size,
  );
  const kindLabel = isConflict
    ? copy.kindConflict(materialCount)
    : proposal.target.kind === "new"
      ? copy.kindNew(materialCount)
      : materialCount > 1
        ? copy.kindMerge(materialCount)
        : copy.kindUpdate(materialCount);
  const reconfirmPending = proposal.requiresReconfirm && !reconfirmed;
  const conflictNote = note.trim();
  const canSubmitConflict = conflictNote.length > 0;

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
      aria-label={proposal.id}
      data-review-in-batch={inCurrentBatch ? "true" : undefined}
      className={cn(
        "grid min-w-0 gap-2 rounded-xl border border-surface-border bg-background p-3",
        inCurrentBatch && "border-primary/40 bg-primary/5",
      )}
    >
      <header className="flex min-w-0 flex-wrap items-center gap-1.5">
        {selectable ? (
          <Checkbox
            checked={selected}
            onCheckedChange={(value) => onSelect(value === true)}
            aria-label={copy.selectProposal(proposal.id)}
            data-review-select={proposal.id}
            disabled={busy}
          />
        ) : null}
        <Badge variant="outline" className="shrink-0">
          {categoryTitle}
        </Badge>
        <Badge variant="outline" data-review-kind-label className="shrink-0 text-muted-foreground">
          {kindLabel}
        </Badge>
        {inCurrentBatch ? (
          <Badge variant="outline" data-review-batch-badge className="shrink-0 border-primary/40 text-primary">
            {copy.currentBatchBadge}
          </Badge>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-label font-medium text-foreground">{targetLabel}</span>
        <span data-review-status className="shrink-0 text-caption text-muted-foreground">
          {copy.statusPending}
        </span>
        <span className="shrink-0 font-mono text-caption text-muted-foreground">{proposal.id}</span>
        <Badge
          variant="outline"
          data-review-confidence={confidence}
          className={cn("shrink-0", confidenceClass[confidence])}
        >
          {confidenceLabel}
        </Badge>
        {proposal.requiresReconfirm ? (
          <Badge variant="outline" data-review-reconfirm className="shrink-0 border-warning/40 text-warning">
            {copy.reconfirmTitle}
          </Badge>
        ) : null}
      </header>

      {targetMissing ? (
        <p role="alert" className="text-caption text-destructive" data-review-target-missing>
          {copy.targetMissing}
        </p>
      ) : null}

      {proposal.sources.length > 0 ? (
        <section className="grid min-w-0 gap-1" aria-label={copy.sourcesTitle}>
          <h4 className="text-caption font-medium text-muted-foreground">{copy.sourcesTitle}</h4>
          <ul className="grid min-w-0 gap-1.5">
            {proposal.sources.map((source) => (
              <li key={source.materialId} data-review-source={source.materialId} className="grid min-w-0 gap-1">
                <span className="font-mono text-caption text-muted-foreground">
                  {copy.sourceMaterial(source.materialId)}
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
            ))}
          </ul>
        </section>
      ) : null}

      {isConflict && proposal.conflict ? (
        <section
          data-review-conflict
          className="grid min-w-0 gap-1 rounded-md border border-warning/40 bg-warning/10 p-2 text-caption"
        >
          <span className="font-medium text-foreground">{RESEARCH_COPY.review.arbitrateReason}</span>
          <span className="min-w-0 break-words text-foreground">{proposal.conflict.reason}</span>
          <span className="text-caption text-muted-foreground">{copy.conflictNoWriteHint}</span>
        </section>
      ) : (
        <ReviewDiff diff={proposal.diff} onLocate={onLocate} />
      )}

      {mode === "modify" ? (
        <section className="grid min-w-0 gap-1.5 rounded-lg border border-surface-border bg-surface p-2">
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
              rows={3}
              onChange={(event) => setContent(event.target.value)}
              className={cn(inputClass, "resize-y")}
              data-review-edit="content"
            />
          </label>
          <label className="grid gap-1 text-caption">
            <span className="font-medium text-foreground">{copy.modifyKeyPoints}</span>
            <textarea
              value={keyPoints}
              rows={3}
              onChange={(event) => setKeyPoints(event.target.value)}
              className={cn(inputClass, "resize-y")}
              data-review-edit="keyPoints"
            />
          </label>
          <label className="grid gap-1 text-caption">
            <span className="font-medium text-foreground">{copy.modifyDetails}</span>
            <textarea
              value={details}
              rows={3}
              onChange={(event) => setDetails(event.target.value)}
              className={cn(inputClass, "resize-y")}
              data-review-edit="details"
            />
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              disabled={busy || !title.trim() || !content.trim() || (proposal.requiresReconfirm && !reconfirmed)}
              onClick={submitModify}
            >
              {copy.saveModified}
            </Button>
            <Button type="button" size="xs" variant="outline" onClick={() => setMode("view")}>
              {copy.cancel}
            </Button>
          </div>
        </section>
      ) : null}

      {mode === "reject" ? (
        <section className="grid min-w-0 gap-1.5 rounded-lg border border-surface-border bg-surface p-2">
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
              {copy.reject}
            </Button>
            <Button type="button" size="xs" variant="outline" onClick={() => setMode("view")}>
              {copy.cancel}
            </Button>
          </div>
        </section>
      ) : null}

      {mode === "conflict" ? (
        <section className="grid min-w-0 gap-1.5 rounded-lg border border-surface-border bg-surface p-2">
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
            <Button type="button" size="xs" variant="outline" onClick={() => setMode("view")}>
              {copy.cancel}
            </Button>
          </div>
        </section>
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

      <footer className="flex min-w-0 flex-wrap items-center gap-1.5">
        {isConflict ? (
          <Button type="button" size="sm" disabled={busy} onClick={onOpenConflict} data-review-action="arbitrate">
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
              variant="outline"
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
          variant="outline"
          disabled={busy}
          onClick={() => {
            setNote("");
            setMode(mode === "reject" ? "view" : "reject");
          }}
          data-review-action="reject"
        >
          {copy.reject}
        </Button>
        {!isConflict ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || targetMissing || alreadyMarked}
            onClick={() => {
              setNote("");
              setMode(mode === "conflict" ? "view" : "conflict");
            }}
            data-review-action="mark-conflict"
          >
            {copy.markConflict}
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || targetMissing || alreadyMarked}
            onClick={() => {
              setNote("");
              setMode(mode === "conflict" ? "view" : "conflict");
            }}
            data-review-action="mark-conflict"
          >
            {copy.markConflict}
          </Button>
        )}
      </footer>
    </article>
  );
}

/**
 * Review queue: one card per pending change proposal (update / new page /
 * conflict), with multi-source quotes, the line-level diff and the four human
 * decisions. Only proposals that are not conflicts, not low confidence and
 * traceable to a paragraph can be accepted in bulk.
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
  historyOpen,
  onToggleHistory,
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
  const materialNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const material of catalog.materials) {
      map.set(material.materialId.trim().toUpperCase(), material.name || material.docTitle || material.materialId);
    }
    return map;
  }, [catalog.materials]);
  const sourceSummary =
    sourceMaterialIds.length === 1
      ? copy.queueSourceSingle(materialNameById.get(sourceMaterialIds[0]!) ?? sourceMaterialIds[0]!, pending.length)
      : sourceMaterialIds.length > 1
        ? copy.queueSourceMulti(sourceMaterialIds.length, pending.length)
        : "";
  const selectableIds = useMemo(
    () =>
      pending
        .filter((proposal) => isBatchAcceptable(proposal, store.candidates))
        .map((proposal) => proposal.id),
    [pending, store.candidates],
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const activeSelected = Array.from(selected).filter((id) => selectableIds.includes(id));
  const allSelected = selectableIds.length > 0 && activeSelected.length === selectableIds.length;

  return (
    <section
      data-review-queue
      aria-label={copy.queueTitle}
      data-review-actor={actor}
      className="grid min-w-0 content-start gap-2"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className="text-title-sm font-semibold text-foreground">{copy.queueTitle}</h3>
        {sourceSummary ? (
          <span data-review-source className="text-caption text-muted-foreground">
            · {sourceSummary}
          </span>
        ) : null}
        <span data-review-summary className="text-caption text-muted-foreground">
          {copy.queueSummary(pending.length, conflictCount)}
        </span>
        {onSaveContinue ? (
          <Button type="button" size="xs" variant="outline" onClick={onSaveContinue} data-review-save-continue>
            {copy.saveContinue}
          </Button>
        ) : null}
        {onToggleHistory ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-expanded={Boolean(historyOpen)}
            onClick={onToggleHistory}
            className="ml-auto"
          >
            {historyOpen ? copy.historyHide : copy.historyShow}
          </Button>
        ) : null}
      </header>
      <p data-review-description className="text-caption text-muted-foreground">
        {copy.queueDescription}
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

      {visiblePending.length === 0 ? (
        <p data-review-empty className="rounded-xl border border-dashed border-surface-border p-6 text-center text-body text-muted-foreground">
          {copy.queueEmpty}
        </p>
      ) : (
        <>
          <div
            role="group"
            aria-label={copy.batchAccept(activeSelected.length)}
            className="flex min-w-0 flex-wrap items-center gap-2"
          >
            <label className="flex items-center gap-1.5 text-caption text-foreground">
              <Checkbox
                checked={allSelected}
                onCheckedChange={(value) => setSelected(value === true ? new Set(selectableIds) : new Set())}
                aria-label={copy.selectAll}
                data-review-select-all
                disabled={busy || selectableIds.length === 0}
              />
              {copy.selectAll}
            </label>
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
          </div>
          <ul className="grid min-w-0 gap-2">
            {visiblePending.map((proposal) => (
              <li key={proposal.id} className="min-w-0">
                <ProposalCard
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
                />
              </li>
            ))}
          </ul>
        </>
      )}
      {processed.length > 0 ? (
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
      ) : null}
    </section>
  );
}
