"use client";

import { Button } from "@multica/ui/components/ui/button";
import { ArrowRight } from "@multica/ui/icons";
import { COCKPIT_COPY } from "./copy";

export interface ApprovalPanelProps {
  issue: { identifier: string; title: string } | null;
  /** The gate and where approving it sends the task; null when there is none. */
  approval: { fromLabel: string; toLabel: string; handlerLabel: string } | null;
  blockedReason: "not_gate" | "no_next" | null;
  pending: boolean;
  onApprove: () => void;
}

export function ApprovalPanel({
  issue,
  approval,
  blockedReason,
  pending,
  onApprove,
}: ApprovalPanelProps) {
  const copy = COCKPIT_COPY.approve;
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-surface-border bg-surface p-3">
      <h2 className="text-label font-medium">{copy.title}</h2>
      {!issue ? (
        <p className="text-caption text-muted-foreground">{copy.empty}</p>
      ) : (
        <>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-caption text-muted-foreground">{issue.identifier}</span>
            <span className="line-clamp-2 text-body">{issue.title}</span>
          </div>
          {approval ? (
            <>
              <dl className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <dt className="shrink-0 text-caption text-muted-foreground">{copy.from}</dt>
                  <dd className="min-w-0 truncate text-body">{approval.fromLabel}</dd>
                </div>
                <div className="flex items-center gap-2">
                  <dt className="shrink-0 text-caption text-muted-foreground">{copy.to}</dt>
                  <dd className="flex min-w-0 items-center gap-1">
                    <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="truncate text-body">{approval.toLabel}</span>
                  </dd>
                </div>
                <div className="flex items-center gap-2">
                  <dt className="shrink-0 text-caption text-muted-foreground">{copy.handler}</dt>
                  <dd className="min-w-0 truncate text-body">{approval.handlerLabel}</dd>
                </div>
              </dl>
              <Button onClick={onApprove} disabled={pending} aria-busy={pending}>
                {pending ? copy.pending : copy.action}
              </Button>
            </>
          ) : (
            <p className="text-caption text-muted-foreground">
              {blockedReason === "no_next" ? copy.noNext : copy.notGate}
            </p>
          )}
        </>
      )}
    </section>
  );
}
