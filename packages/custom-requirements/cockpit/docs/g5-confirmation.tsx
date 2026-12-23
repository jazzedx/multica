"use client";

import { useState } from "react";
import { paths, useWorkspaceSlug } from "@multica/core/paths";
import { AlertCircle, Check, FileText, LoaderCircle } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { DOCS_COPY } from "./copy";
import type {
  ArchitectureDiffSummary,
  ArchitectureImpactAnalysis,
  ContractDiffSummary,
  G5DocRef,
  G5Precheck,
} from "./g5-model";

export interface G5PendingRevision {
  baseRevision: number;
  content: string;
  feedback: string;
  diff: ContractDiffSummary;
  conflict: boolean;
}

export interface G5ArchitecturePending {
  baseRevision: number;
  content: string;
  diff: ArchitectureDiffSummary;
  conflict: boolean;
}

export interface G5ConfirmationCardProps {
  requirementId: string;
  prd: G5DocRef | null;
  ued: G5DocRef | null;
  contract: G5DocRef | null;
  architecture: G5DocRef | null;
  impact: ArchitectureImpactAnalysis | null;
  architectureChanged: boolean;
  architecturePending: G5ArchitecturePending | null;
  precheck: G5Precheck;
  previousDiff: ContractDiffSummary | null;
  pendingRevision: G5PendingRevision | null;
  generating: boolean;
  gateBusy: boolean;
  busy: boolean;
  archBusy: boolean;
  regenerating: boolean;
  notice: string | null;
  error: string | null;
  generateError: string | null;
  archNotice: string | null;
  archError: string | null;
  onApproveG5: () => Promise<void>;
  onToggleArchitectureChanged: (changed: boolean) => void;
  onRequestChanges: (feedback: string) => Promise<boolean>;
  onApplyRevision: () => Promise<void>;
  onDiscardRevision: () => void;
  onRegenerateContract: () => Promise<void>;
  onApplyArchitectureUpdate: () => Promise<void>;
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
      data-g5-metric={metric}
      className="grid gap-0.5 rounded-lg border bg-background px-2.5 py-1.5"
    >
      <span className="text-caption text-muted-foreground">{label}</span>
      <span className="text-label font-semibold tabular-nums">{value}</span>
    </div>
  );
}

function DocLinkRow({
  kind,
  label,
  doc,
  slug,
}: {
  kind: string;
  label: string;
  doc: G5DocRef | null;
  slug: string | null | undefined;
}) {
  const href = doc?.docId && slug ? paths.workspace(slug).docDetail(doc.docId) : undefined;
  return (
    <div
      data-g5-doc={kind}
      className="flex min-w-0 flex-wrap items-center gap-2 text-caption"
    >
      <span className="font-medium text-foreground">{`${label}：`}</span>
      {doc ? (
        href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="min-w-0 break-words text-primary underline-offset-2 hover:underline"
          >
            {doc.title || doc.docId}
          </a>
        ) : (
          <span className="min-w-0 break-words">{doc.title || doc.docId}</span>
        )
      ) : (
        <span className="text-muted-foreground">{DOCS_COPY.g5NoDocHint}</span>
      )}
      <Badge variant="outline">
        <span data-g5-revision={kind}>{DOCS_COPY.g5DocRevision(doc?.revision ?? null)}</span>
      </Badge>
    </div>
  );
}

/**
 * G5 contract review confirmation card: PRD/UED/contract/4A document links and
 * revisions, 4A architecture impact conclusion (with an explicit override and
 * reviewable update diff for an existing baseline), contract coverage/data
 * model consistency, pending/risk items, contract diff, live precheck and
 * human-driven G5 approval / conversational revision.
 */
