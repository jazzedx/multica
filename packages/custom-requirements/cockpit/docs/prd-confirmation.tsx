"use client";

import { useState } from "react";
import { paths, useWorkspaceSlug } from "@multica/core/paths";
import { AlertCircle, Check, FileText, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import type { AnalysisPackage } from "./analysis-model";
import { DOCS_COPY } from "./copy";
import type { G3Precheck, PrdDiffSummary } from "./prd-model";

export interface PrdDocumentRef {
  docId: string;
  title: string;
  revision: number | null;
  content: string;
}

export interface PrdPendingRevision {
  baseRevision: number;
  content: string;
  feedback: string;
  diff: PrdDiffSummary;
  conflict: boolean;
}

export interface G3ConfirmationCardProps {
  requirementId: string;
  doc: PrdDocumentRef | null;
  pkg: AnalysisPackage;
  precheck: G3Precheck;
  previousDiff: PrdDiffSummary | null;
  pendingRevision: PrdPendingRevision | null;
  generating: boolean;
  gateBusy: boolean;
  busy: boolean;
  autoRepairUsed: boolean;
  notice: string | null;
  error: string | null;
  generateError: string | null;
  onApproveG3: () => Promise<void>;
  onRequestChanges: (feedback: string) => Promise<boolean>;
  onApplyRevision: () => Promise<void>;
  onDiscardRevision: () => void;
  onAutoRepair: () => Promise<void>;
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
      data-prd-metric={metric}
      className="grid gap-0.5 rounded-lg border bg-background px-2.5 py-1.5"
    >
      <span className="text-caption text-muted-foreground">{label}</span>
      <span className="text-label font-semibold tabular-nums">{value}</span>
    </div>
  );
}

/**
 * G3 PRD review confirmation card: shows the generated PRD doc link/revision,
 * REQ / AC / confirmed-rule coverage, pending risks, diff vs the previous
 * revision and the live precheck. Humans can edit the PRD directly, give
 * conversational feedback (AI revises through a reviewable diff without
 * overwriting human edits), auto-repair one round, or approve G3.
 */
