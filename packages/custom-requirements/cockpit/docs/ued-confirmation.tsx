"use client";

import { useState } from "react";
import { paths, useWorkspaceSlug } from "@multica/core/paths";
import { AlertCircle, Check, FileText, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { DOCS_COPY } from "./copy";
import type { G4Precheck, UedDiffSummary } from "./ued-model";

export interface UedDocumentRef {
  docId: string;
  title: string;
  revision: number | null;
  content: string;
}

export interface UedPrdRef {
  docId: string;
  title: string;
  revision: number | null;
}

export interface UedPendingRevision {
  baseRevision: number;
  content: string;
  feedback: string;
  diff: UedDiffSummary;
  conflict: boolean;
}

export interface G4ConfirmationCardProps {
  requirementId: string;
  doc: UedDocumentRef | null;
  prd: UedPrdRef | null;
  precheck: G4Precheck;
  previousDiff: UedDiffSummary | null;
  pendingRevision: UedPendingRevision | null;
  generating: boolean;
  gateBusy: boolean;
  busy: boolean;
  regenerating: boolean;
  notice: string | null;
  error: string | null;
  generateError: string | null;
  onApproveG4: () => Promise<void>;
  onRequestChanges: (feedback: string) => Promise<boolean>;
  onApplyRevision: () => Promise<void>;
  onDiscardRevision: () => void;
  onRegenerate: () => Promise<void>;
}

function Metric({
  label,
  value,
  metric,
}: {
  label: string;
  value: string;
  metric: string;
}) {
  return (
    <div
      data-ued-metric={metric}
      className="grid gap-0.5 rounded-lg border bg-background px-2.5 py-1.5"
    >
      <span className="text-caption text-muted-foreground">{label}</span>
      <span className="text-label font-semibold tabular-nums">{value}</span>
    </div>
  );
}

/**
 * G4 UED review confirmation card: shows the generated UED doc link/revision,
 * upstream PRD revision (and stale warning after a PRD revision), REQ
 * coverage, state coverage / pending / N/A items, diff vs the previous
 * revision and the live precheck. Humans can edit the UED directly, give
 * conversational feedback (reviewable diff, never overwriting human edits),
 * regenerate from the current PRD, or approve G4.
 */
export function G4ConfirmationCard({
  requirementId,
  doc,
  prd,
  precheck,
  previousDiff,
  pendingRevision,
  generating,
  gateBusy,
  busy,
  regenerating,
  notice,
  error,
  generateError,
  onApproveG4,
  onRequestChanges,
  onApplyRevision,
  onDiscardRevision,
  onRegenerate,
}: G4ConfirmationCardProps) {
  const slug = useWorkspaceSlug();
  const [feedback, setFeedback] = useState("");
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const docHref = doc?.docId && slug ? paths.workspace(slug).docDetail(doc.docId) : undefined;

  const requestChanges = async () => {
    if (busy) return;
    const text = feedback.trim();
    if (!text) {
      setFeedbackError(DOCS_COPY.uedFeedbackRequired);
      return;
    }
    setFeedbackError(null);
    const ok = await onRequestChanges(text);
    if (ok) setFeedback("");
  };

  const errorCount = precheck.problems.length;
  const approveDisabled = gateBusy || busy || !doc || errorCount > 0;
  const statesTotal = precheck.stateSummary.total;

  return (
    <section
      aria-label={DOCS_COPY.uedTitle}
      data-ued-requirement={requirementId}
      data-gate-card="gate_4"
      className="grid gap-3 rounded-xl border bg-card p-3"
    >
      <div>
        <h4 className="text-label font-semibold">{DOCS_COPY.uedTitle}</h4>
        <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.uedHint}</p>
      </div>

      {!doc ? (
        <div className="grid gap-2">
          {generating ? (
            <p
              role="status"
              className="flex items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-caption text-muted-foreground"
            >
              <LoaderCircle
                className="size-3.5 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              {DOCS_COPY.uedGenerating}
            </p>
          ) : (
            <p className="rounded-lg border border-dashed px-3 py-2 text-caption text-muted-foreground">
              {DOCS_COPY.uedNoDocHint}
            </p>
          )}
          {generateError ? (
            <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{generateError}</span>
            </p>
          ) : null}
        </div>
      ) : (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-caption">
            <span className="font-medium text-foreground">{`${DOCS_COPY.uedDocLabel}：`}</span>
            {docHref ? (
              <a
                href={docHref}
                target="_blank"
                rel="noreferrer"
                className="min-w-0 break-words text-primary underline-offset-2 hover:underline"
              >
                {doc.title}
              </a>
            ) : (
              <span className="min-w-0 break-words">{doc.title}</span>
            )}
            <Badge variant="outline">
              <span data-ued-revision={doc.revision ?? undefined}>
                {DOCS_COPY.uedDocRevision(doc.revision)}
              </span>
            </Badge>
          </div>

          <div
            data-ued-upstream
            data-ued-upstream-revision={precheck.upstream.recordedRevision ?? undefined}
            className="grid gap-1 rounded-lg border bg-background p-2.5 text-caption"
          >
            <p className="font-medium text-foreground">{DOCS_COPY.uedUpstreamTitle}</p>
            <p className="break-words text-muted-foreground">
              {prd
                ? DOCS_COPY.uedUpstreamValue(prd.title, prd.revision)
                : DOCS_COPY.uedUpstreamValue(precheck.upstream.currentDocId ?? "PRD", precheck.upstream.currentRevision)}
            </p>
            <p data-ued-upstream-recorded className="break-words text-muted-foreground">
              {DOCS_COPY.uedUpstreamRecorded(precheck.upstream.recordedRevision)}
            </p>
          </div>

          {precheck.upstream.stale ? (
            <div
              role="status"
              data-ued-stale
              className="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-caption text-destructive"
            >
              <p className="font-medium">{DOCS_COPY.uedStaleTitle}</p>
              <p className="break-words">{precheck.upstream.message ?? DOCS_COPY.uedStaleHint}</p>
              <p className="break-words">{DOCS_COPY.uedStaleHint}</p>
            </div>
          ) : null}

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <Metric
              metric="req"
              label={DOCS_COPY.uedMetricReq}
              value={DOCS_COPY.uedReqValue(precheck.coveredReqCount, precheck.prdReqCount)}
            />
            <Metric
              metric="states"
              label={DOCS_COPY.uedMetricStates}
              value={DOCS_COPY.uedStateValue(
                precheck.stateSummary.covered,
                precheck.stateSummary.na,
                statesTotal,
              )}
            />
            <Metric
              metric="pending"
              label={DOCS_COPY.uedMetricPending}
              value={String(precheck.pendingStates.length)}
            />
            <Metric
              metric="na"
              label={DOCS_COPY.uedMetricNa}
              value={String(precheck.naStates.length)}
            />
          </div>

          <div className="grid gap-1 text-caption">
            <p className="font-medium text-foreground">{DOCS_COPY.uedPendingTitle}</p>
            {precheck.pendingStates.length === 0 ? (
              <p className="text-muted-foreground">{DOCS_COPY.uedPendingEmpty}</p>
            ) : (
              <ul data-ued-pending className="list-disc pl-4 text-destructive">
                {precheck.pendingStates.map((item) => (
                  <li key={`${item.reqId}-${item.state}`} className="break-words">
                    {DOCS_COPY.uedPendingItem(item.reqId, item.state)}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="grid gap-1 text-caption">
            <p className="font-medium text-foreground">{DOCS_COPY.uedNaTitle}</p>
            {precheck.naStates.length === 0 ? (
              <p className="text-muted-foreground">{DOCS_COPY.uedNaEmpty}</p>
            ) : (
              <ul data-ued-na className="list-disc pl-4 text-muted-foreground">
                {precheck.naStates.map((item) => (
                  <li key={`${item.reqId}-${item.state}`} className="break-words">
                    {DOCS_COPY.uedNaItem(item.reqId, item.state, item.reason)}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <section
            aria-label={DOCS_COPY.uedDiffTitle}
            data-ued-diff
            className="grid gap-1.5 rounded-lg border bg-background p-2.5 text-caption"
          >
            <p className="font-medium text-foreground">
              {pendingRevision
                ? DOCS_COPY.uedDiffPendingTitle(pendingRevision.baseRevision)
                : DOCS_COPY.uedDiffTitle}
            </p>
            <p data-ued-diff-summary className="break-words text-muted-foreground">
              {pendingRevision
                ? pendingRevision.diff.summary
                : previousDiff
                  ? previousDiff.summary
                  : doc.revision !== null && doc.revision <= 1
                    ? DOCS_COPY.uedDiffFirst
                    : DOCS_COPY.uedDiffUnavailable}
            </p>
            {pendingRevision ? (
              <>
                {pendingRevision.conflict ? (
                  <p
                    role="status"
                    className="rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-destructive"
                  >
                    {DOCS_COPY.uedConflictNotice(pendingRevision.baseRevision)}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy || gateBusy}
                    onClick={() => void onApplyRevision()}
                  >
                    {busy ? (
                      <LoaderCircle
                        className="animate-spin motion-reduce:animate-none"
                        aria-hidden="true"
                      />
                    ) : null}
                    {busy ? DOCS_COPY.uedApplyingRevision : DOCS_COPY.uedApplyRevision}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy || gateBusy}
                    onClick={onDiscardRevision}
                  >
                    {DOCS_COPY.uedDiscardRevision}
                  </Button>
                </div>
              </>
            ) : null}
          </section>

          <div className="grid gap-1.5">
            <p className="text-caption font-medium text-foreground">{DOCS_COPY.uedPrecheckTitle}</p>
            {errorCount === 0 ? (
              <p role="status" className="flex items-center gap-1.5 text-caption text-primary">
                <Check className="size-3.5" aria-hidden="true" />
                {DOCS_COPY.uedPrecheckOk}
              </p>
            ) : (
              <ul
                data-ued-problems
                className="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/5 p-2 text-caption text-destructive"
              >
                {precheck.problems.map((problem) => (
                  <li key={problem} className="flex items-start gap-1.5 break-words">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    {problem}
                  </li>
                ))}
              </ul>
            )}
            {precheck.upstream.stale ? (
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || gateBusy || regenerating || !prd}
                  onClick={() => void onRegenerate()}
                >
                  {regenerating ? (
                    <LoaderCircle
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  ) : null}
                  {regenerating ? DOCS_COPY.uedRegenerating : DOCS_COPY.uedRegenerate}
                </Button>
              </div>
            ) : null}
          </div>

          <label className="grid gap-1">
            <span className="text-caption font-medium text-foreground">
              {DOCS_COPY.uedFeedbackLabel}
            </span>
            <Textarea
              aria-label={DOCS_COPY.uedFeedbackLabel}
              value={feedback}
              onChange={(event) => {
                setFeedback(event.target.value);
                setFeedbackError(null);
              }}
              placeholder={DOCS_COPY.uedFeedbackPlaceholder}
              rows={2}
              className="text-caption"
            />
            {feedbackError ? (
              <p role="alert" className="text-caption text-destructive">
                {feedbackError}
              </p>
            ) : null}
          </label>

          {notice ? (
            <p role="status" className="text-caption text-muted-foreground">
              {notice}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{error}</span>
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={approveDisabled}
              onClick={() => void onApproveG4()}
            >
              {gateBusy ? (
                <LoaderCircle
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
              {gateBusy ? DOCS_COPY.uedApproving : DOCS_COPY.uedApprove}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || gateBusy}
              onClick={() => void requestChanges()}
            >
              {busy ? (
                <LoaderCircle
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : (
                <FileText aria-hidden="true" />
              )}
              {busy ? DOCS_COPY.uedRevising : DOCS_COPY.uedContinueModify}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
