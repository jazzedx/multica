"use client";

import { useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import { EvidenceReferenceCard } from "./evidence-reference-card";
import {
  formatEvidenceRef,
  parseEvidenceRef,
  resolveEvidenceRef,
} from "./evidence-references";
import type { EntryChangeInfo, KnowledgeBaseEntry, ProjectKnowledgeBase } from "./model";
import { pageState } from "./knowledge-model";
import { KnowledgeStateBadge } from "./knowledge-page";
import {
  arbitrationOptions,
  type ArbitrationDecisionCode,
  type ChangeProposal,
  type ReviewRecord,
} from "./review-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const inputClass =
  "min-h-8 w-full rounded-md border border-surface-border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

export interface ConflictArbitrationProps {
  proposal: ChangeProposal | null;
  entry: KnowledgeBaseEntry | null;
  catalog?: ProjectKnowledgeBase;
  change?: EntryChangeInfo | null;
  actor: string;
  records: readonly ReviewRecord[];
  busy?: boolean;
  onArbitrate(input: { code: ArbitrationDecisionCode; note: string; branchText?: string }): void;
  onBack(): void;
  onLocate(ref: string): void;
}

function EvidenceRefList({
  refs,
  onLocate,
}: {
  refs: readonly string[];
  onLocate: (ref: string) => void;
}) {
  if (refs.length === 0) {
    return <span className="text-caption text-muted-foreground">{RESEARCH_COPY.knowledge.evidenceEmpty}</span>;
  }
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {refs.map((ref) => (
        <button
          key={ref}
          type="button"
          data-arbitrate-evidence-ref={ref}
          aria-label={RESEARCH_COPY.review.locateRef(ref)}
          onClick={() => onLocate(ref)}
          className={cn(
            "rounded-sm border border-surface-border bg-background px-1 font-mono text-micro text-primary hover:border-primary/40",
            focusRing,
          )}
        >
          {ref}
        </button>
      ))}
    </span>
  );
}

/**
 * Conflict arbitration: evidence A (the current page) and evidence B (the new
 * source) side by side, the four human decisions and the arbitration history.
 */
