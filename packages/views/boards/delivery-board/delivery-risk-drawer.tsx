"use client";

import { useActorName } from "@multica/core/workspace/hooks";
import type { DeliveryRiskItem, DeliveryRiskProjectCount } from "@multica/core/types";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@multica/ui/components/ui/sheet";
import { Button } from "@multica/ui/components/ui/button";
import { ArrowRight } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { RISK_KIND_STYLE, RiskKindBadges } from "./delivery-risk-section";
import { riskBadgeCounts } from "./delivery-model";

const RISK_KINDS = ["blocked", "overdue", "due_soon"] as const;

function priorityLabelKey(priority: string) {
  return priority === "urgent" || priority === "high" || priority === "medium" || priority === "low"
    ? (`priority_${priority}` as const)
    : ("priority_none" as const);
}

function dueText(
  t: ReturnType<typeof useBoardsT>["t"],
  item: DeliveryRiskItem,
) {
  if (!item.due_date) return "—";
  if (item.kinds.includes("overdue")) {
    return item.days_overdue === 1
      ? t(($) => $.delivery.risk_section.overdue_single)
      : t(($) => $.delivery.risk_section.overdue_days, { days: item.days_overdue });
  }
  if (item.days_left === 0) return t(($) => $.delivery.risk_section.due_today);
  if (item.days_left === 1) return t(($) => $.delivery.risk_section.due_tomorrow);
  return t(($) => $.delivery.risk_section.due_in, { days: item.days_left });
}

/**
 * The risk and blocker tasks of one project (or the 无项目 group), shown in a
 * right-side panel when the risk column is clicked.
 */
