"use client";

import { AlertCircle } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  DOCS_ERROR_ACTION_LABELS,
  describeDocsActionError,
  type DocsActionableError,
  type DocsErrorAction,
  type DocsErrorIssue,
} from "./actionable-error";

export interface DocsActionableErrorNoticeProps {
  error: unknown;
  onRefresh?: () => void | Promise<void>;
  onRetry?: () => void | Promise<void>;
  onRelocate?: (issue: DocsErrorIssue) => void;
  disabled?: boolean;
}

/** Readable error notice with executable refresh/retry/relocate actions. */
export function DocsActionableErrorNotice({
  error,
  onRefresh,
  onRetry,
  onRelocate,
  disabled,
}: DocsActionableErrorNoticeProps) {
  if (!error) return null;
  const described: DocsActionableError = describeDocsActionError(error);
  const actions = described.actions.filter((action) => {
    if (action === "refresh" || action === "reload_latest") return Boolean(onRefresh);
    if (action === "retry") return Boolean(onRetry);
    if (action === "relocate") return Boolean(onRelocate) && described.issues.length > 0;
    return false;
  });
  return (
    <div
      role="alert"
      data-docs-actionable-error={described.kind}
      className="grid gap-1 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-caption text-destructive"
    >
      <p className="flex items-start gap-1.5">
        <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words font-medium">{described.title}</span>
      </p>
      <p className="text-muted-foreground">{described.detail}</p>
      {described.problems.length > 0 ? (
        <ul className="list-disc pl-4">
          {described.problems.map((problem) => (
            <li key={problem} className="break-words">
              {problem}
            </li>
          ))}
        </ul>
      ) : null}
      {described.issues.length > 0 ? (
        <ul className="grid gap-1" data-docs-error-issues>
          {described.issues.map((issue, index) => (
            <li
              key={`${issue.code ?? "issue"}-${index}`}
              className="flex flex-wrap items-center justify-between gap-1 break-words"
            >
              <span>{issue.message}</span>
              {onRelocate ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-docs-error-relocate={issue.target ?? ""}
                  onClick={() => onRelocate(issue)}
                >
                  {DOCS_ERROR_ACTION_LABELS.relocate}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {actions.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {actions.map((action: DocsErrorAction) => (
            <Button
              key={action}
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                if (action === "retry") void onRetry?.();
                else if (action === "refresh" || action === "reload_latest") void onRefresh?.();
              }}
            >
              {DOCS_ERROR_ACTION_LABELS[action]}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
