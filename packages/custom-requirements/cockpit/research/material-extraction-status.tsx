"use client";

import * as React from "react";
import { Button } from "@multica/ui/components/ui/button";
import { AlertTriangle, CircleCheck, CircleDashed, Clock, LoaderCircle } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { RESEARCH_COPY } from "./copy";
import {
  manualHintFor,
  type MaterialRefinementState,
  type RefinementSummary,
} from "./extraction-model";

const focusRing = "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

export interface MaterialExtractionStatusProps {
  materialId: string;
  state: MaterialRefinementState;
  variant: "row" | "detail";
  disabled?: boolean;
  onRetry: (materialId: string) => void;
}

export interface MaterialRefinementNoticeProps {
  summary: Pick<
    RefinementSummary,
    "unextractedReadyCount" | "extractingCount" | "failedRetryableCount" | "failedManualCount"
  >;
  variant: "overview" | "knowledge";
  onGoMaterials: () => void;
}

function formatAutoRetryAt(iso: string | null): string {
  if (!iso) return "";
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  const date = new Date(time);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** State badge shared by the material row (inside the row button) and the detail panel. */
export function MaterialExtractionBadge({
  materialId,
  state,
  variant = "row",
}: {
  materialId: string;
  state: MaterialRefinementState;
  variant?: "row" | "detail";
}): React.ReactElement | null {
  switch (state.kind) {
    case "parsing":
    case "parse_failed":
      return null;
    case "extracting":
      return (
        <span
          data-extraction-state="extracting"
          data-extract-status={variant === "detail" ? "" : undefined}
          role={variant === "detail" ? "status" : undefined}
          aria-live={variant === "detail" ? "polite" : undefined}
          title={RESEARCH_COPY.materialExtractingBadge}
          className="inline-flex min-w-0 shrink-0 items-center gap-1 text-info"
        >
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span className="min-w-0 truncate">
            {variant === "detail"
              ? RESEARCH_COPY.materialExtractGenerating(materialId)
              : RESEARCH_COPY.materialExtractingBadge}
          </span>
        </span>
      );
    case "extraction_failed":
      return (
        <span
          data-extraction-state={
            state.retryable ? "extraction-failed-retryable" : "extraction-failed-manual"
          }
          data-extraction-failure={state.failureClass}
          title={state.reason || undefined}
          className="inline-flex min-w-0 shrink-0 items-center gap-1 text-warning"
        >
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">
            {state.retryable
              ? RESEARCH_COPY.materialExtractFailedRetryableBadge
              : RESEARCH_COPY.materialExtractFailedManualBadge}
          </span>
        </span>
      );
    case "draft_pending":
      return (
        <span
          data-extraction-state="draft-pending"
          data-draft-pending-count={state.count}
          title={RESEARCH_COPY.materialDraftPendingBadge}
          className="inline-flex shrink-0 items-center text-warning"
        >
          <Clock className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{RESEARCH_COPY.materialDraftPendingBadge}</span>
        </span>
      );
    case "extracted":
      return (
        <span
          data-extraction-state="extracted"
          title={RESEARCH_COPY.materialExtractedBadge}
          className="inline-flex shrink-0 items-center text-success"
        >
          <CircleCheck className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{RESEARCH_COPY.materialExtractedBadge}</span>
        </span>
      );
    case "unextracted":
      return (
        <span
          data-extraction-state="unextracted"
          title={RESEARCH_COPY.materialReadyUnextractedBadge}
          className="inline-flex shrink-0 items-center gap-1 text-info"
        >
          <CircleDashed className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">{RESEARCH_COPY.materialReadyUnextractedBadge}</span>
        </span>
      );
    case "not_extractable":
      return (
        <span
          data-extraction-state="not-extractable"
          title={RESEARCH_COPY.materialNotExtractableBadge}
          className="inline-flex shrink-0 items-center gap-1 text-muted-foreground"
        >
          <CircleDashed className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">{RESEARCH_COPY.materialNotExtractableBadge}</span>
        </span>
      );
  }
}

/** Retry button rendered as a sibling of the row main button (never nested in a button). */
export function MaterialExtractionRetryButton({
  materialId,
  state,
  variant,
  disabled,
  onRetry,
}: MaterialExtractionStatusProps): React.ReactElement | null {
  if (state.kind !== "extraction_failed") return null;
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      data-material-extract-retry={materialId}
      aria-label={RESEARCH_COPY.materialExtractRetryLabel(materialId)}
      title={variant === "row" && state.reason ? state.reason : undefined}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onRetry(materialId);
      }}
      className={cn("shrink-0", focusRing)}
    >
      {variant === "detail" ? RESEARCH_COPY.materialExtractRetry : RESEARCH_COPY.retry}
    </Button>
  );
}