export function G3ConfirmationCard({
  requirementId,
  doc,
  precheck,
  previousDiff,
  pendingRevision,
  generating,
  gateBusy,
  busy,
  autoRepairUsed,
  notice,
  error,
  generateError,
  onApproveG3,
  onRequestChanges,
  onApplyRevision,
  onDiscardRevision,
  onAutoRepair,
}: G3ConfirmationCardProps) {
  const slug = useWorkspaceSlug();
  const [feedback, setFeedback] = useState("");
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const docHref = doc?.docId && slug ? paths.workspace(slug).docDetail(doc.docId) : undefined;

  const requestChanges = async () => {
    if (busy) return;
    const text = feedback.trim();
    if (!text) {
      setFeedbackError(DOCS_COPY.prdFeedbackRequired);
      return;
    }
    setFeedbackError(null);
    const ok = await onRequestChanges(text);
    if (ok) setFeedback("");
  };

  const errorCount = precheck.problems.length;
  const riskCount = precheck.risks.length;
  const approveDisabled = gateBusy || busy || !doc || errorCount > 0;
  const approveLabel = gateBusy
    ? DOCS_COPY.prdApproving
    : riskCount > 0
      ? DOCS_COPY.prdApproveWithRisks(riskCount)
      : DOCS_COPY.prdApprove;

  return (
    <section
      aria-label={DOCS_COPY.prdTitle}
      data-prd-requirement={requirementId}
      data-gate-card="gate_3"
      className="grid gap-3 rounded-xl border bg-card p-3"
    >
      <div>
        <h4 className="text-label font-semibold">{DOCS_COPY.prdTitle}</h4>
        <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.prdHint}</p>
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
              {DOCS_COPY.prdGenerating}
            </p>
          ) : (
            <p className="rounded-lg border border-dashed px-3 py-2 text-caption text-muted-foreground">
              {DOCS_COPY.prdNoDocHint}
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
            <span className="font-medium text-foreground">{`${DOCS_COPY.prdDocLabel}：`}</span>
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
              <span data-prd-revision={doc.revision ?? undefined}>
                {DOCS_COPY.prdDocRevision(doc.revision)}
              </span>
            </Badge>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <Metric
              metric="reqCount"
              label={DOCS_COPY.prdMetricReq}
              value={String(precheck.reqCount)}
            />
            <Metric
              metric="acceptance"
              label={DOCS_COPY.prdMetricAc}
              value={DOCS_COPY.prdAcValue(precheck.acceptanceCovered, precheck.reqCount)}
            />
            <Metric
              metric="rules"
              label={DOCS_COPY.prdMetricRules}
              value={DOCS_COPY.prdRuleValue(
                precheck.ruleCovered,
                precheck.ruleTotal,
                precheck.rulePercent,
              )}
            />
            <Metric
              metric="risks"
              label={DOCS_COPY.prdMetricRisks}
              value={String(precheck.risks.length)}
            />
          </div>

          {precheck.uncoveredRules.length > 0 ? (
            <div className="grid gap-1 text-caption">
              <p className="font-medium text-foreground">{DOCS_COPY.prdUncoveredTitle}</p>
              <ul className="list-disc pl-4 text-destructive">
                {precheck.uncoveredRules.map((rule) => (
                  <li key={rule.id} className="break-words">
                    {DOCS_COPY.prdUncoveredItem(rule.id, rule.title)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {precheck.unknownRefs.length > 0 ? (
            <div className="grid gap-1 text-caption">
              <p className="font-medium text-foreground">{DOCS_COPY.prdUnknownRefsTitle}</p>
              <ul className="list-disc pl-4 text-destructive">
                {precheck.unknownRefs.map((entry) => (
                  <li key={`${entry.reqId}-${entry.ref}`} className="break-words">
                    {DOCS_COPY.prdUnknownRefItem(entry.reqId, entry.ref)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="grid gap-1 text-caption">
            <p className="font-medium text-foreground">{DOCS_COPY.prdRisksTitle}</p>
            {precheck.risks.length === 0 ? (
              <p className="text-muted-foreground">{DOCS_COPY.prdRisksEmpty}</p>
            ) : (
              <ul className="list-disc pl-4 text-muted-foreground">
                {precheck.risks.map((risk) => (
                  <li key={risk} className="break-words">
                    {risk}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <section
            aria-label={DOCS_COPY.prdDiffTitle}
            data-prd-diff
            className="grid gap-1.5 rounded-lg border bg-background p-2.5 text-caption"
          >
            <p className="font-medium text-foreground">
              {pendingRevision
                ? DOCS_COPY.prdDiffPendingTitle(pendingRevision.baseRevision)
                : DOCS_COPY.prdDiffTitle}
            </p>
            <p data-prd-diff-summary className="break-words text-muted-foreground">
              {pendingRevision
                ? pendingRevision.diff.summary
                : previousDiff
                  ? previousDiff.summary
                  : doc.revision !== null && doc.revision <= 1
                    ? DOCS_COPY.prdDiffFirst
                    : DOCS_COPY.prdDiffUnavailable}
            </p>
            {pendingRevision ? (
              <>
                {pendingRevision.conflict ? (
                  <p
                    role="status"
                    className="rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-destructive"
                  >
                    {DOCS_COPY.prdConflictNotice(pendingRevision.baseRevision)}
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
                    {busy ? DOCS_COPY.prdApplyingRevision : DOCS_COPY.prdApplyRevision}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy || gateBusy}
                    onClick={onDiscardRevision}
                  >
                    {DOCS_COPY.prdDiscardRevision}
                  </Button>
                </div>
              </>
            ) : null}
          </section>

          <div className="grid gap-1.5">
            <p className="text-caption font-medium text-foreground">{DOCS_COPY.prdPrecheckTitle}</p>
            {errorCount === 0 ? (
              <p role="status" className="flex items-center gap-1.5 text-caption text-primary">
                <Check className="size-3.5" aria-hidden="true" />
                {DOCS_COPY.prdPrecheckOk}
              </p>
            ) : (
              <ul
                data-prd-problems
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
            {errorCount > 0 ? (
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || gateBusy || autoRepairUsed}
                  onClick={() => void onAutoRepair()}
                >
                  {busy ? (
                    <LoaderCircle
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  ) : null}
                  {autoRepairUsed ? DOCS_COPY.prdAutoRepairUsed : DOCS_COPY.prdAutoRepair}
                </Button>
              </div>
            ) : null}
          </div>

          <label className="grid gap-1">
            <span className="text-caption font-medium text-foreground">
              {DOCS_COPY.prdFeedbackLabel}
            </span>
            <Textarea
              aria-label={DOCS_COPY.prdFeedbackLabel}
              value={feedback}
              onChange={(event) => {
                setFeedback(event.target.value);
                setFeedbackError(null);
              }}
              placeholder={DOCS_COPY.prdFeedbackPlaceholder}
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
              onClick={() => void onApproveG3()}
            >
              {gateBusy ? (
                <LoaderCircle
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
              {approveLabel}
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
              {busy ? DOCS_COPY.prdRevising : DOCS_COPY.prdContinueModify}
            </Button>
            <span className="text-caption text-muted-foreground">
              {DOCS_COPY.analysisG2UnavailableManual}
            </span>
          </div>
        </>
      )}
    </section>
  );
}