export function G5ConfirmationCard({
  requirementId,
  prd,
  ued,
  contract,
  architecture,
  impact,
  architectureChanged,
  architecturePending,
  precheck,
  previousDiff,
  pendingRevision,
  generating,
  gateBusy,
  busy,
  archBusy,
  regenerating,
  notice,
  error,
  generateError,
  archNotice,
  archError,
  onApproveG5,
  onToggleArchitectureChanged,
  onRequestChanges,
  onApplyRevision,
  onDiscardRevision,
  onRegenerateContract,
  onApplyArchitectureUpdate,
}: G5ConfirmationCardProps) {
  const slug = useWorkspaceSlug();
  const [feedback, setFeedback] = useState("");
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  const requestChanges = async () => {
    if (busy) return;
    const text = feedback.trim();
    if (!text) {
      setFeedbackError(DOCS_COPY.g5FeedbackRequired);
      return;
    }
    setFeedbackError(null);
    const ok = await onRequestChanges(text);
    if (ok) setFeedback("");
  };

  const errorCount = precheck.problems.length;
  const approveDisabled = gateBusy || busy || !contract || errorCount > 0;
  const pendingCount = precheck.pending.length;

  return (
    <section
      aria-label={DOCS_COPY.g5Title}
      data-g5-requirement={requirementId}
      data-gate-card="gate_5"
      className="grid gap-3 rounded-xl border bg-card p-3"
    >
      <div>
        <h4 className="text-label font-semibold">{DOCS_COPY.g5Title}</h4>
        <p className="mt-0.5 text-caption text-muted-foreground">{DOCS_COPY.g5Hint}</p>
      </div>

      {!contract ? (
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
              {DOCS_COPY.g5Generating}
            </p>
          ) : (
            <p className="rounded-lg border border-dashed px-3 py-2 text-caption text-muted-foreground">
              {DOCS_COPY.g5NoDocHint}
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
          <div className="grid gap-1.5">
            <DocLinkRow kind="prd" label={DOCS_COPY.g5PrdLabel} doc={prd} slug={slug} />
            <DocLinkRow kind="ued" label={DOCS_COPY.g5UedLabel} doc={ued} slug={slug} />
            <DocLinkRow
              kind="contract"
              label={DOCS_COPY.g5ContractLabel}
              doc={contract}
              slug={slug}
            />
            {architecture ? (
              <DocLinkRow
                kind="architecture"
                label={DOCS_COPY.g5ArchitectureLabel}
                doc={architecture}
                slug={slug}
              />
            ) : null}
          </div>

          {precheck.contract.upstream.stale ? (
            <div
              role="status"
              data-g5-contract-stale
              className="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-caption text-destructive"
            >
              <p className="font-medium">{DOCS_COPY.g5ContractStaleTitle}</p>
              <p className="break-words">{precheck.contract.upstream.message}</p>
            </div>
          ) : null}

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <Metric
              metric="req"
              label={DOCS_COPY.g5MetricReq}
              value={DOCS_COPY.g5Value(
                precheck.reqCoverage.covered,
                precheck.reqCoverage.total,
              )}
            />
            <Metric
              metric="fields"
              label={DOCS_COPY.g5MetricFields}
              value={`${DOCS_COPY.g5Value(
                precheck.fieldCoverage.covered,
                precheck.fieldCoverage.total,
              )} · 交互 ${DOCS_COPY.g5Value(
                precheck.interactionCoverage.covered,
                precheck.interactionCoverage.total,
              )}`}
            />
            <Metric
              metric="data"
              label={DOCS_COPY.g5MetricData}
              value={`${DOCS_COPY.g5Value(
                precheck.dataModel.covered,
                precheck.dataModel.total,
              )}${precheck.dataModel.consistent ? "" : " · 不一致"}`}
            />
            <Metric
              metric="arch"
              label={DOCS_COPY.g5MetricArch}
              value={architectureChanged ? DOCS_COPY.g5ArchChanged : DOCS_COPY.g5ArchUnchanged}
            />
          </div>

          <section
            aria-label={DOCS_COPY.g5ArchImpactTitle}
            data-g5-impact
            data-g5-architecture={architectureChanged ? "changed" : "unchanged"}
            className="grid gap-1.5 rounded-lg border bg-background p-2.5 text-caption"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium text-foreground">{DOCS_COPY.g5ArchImpactTitle}</p>
              <Badge variant={architectureChanged ? "secondary" : "outline"}>
                {architectureChanged ? DOCS_COPY.g5ArchChanged : DOCS_COPY.g5ArchUnchanged}
              </Badge>
            </div>
            <p data-g5-impact-conclusion className="break-words text-muted-foreground">
              {impact?.conclusion ?? "尚未完成 4A 架构影响分析"}
            </p>
            {impact ? (
              <>
                <ul data-g5-impact-dimensions className="grid gap-1">
                  {impact.dimensions.map((dimension) => (
                    <li key={dimension.key} data-g5-dimension={dimension.key} className="break-words">
                      <span className="font-medium text-foreground">
                        {DOCS_COPY.g5DimensionLabel(dimension.label)}
                      </span>
                      <span className="text-muted-foreground">
                        {dimension.points.length > 0
                          ? dimension.points.join("；")
                          : "无直接影响"}
                        {dimension.basis.length > 0 ? `（依据：${dimension.basis.join("；")}）` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
                <p data-g5-impact-target className="break-words text-muted-foreground">
                  {DOCS_COPY.g5ArchTarget(impact.targetChapters)}
                </p>
                <p className="break-words text-muted-foreground">
                  {`${DOCS_COPY.g5ArchBasisLabel}：${impact.basis.join("；")}`}
                </p>
              </>
            ) : null}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                data-g5-arch-toggle
                checked={architectureChanged}
                onChange={(event) => onToggleArchitectureChanged(event.target.checked)}
              />
              {DOCS_COPY.g5ArchToggle}
            </label>
            {architecturePending ? (
              <div
                data-g5-arch-update
                className="grid gap-1.5 rounded-md border border-primary/30 bg-primary/5 p-2"
              >
                <p className="font-medium text-foreground">{DOCS_COPY.g5ArchUpdateTitle}</p>
                <p className="break-words text-muted-foreground">
                  {architecturePending.diff.summary}
                </p>
                {architecturePending.conflict ? (
                  <p role="status" className="text-destructive">
                    {DOCS_COPY.g5ArchConflictNotice(architecturePending.baseRevision)}
                  </p>
                ) : null}
                <div>
                  <Button
                    type="button"
                    size="sm"
                    disabled={archBusy || busy || gateBusy}
                    onClick={() => void onApplyArchitectureUpdate()}
                  >
                    {archBusy ? (
                      <LoaderCircle
                        className="animate-spin motion-reduce:animate-none"
                        aria-hidden="true"
                      />
                    ) : null}
                    {archBusy ? DOCS_COPY.g5ArchApplying : DOCS_COPY.g5ArchApply}
                  </Button>
                </div>
              </div>
            ) : null}
            {archNotice ? (
              <p role="status" className="text-muted-foreground">
                {archNotice}
              </p>
            ) : null}
            {archError ? (
              <p role="alert" className="flex items-start gap-1.5 text-destructive">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{archError}</span>
              </p>
            ) : null}
          </section>

          <div className="grid gap-1 text-caption">
            <p className="font-medium text-foreground">{DOCS_COPY.g5PendingTitle}</p>
            {pendingCount === 0 && precheck.risks.length === 0 ? (
              <p className="text-muted-foreground">{DOCS_COPY.g5PendingEmpty}</p>
            ) : (
              <ul data-g5-pending className="list-disc pl-4 text-destructive">
                {precheck.pending.map((item) => (
                  <li key={`${item.reqId}-${item.item}`} className="break-words">
                    {DOCS_COPY.g5PendingItem(item.reqId, item.item)}
                  </li>
                ))}
                {precheck.risks.map((risk) => (
                  <li key={risk} className="break-words text-muted-foreground">
                    {risk}
                  </li>
                ))}
              </ul>
            )}
            {precheck.dataModel.missing.length > 0 ||
            precheck.dataModel.extra.length > 0 ||
            precheck.dataModel.inconsistent.length > 0 ? (
              <ul data-g5-data-issues className="list-disc pl-4 text-destructive">
                {precheck.dataModel.missing.map((item) => (
                  <li key={`missing-${item.reqId}-${item.field}`} className="break-words">
                    {`${item.reqId} 数据模型缺少字段「${item.field}」`}
                  </li>
                ))}
                {precheck.dataModel.extra.map((item) => (
                  <li key={`extra-${item.reqId}-${item.field}`} className="break-words">
                    {`${item.reqId} 数据模型字段「${item.field}」未对应 PRD/UED`}
                  </li>
                ))}
                {precheck.dataModel.inconsistent.map((item) => (
                  <li key={`inconsistent-${item.reqId}-${item.field}`} className="break-words">
                    {`${item.reqId} ${item.field}：${item.issue}`}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          <section
            aria-label={DOCS_COPY.g5ContractDiffTitle}
            data-g5-diff
            className="grid gap-1.5 rounded-lg border bg-background p-2.5 text-caption"
          >
            <p className="font-medium text-foreground">
              {pendingRevision
                ? DOCS_COPY.g5ContractDiffPendingTitle(pendingRevision.baseRevision)
                : DOCS_COPY.g5ContractDiffTitle}
            </p>
            <p data-g5-diff-summary className="break-words text-muted-foreground">
              {pendingRevision
                ? pendingRevision.diff.summary
                : previousDiff
                  ? previousDiff.summary
                  : contract.revision !== null && contract.revision <= 1
                    ? DOCS_COPY.g5DiffFirst
                    : DOCS_COPY.g5DiffUnavailable}
            </p>
            {pendingRevision ? (
              <>
                {pendingRevision.conflict ? (
                  <p
                    role="status"
                    className="rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-destructive"
                  >
                    {DOCS_COPY.g5ConflictNotice(pendingRevision.baseRevision)}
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
                    {busy ? DOCS_COPY.g5ApplyingRevision : DOCS_COPY.g5ApplyRevision}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy || gateBusy}
                    onClick={onDiscardRevision}
                  >
                    {DOCS_COPY.g5DiscardRevision}
                  </Button>
                </div>
              </>
            ) : null}
          </section>

          <div className="grid gap-1.5">
            <p className="text-caption font-medium text-foreground">
              {DOCS_COPY.g5PrecheckTitle}
            </p>
            {errorCount === 0 ? (
              <p role="status" className="flex items-center gap-1.5 text-caption text-primary">
                <Check className="size-3.5" aria-hidden="true" />
                {DOCS_COPY.g5PrecheckOk}
              </p>
            ) : (
              <ul
                data-g5-problems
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
            {precheck.contract.upstream.stale ? (
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-g5-regenerate-contract
                  disabled={busy || gateBusy || regenerating || !prd || !ued}
                  onClick={() => void onRegenerateContract()}
                >
                  {regenerating ? (
                    <LoaderCircle
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  ) : null}
                  {regenerating ? DOCS_COPY.g5Regenerating : DOCS_COPY.g5Regenerate}
                </Button>
              </div>
            ) : null}
          </div>

          <label className="grid gap-1">
            <span className="text-caption font-medium text-foreground">
              {DOCS_COPY.g5FeedbackLabel}
            </span>
            <Textarea
              aria-label={DOCS_COPY.g5FeedbackLabel}
              value={feedback}
              onChange={(event) => {
                setFeedback(event.target.value);
                setFeedbackError(null);
              }}
              placeholder={DOCS_COPY.g5FeedbackPlaceholder}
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
              data-g5-approve
              disabled={approveDisabled}
              onClick={() => void onApproveG5()}
            >
              {gateBusy ? (
                <LoaderCircle
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
              {gateBusy ? DOCS_COPY.g5Approving : DOCS_COPY.g5Approve}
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
              {busy ? DOCS_COPY.g5Revising : DOCS_COPY.g5ContinueModify}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