export function ConflictArbitration({
  proposal,
  entry,
  catalog,
  change,
  actor,
  records,
  busy,
  onArbitrate,
  onBack,
  onLocate,
}: ConflictArbitrationProps) {
  const copy = RESEARCH_COPY.review;
  const [code, setCode] = useState<ArbitrationDecisionCode>("keep_existing");
  const [note, setNote] = useState("");
  const [branchText, setBranchText] = useState("");

  if (!proposal || !entry) {
    return (
      <section data-conflict-arbitration data-conflict-arbitration-empty className="grid min-w-0 gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Button type="button" size="xs" variant="outline" onClick={onBack}>
            {copy.arbitrateBack}
          </Button>
        </div>
        <p className="rounded-xl border border-dashed border-surface-border p-6 text-center text-body text-muted-foreground">
          {copy.arbitrateEmpty}
        </p>
      </section>
    );
  }

  const options = arbitrationOptions(proposal);
  const chosen = options.find((option) => option.code === code) ?? options[0];
  const needsBranch = Boolean(chosen?.requiresEdit);
  const noteValue = note.trim();
  const branchValue = branchText.trim();
  const alreadyDecided = proposal.status !== "待审核";
  const canSubmit = !alreadyDecided && noteValue.length > 0 && (!needsBranch || branchValue.length > 0);
  const state = pageState(entry, change ?? null);
  const conflict = proposal.conflict;
  const incomingQuotes = proposal.sources.flatMap((source) =>
    source.quotes.map((quote) => ({ materialId: source.materialId, ...quote })),
  );
  const arbitrationRecords = records.filter(
    (record) =>
      record.action === "arbitrated" && record.entryId.toUpperCase() === entry.id.toUpperCase(),
  );

  return (
    <section
      data-conflict-arbitration
      aria-label={copy.arbitrateTitle}
      data-conflict-entry={entry.id}
      className="grid min-w-0 content-start gap-3"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-2">
        <Button type="button" size="xs" variant="outline" onClick={onBack} data-arbitrate-back>
          {copy.arbitrateBack}
        </Button>
        <h3 className="min-w-0 truncate text-title-sm font-semibold text-foreground">{entry.title}</h3>
        <span className="shrink-0 font-mono text-caption text-muted-foreground">#{entry.id}</span>
        <KnowledgeStateBadge state={state} />
      </header>
      <p className="text-caption text-muted-foreground">{copy.arbitrateDescription}</p>

      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        <section
          data-arbitrate-side="existing"
          aria-label={copy.arbitrateEvidenceA}
          className="grid content-start gap-1 rounded-lg border border-warning/40 bg-background p-2"
        >
          <h4 className="text-caption font-semibold text-foreground">{copy.arbitrateEvidenceA}</h4>
          <p className="break-words text-caption font-medium text-foreground">
            {conflict?.existing.title || entry.title || "—"}
          </p>
          <p className="whitespace-pre-wrap break-words text-caption text-foreground">
            {conflict?.existing.content || entry.content || "—"}
          </p>
          <EvidenceRefList
            refs={conflict?.existing.evidenceRefs?.length ? conflict.existing.evidenceRefs : entry.evidenceRefs}
            onLocate={onLocate}
          />
        </section>

        <section
          data-arbitrate-side="incoming"
          aria-label={copy.arbitrateEvidenceB}
          className="grid content-start gap-1 rounded-lg border border-warning/40 bg-background p-2"
        >
          <h4 className="text-caption font-semibold text-foreground">{copy.arbitrateEvidenceB}</h4>
          <p className="break-words text-caption font-medium text-foreground">
            {conflict?.incoming.title || proposal.proposed.title || "—"}
          </p>
          <p className="whitespace-pre-wrap break-words text-caption text-foreground">
            {conflict?.incoming.content || proposal.proposed.content || "—"}
          </p>
          {incomingQuotes.length > 0 ? (
            <ul className="grid min-w-0 gap-1">
              {incomingQuotes.map((quote, index) => {
                const ref = quote.evidenceRef ? parseEvidenceRef(quote.evidenceRef) : null;
                const resolved = ref && catalog ? resolveEvidenceRef(catalog, ref) : null;
                if (ref && resolved) {
                  return (
                    <li key={`${quote.materialId}-${quote.evidenceRef}-${index}`} className="min-w-0">
                      <EvidenceReferenceCard
                        evidence={resolved}
                        reviewLocate={formatEvidenceRef(ref)}
                        onOpen={(next) => onLocate(formatEvidenceRef(next))}
                      />
                    </li>
                  );
                }
                return (
                  <li
                    key={`${quote.materialId}-${quote.evidenceRef}-${index}`}
                    className="flex min-w-0 flex-wrap items-start gap-1.5 text-caption"
                  >
                    <span className="font-mono text-muted-foreground">{quote.materialId}</span>
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-foreground">
                      {quote.quote}
                    </span>
                    {quote.evidenceRef ? (
                      <button
                        type="button"
                        onClick={() => onLocate(quote.evidenceRef)}
                        aria-label={copy.locateRef(quote.evidenceRef)}
                        className={cn("shrink-0 text-primary underline underline-offset-2", focusRing)}
                      >
                        {copy.locate}
                      </button>
                    ) : (
                      <span className="shrink-0 text-warning">{copy.unresolvedRef}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}
          <EvidenceRefList refs={conflict?.incoming.evidenceRefs ?? proposal.proposed.evidenceRefs} onLocate={onLocate} />
        </section>
      </div>

      <section
        data-arbitrate-reason
        className="grid min-w-0 gap-1 rounded-lg border border-warning/40 bg-warning/10 p-2 text-caption"
      >
        <h4 className="font-semibold text-foreground">{copy.arbitrateReason}</h4>
        <p className="min-w-0 break-words text-foreground">
          {conflict?.reason || RESEARCH_COPY.review.conflictNoteRequired}
        </p>
      </section>

      <fieldset className="grid min-w-0 gap-1.5">
        <legend className="text-caption font-medium text-muted-foreground">{copy.arbitrateTitle}</legend>
        {options.map((option) => (
          <label
            key={option.code}
            data-arbitrate-option={option.code}
            className={cn(
              "flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border bg-background px-2.5 py-2 text-caption",
              code === option.code ? "border-primary/60" : "border-surface-border",
            )}
          >
            <input
              type="radio"
              name="arbitration-option"
              value={option.code}
              checked={code === option.code}
              disabled={alreadyDecided}
              onChange={() => setCode(option.code)}
              className="mt-0.5"
            />
            <span className="grid min-w-0 gap-0.5">
              <span className="font-medium text-foreground">{option.label}</span>
              <span className="min-w-0 break-words text-muted-foreground">{option.description}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {code === "defer_customer" ? (
        <p data-arbitrate-defer-hint className="text-caption text-warning">
          {copy.arbitrateDeferHint}
        </p>
      ) : null}

      <label className="grid gap-1 text-caption">
        <span className="font-medium text-foreground">{copy.arbitrateNote}</span>
        <textarea
          value={note}
          rows={2}
          disabled={alreadyDecided}
          onChange={(event) => setNote(event.target.value)}
          className={cn(inputClass, "resize-y")}
          data-arbitrate-note
        />
      </label>

      {needsBranch ? (
        <label className="grid gap-1 text-caption">
          <span className="font-medium text-foreground">{copy.arbitrateBranch}</span>
          <textarea
            value={branchText}
            rows={2}
            disabled={alreadyDecided}
            onChange={(event) => setBranchText(event.target.value)}
            className={cn(inputClass, "resize-y")}
            data-arbitrate-branch
          />
        </label>
      ) : null}

      {!alreadyDecided && !noteValue ? (
        <p className="text-caption text-muted-foreground">{copy.arbitrateNoteRequired}</p>
      ) : null}
      {!alreadyDecided && needsBranch && !branchValue ? (
        <p className="text-caption text-muted-foreground">{copy.arbitrateBranchRequired}</p>
      ) : null}
      <p className="text-caption text-muted-foreground">{copy.arbitratePageState}</p>
      {alreadyDecided ? (
        <p data-arbitrate-submitted className="text-caption font-medium text-success">
          {copy.arbitrateSubmitted}
        </p>
      ) : null}

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy || !canSubmit}
          onClick={() =>
            onArbitrate({
              code,
              note: noteValue,
              ...(needsBranch ? { branchText: branchValue } : {}),
            })
          }
          data-arbitrate-submit
        >
          {copy.arbitrateSubmit}
        </Button>
        <span className="text-caption text-muted-foreground">{actor}</span>
      </div>

      <section data-arbitrate-records className="grid min-w-0 gap-1">
        <h4 className="text-caption font-medium text-muted-foreground">{copy.arbitrateRecords}</h4>
        {arbitrationRecords.length === 0 ? (
          <p className="text-caption text-muted-foreground">{copy.arbitrateRecordsEmpty}</p>
        ) : (
          <ol className="grid min-w-0 gap-1 text-caption">
            {arbitrationRecords.map((record) => (
              <li key={record.id} className="flex min-w-0 flex-wrap items-center gap-1.5 text-muted-foreground">
                <span className="font-mono text-foreground">{record.at}</span>
                <span>{record.actor}</span>
                <Badge variant="outline" className="shrink-0">
                  {copy.actionLabels.arbitrated}
                </Badge>
                {record.decisionCode ? (
                  <>
                    <span data-arbitrate-decision-label>
                      {copy.decisionLabels[record.decisionCode] ?? record.decisionCode}
                    </span>
                    <span className="font-mono">{record.decisionCode}</span>
                  </>
                ) : null}
                {record.followUpEntryId ? (
                  <span data-arbitrate-followup className="font-mono">
                    {record.followUpEntryId}
                  </span>
                ) : null}
                {record.note ? <span className="min-w-0 break-words">{record.note}</span> : null}
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  );
}