export function DeliveryRiskDrawer({
  open,
  title,
  items,
  counts: serverCounts,
  state,
  onOpenChange,
  onOpenIssue,
}: {
  open: boolean;
  title: string;
  items: DeliveryRiskItem[];
  /** The server's exact counts for this group, when it sends them. */
  counts?: DeliveryRiskProjectCount;
  /** The group's own list while it loads or after it failed. */
  state?: DeliveryRiskState;
  onOpenChange: (open: boolean) => void;
  onOpenIssue: (id: string) => void;
}) {
  const { t } = useBoardsT();
  const { getActorName } = useActorName();
  const counts = riskBadgeCounts(items, serverCounts);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className={cn(
          "flex flex-col gap-0 bg-background p-0",
          "sm:!max-w-none",
          "max-sm:data-[side=right]:!w-full max-sm:data-[side=right]:!max-w-full",
          "sm:data-[side=right]:!w-[38%] sm:data-[side=right]:!max-w-[38%]",
        )}
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pb-4 pt-4">
          <SheetHeader className="shrink-0 space-y-2 p-0 text-left">
            <SheetTitle className="pr-8">{t(($) => $.delivery.risk_drawer.title)}</SheetTitle>
            <p className="text-caption text-muted-foreground">
              {t(($) => $.delivery.risk_drawer.subtitle, { title, total: String(counts.total) })}
            </p>
            {counts.total > items.length ? (
              <p role="status" className="text-caption text-warning">
                {t(($) => $.delivery.risk_drawer.partial, {
                  shown: String(items.length),
                  total: String(counts.total),
                })}
              </p>
            ) : null}
            <span className="flex flex-wrap items-center gap-2 text-caption">
              {RISK_KINDS.map((kind) => (
                <span
                  key={kind}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium",
                    RISK_KIND_STYLE[kind],
                  )}
                >
                  {t(($) => $.delivery.risk_section[kind])}
                  <span className="tabular-nums">{counts[kind]}</span>
                </span>
              ))}
            </span>
          </SheetHeader>
          {items.length === 0 && state?.isError ? (
            <p role="alert" className="mt-6 flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
              {t(($) => $.delivery.risk_section.error)}
              <Button variant="outline" size="xs" onClick={state.onRetry}>
                {t(($) => $.delivery.risk_section.retry)}
              </Button>
            </p>
          ) : items.length === 0 && state?.isLoading ? (
            <p role="status" className="mt-6 text-caption text-muted-foreground">
              {t(($) => $.delivery.risk_section.loading)}
            </p>
          ) : items.length === 0 ? (
            // Counts that promise tasks never read as "no risks"; the partial
            // notice above already says how many could not be listed.
            counts.total === 0 ? (
              <p role="status" className="mt-6 text-caption text-muted-foreground">
                {t(($) => $.delivery.risk_section.empty)}
              </p>
            ) : null
          ) : (
            <ul className="mt-4 shrink-0 overflow-hidden rounded-lg border bg-card">
              {items.map((item) => {
                const owner =
                  item.assignee_type && item.assignee_id
                    ? getActorName(item.assignee_type, item.assignee_id)
                    : t(($) => $.delivery.unassigned);
                return (
                  <li key={item.id} className="border-b border-border/60 last:border-b-0">
                    <button
                      type="button"
                      onClick={() => onOpenIssue(item.id)}
                      aria-label={t(($) => $.delivery.risk_section.open, { identifier: item.identifier })}
                      className="flex w-full min-w-0 cursor-pointer items-center gap-3 px-3 py-2.5 text-left text-caption hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <RiskKindBadges kinds={item.kinds} />
                        </span>
                        <span className="mt-1 block break-words text-body">
                          <span className="mr-2 tabular-nums text-muted-foreground">{item.identifier}</span>
                          {item.title}
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-x-3 text-muted-foreground">
                          <span className="truncate">{owner}</span>
                          <span
                            className={
                              item.kinds.includes("overdue")
                                ? "text-destructive"
                                : item.kinds.includes("due_soon")
                                  ? "text-brand"
                                  : "text-muted-foreground"
                            }
                          >
                            {item.due_date ? `${item.due_date} · ${dueText(t, item)}` : "—"}
                          </span>
                          <span>
                            {t(($) => $.delivery.risk_section.priority)}:{" "}
                            {t(($) => $.delivery.risk_section[priorityLabelKey(item.priority)])}
                          </span>
                        </span>
                      </span>
                      <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** The risk counts cell in the delivery table: blocked, overdue and due soon. */
/** Whether the risk list behind the counts could be read at all. */
export type DeliveryRiskState = {
  isLoading: boolean;
  /** The risk list failed and there is nothing to show. */
  isError: boolean;
  onRetry: () => void;
};

export function DeliveryRiskCounts({
  title,
  items,
  counts: serverCounts,
  state,
  onClick,
}: {
  title: string;
  items: DeliveryRiskItem[];
  /** The server's exact counts for this group, when it sends them. */
  counts?: DeliveryRiskProjectCount;
  /** A list that is loading or failed must not read as "no risks". */
  state?: DeliveryRiskState;
  onClick: () => void;
}) {
  const { t } = useBoardsT();
  if (state?.isError) {
    return (
      <span role="alert" className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
        <span aria-hidden="true">—</span>
        {t(($) => $.delivery.risk_section.error)}
        <Button variant="outline" size="xs" onClick={state.onRetry}>
          {t(($) => $.delivery.risk_section.retry)}
        </Button>
      </span>
    );
  }
  if (state?.isLoading) {
    return (
      <span role="status" className="text-caption text-muted-foreground">
        {t(($) => $.delivery.risk_section.loading)}
      </span>
    );
  }
  const counts = riskBadgeCounts(items, serverCounts);
  const total = counts.total;
  if (total === 0) {
    return <span className="text-muted-foreground">{t(($) => $.delivery.risk_drawer.none)}</span>;
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t(($) => $.delivery.risk_drawer.open, { title, total: String(total) })}
      className="flex w-full min-w-0 cursor-pointer flex-col items-start gap-1 rounded-input text-left focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex flex-wrap items-center gap-1.5 text-caption">
        {RISK_KINDS.map((kind) => (
          <span
            key={kind}
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium",
              counts[kind] > 0 ? RISK_KIND_STYLE[kind] : "bg-surface-hover text-muted-foreground",
            )}
          >
            {t(($) => $.delivery.risk_section[kind])}
            <span className="tabular-nums">{counts[kind]}</span>
          </span>
        ))}
      </span>
      {total > items.length ? (
        <span className="text-caption text-warning">
          {t(($) => $.delivery.risk_drawer.partial, { shown: String(items.length), total: String(total) })}
        </span>
      ) : null}
    </button>
  );
}