export function MaterialExtractionStatus({
  materialId,
  state,
  variant,
  disabled,
  onRetry,
}: MaterialExtractionStatusProps): React.ReactElement | null {
  if (state.kind === "parsing" || state.kind === "parse_failed") return null;
  const badge = (
    <MaterialExtractionBadge materialId={materialId} state={state} variant={variant} />
  );
  const retryButton = (
    <MaterialExtractionRetryButton
      materialId={materialId}
      state={state}
      variant={variant}
      disabled={disabled}
      onRetry={onRetry}
    />
  );
  if (variant === "row") {
    return (
      <span className="inline-flex min-w-0 items-center gap-1">
        {badge}
        {retryButton}
      </span>
    );
  }
  if (state.kind !== "extraction_failed") {
    return <div className="min-w-0">{badge}</div>;
  }
  const exhausted = state.autoRetries >= state.maxAutoRetries;
  const retryProgress = state.retryable
    ? exhausted
      ? RESEARCH_COPY.materialExtractAutoRetryExhausted(state.maxAutoRetries)
      : RESEARCH_COPY.materialExtractAutoRetry(
          state.autoRetries,
          state.maxAutoRetries,
          formatAutoRetryAt(state.nextRetryAt),
        )
    : manualHintFor(state.reason);
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5 rounded-lg border border-warning/40 bg-warning/5 p-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {badge}
        {retryButton}
      </div>
      {state.reason ? (
        <p data-extract-reason className="min-w-0 break-words text-caption text-foreground">
          {RESEARCH_COPY.materialExtractReasonText(state.reason)}
        </p>
      ) : null}
      {state.retryable ? (
        <p
          data-extract-auto-retry={`${state.autoRetries}/${state.maxAutoRetries}`}
          className="min-w-0 break-words text-caption text-muted-foreground"
        >
          {retryProgress}
        </p>
      ) : (
        <p
          data-extraction-manual-hint
          className="min-w-0 break-words text-caption text-muted-foreground"
        >
          {retryProgress}
        </p>
      )}
    </div>
  );
}

export function MaterialRefinementNotice({
  summary,
  variant,
  onGoMaterials,
}: MaterialRefinementNoticeProps): React.ReactElement | null {
  const { unextractedReadyCount, extractingCount, failedRetryableCount, failedManualCount } =
    summary;
  const failedCount = failedRetryableCount + failedManualCount;
  const total = unextractedReadyCount + extractingCount + failedCount;
  if (total <= 0) return null;
  const copy = RESEARCH_COPY.refinementNotice;
  if (variant === "overview") {
    return (
      <div
        data-overview-refinement
        role="group"
        aria-label={copy.overviewTitle(total)}
        className="grid min-w-0 grid-cols-1 gap-1.5 rounded-xl border border-warning/40 bg-warning/5 px-3 py-2"
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
          <span className="min-w-0 text-label font-semibold text-foreground">
            {copy.overviewTitle(total)}
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-overview-refinement-go
            onClick={onGoMaterials}
          >
            {copy.goMaterials}
          </Button>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted-foreground">
          <span data-overview-refinement-unextracted>
            {copy.unextracted(unextractedReadyCount)}
          </span>
          <span data-overview-refinement-extracting>
            {copy.extracting(extractingCount)}
          </span>
          <span data-overview-refinement-failed>
            {copy.failed(failedRetryableCount, failedManualCount)}
          </span>
        </div>
      </div>
    );
  }
  return (
    <div
      data-knowledge-refinement-notice
      role="status"
      className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning/5 px-2.5 py-1.5 text-caption text-foreground"
    >
      <span className="min-w-0 flex-1 break-words">
        {copy.knowledgeTitle(unextractedReadyCount, failedCount)}
      </span>
      <span data-knowledge-refinement-breakdown className="shrink-0 text-muted-foreground">
        {copy.breakdown(unextractedReadyCount, extractingCount, failedRetryableCount, failedManualCount)}
      </span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        data-knowledge-refinement-go
        onClick={onGoMaterials}
        className="shrink-0"
      >
        {copy.goMaterials}
      </Button>
    </div>
  );
}
