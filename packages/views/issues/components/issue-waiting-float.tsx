"use client";

import { AlertCircle } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../../i18n";

export type IssueWaitingFloatState =
  | { kind: "loading" }
  | { kind: "processing" }
  | { kind: "failed"; reason: string; onRetry: () => void; retrying?: boolean };

/**
 * "Still working" hint shown while the timeline loads or an agent run is
 * queued/running. Callers dock it at the bottom of the content column, right
 * above the comment composer, so it never sits over the conversation canvas.
 * The wrapper is pointer-events-none so readers can keep scrolling and reading
 * existing comments; only the failure state's retry button takes pointer
 * events. Three-dot motion is disabled under prefers-reduced-motion, leaving a
 * static hint with the same text.
 */
export function IssueWaitingFloat({
  state,
  className,
}: {
  state: IssueWaitingFloatState;
  className?: string;
}) {
  const { t } = useT("issues");
  const failed = state.kind === "failed";

  return (
    <div
      data-issue-waiting-float={state.kind}
      className={cn(
        "flex justify-center",
        className,
      )}
    >
      <div
        role={failed ? "alert" : "status"}
        aria-live="polite"
        className={cn(
          "flex max-w-[min(100%,28rem)] min-w-0 items-center gap-2.5 border shadow-surface backdrop-blur-sm",
          failed
            ? "pointer-events-auto rounded-xl border-destructive/30 bg-surface/95 px-3.5 py-2.5 text-left text-foreground"
            : "rounded-full border-surface-border bg-surface/90 px-4 py-2 text-label text-muted-foreground",
        )}
      >
        {failed ? (
          <>
            <AlertCircle className="size-4 shrink-0 text-destructive" aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="text-label font-medium text-foreground">{t(($) => $.timeline.waiting_failed)}</div>
              <div className="line-clamp-3 break-words text-caption text-muted-foreground">{state.reason}</div>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={state.retrying}
              onClick={state.onRetry}
              className="shrink-0"
            >
              {state.retrying ? t(($) => $.timeline.waiting_retrying) : t(($) => $.timeline.waiting_retry)}
            </Button>
          </>
        ) : (
          <>
            <span className="inline-flex shrink-0 items-center gap-1" aria-hidden="true" data-waiting-dots>
              {[0, 1, 2].map((index) => (
                <span
                  key={index}
                  className="size-1.5 rounded-full bg-brand motion-safe:animate-[issue-waiting-dot_1.2s_ease-in-out_infinite] motion-reduce:animate-none"
                  style={{ animationDelay: `${index * 160}ms` }}
                />
              ))}
            </span>
            <span className="min-w-0 break-words">
              {state.kind === "loading"
                ? t(($) => $.timeline.waiting_loading)
                : t(($) => $.timeline.waiting_processing)}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
