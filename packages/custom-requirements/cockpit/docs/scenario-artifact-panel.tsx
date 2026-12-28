"use client";

import { AlertCircle, FileText } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { Markdown } from "@multica/ui/markdown";
import { DOCS_COPY } from "./copy";
import type { ScenarioDocumentArtifact } from "./scenario-artifact-model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

export interface ScenarioDocumentArtifactPanelProps {
  artifact: ScenarioDocumentArtifact;
  /** 发送中或共享任务 pending：仅用于重试按钮禁用态；生成中占位由 ArtifactBody 统一呈现。 */
  generating: boolean;
  /** 助手请求不可用/失败原因（scenarioChat.unavailableReason）。 */
  error: string | null;
  /** 可重试的原始输入；null 时隐藏重试按钮。 */
  retryContent: string | null;
  onRetry: () => void;
}

function ScenarioRetryButton({
  disabled,
  onRetry,
}: {
  disabled: boolean;
  onRetry: () => void;
}) {
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      data-artifact-retry
      disabled={disabled}
      onClick={onRetry}
      className={cn("shrink-0", focusRing())}
    >
      {DOCS_COPY.scenarioArtifact.retry}
    </Button>
  );
}

/**
 * Session-level artifact view for the spec / research / meeting scenarios:
 * renders the latest usable assistant reply of the bound shared chat session
 * as a document. Never renders the requirement PRD or its G2-G5 gate cards.
 */
export function ScenarioDocumentArtifactPanel({
  artifact,
  generating,
  error,
  retryContent,
  onRetry,
}: ScenarioDocumentArtifactPanelProps) {
  const copy = DOCS_COPY.scenarioArtifact;
  const readyContent = artifact.reply.kind === "ready" ? artifact.reply.content : null;
  const failedReason =
    artifact.reply.kind === "failed"
      ? artifact.reply.reason?.trim() || copy.failureFallbackReason
      : null;
  const errorReason = error?.trim() ? error.trim() : failedReason;
  const canRetry = retryContent !== null && retryContent.trim().length > 0;

  const errorBar = errorReason ? (
    <div
      data-scenario-artifact-error
      role="alert"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-destructive/30 bg-destructive/5 px-4 py-2 text-caption text-destructive"
    >
      <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 break-words">
        {copy.failurePrefix}
        {errorReason}
      </span>
      {canRetry ? (
        <ScenarioRetryButton disabled={generating} onRetry={onRetry} />
      ) : null}
    </div>
  ) : null;

  return (
    <section
      data-scenario-document-artifact
      data-scenario-document-artifact-id={artifact.scenarioId}
      aria-label={artifact.title}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="flex shrink-0 flex-col gap-0.5 border-b border-border px-4 py-2">
        <p
          data-scenario-artifact-title
          className="min-w-0 break-words text-label font-medium text-foreground"
        >
          {artifact.title}
        </p>
        <p
          data-scenario-artifact-source
          className="min-w-0 break-words text-caption text-muted-foreground"
        >
          {copy.sourceLabel}
        </p>
      </div>

      {readyContent !== null ? (
        <>
          {errorBar}
          <div
            data-scenario-artifact-body
            className="min-h-0 flex-1 overflow-y-auto p-4 text-body text-foreground"
          >
            <Markdown mode="minimal">{readyContent}</Markdown>
          </div>
        </>
      ) : errorBar ? (
        <div className="min-h-0 flex-1 p-4">{errorBar}</div>
      ) : (
        <div
          data-artifact-empty
          data-scenario-artifact-empty={artifact.scenarioId}
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center"
        >
          <span className="inline-flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <FileText className="size-5" aria-hidden="true" />
          </span>
          <p className="text-body font-medium text-foreground">
            {copy.documentEmptyTitle(artifact.artifactName)}
          </p>
          <p className="max-w-xs text-caption text-muted-foreground">
            {copy.documentEmptyHint(artifact.artifactName)}
          </p>
        </div>
      )}
    </section>
  );
}

/** PRD / split scenario empty state when no Epic is selected. */
export function ScenarioRequirementEmpty({
  scenarioId,
}: {
  scenarioId: "prd" | "split";
}) {
  const copy = DOCS_COPY.scenarioArtifact;
  const title = scenarioId === "prd" ? copy.prdEmptyTitle : copy.splitEmptyTitle;
  const hint = scenarioId === "prd" ? copy.prdEmptyHint : copy.splitEmptyHint;
  return (
    <div
      data-artifact-empty
      data-scenario-artifact-empty={scenarioId}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center"
    >
      <span className="inline-flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
        <FileText className="size-5" aria-hidden="true" />
      </span>
      <p className="text-body font-medium text-foreground">{title}</p>
      <p className="max-w-xs text-caption text-muted-foreground">{hint}</p>
    </div>
  );
}
