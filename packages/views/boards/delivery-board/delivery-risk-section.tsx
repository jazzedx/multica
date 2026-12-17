"use client";

import { useQuery } from "@tanstack/react-query";
import { deliveryRisksOptions } from "@multica/core/delivery";
import { useActorName } from "@multica/core/workspace/hooks";
import { AlertTriangle, ArrowRight } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import type { DeliveryRiskKind } from "@multica/core/types";

const KIND_STYLE: Record<DeliveryRiskKind, string> = {
  blocked: "bg-warning/15 text-warning",
  overdue: "bg-destructive/15 text-destructive",
  due_soon: "bg-brand/15 text-brand",
};

function priorityLabelKey(priority: string) {
  return priority === "urgent" || priority === "high" || priority === "medium" || priority === "low"
    ? (`priority_${priority}` as const)
    : ("priority_none" as const);
}


/**
 * The risk and blocker section at the top of the delivery board: open tasks
 * that are blocked, past their due date, or about to reach it. Blocked and
 * overdue lead, because those are what a manager has to act on first.
 */
export function DeliveryRiskSection({
  wsId,
  today,
  timeZone,
  onOpenIssue,
}: {
  wsId: string;
  today: string;
  timeZone?: string;
  onOpenIssue: (id: string) => void;
}) {
  const { t } = useBoardsT();
  const { getActorName } = useActorName();
  const query = useQuery(deliveryRisksOptions(wsId, today, timeZone));
  const items = query.data?.items ?? [];
  const counts = {
    blocked: items.filter((item) => item.kinds.includes("blocked")).length,
    overdue: items.filter((item) => item.kinds.includes("overdue")).length,
    due_soon: items.filter((item) => item.kinds.includes("due_soon")).length,
  };
  const cells: Array<[DeliveryRiskKind, number, string]> = [
    ["blocked", counts.blocked, "text-warning"],
    ["overdue", counts.overdue, "text-destructive"],
    ["due_soon", counts.due_soon, "text-brand"],
  ];

  return (
    <section
      className="overflow-hidden rounded-xl border border-destructive/20 bg-card"
      aria-label={t(($) => $.delivery.risk_section.title)}
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 px-4 py-3">
        <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden="true" />
        <div className="min-w-0">
          <h2 className="text-title-sm font-semibold">{t(($) => $.delivery.risk_section.title)}</h2>
          <p className="text-caption text-muted-foreground">{t(($) => $.delivery.risk_section.hint)}</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {cells.map(([kind, count, color]) => (
            <span
              key={kind}
              className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption"
            >
              <span className={cn("size-1.5 rounded-full bg-current", color)} aria-hidden="true" />
              {t(($) => $.delivery.risk_section[kind])}
              <b className={cn("tabular-nums", count > 0 && color)}>{count}</b>
            </span>
          ))}
        </div>
      </header>

      {query.isLoading ? (
        <div className="space-y-2 p-4">
          <Skeleton className="h-10 rounded-lg" />
          <Skeleton className="h-10 rounded-lg" />
          <p className="sr-only">{t(($) => $.delivery.risk_section.loading)}</p>
        </div>
      ) : query.isError && !query.data ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 px-4 py-4 text-caption text-destructive">
          {t(($) => $.delivery.risk_section.error)}
          <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
            {t(($) => $.delivery.risk_section.retry)}
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p className="px-4 py-5 text-caption text-muted-foreground">{t(($) => $.delivery.risk_section.empty)}</p>
      ) : (
        <ul className="max-h-80 overflow-y-auto">
          {items.map((item) => {
            const owner =
              item.assignee_type && item.assignee_id
                ? getActorName(item.assignee_type, item.assignee_id)
                : t(($) => $.delivery.unassigned);
            const dueText = !item.due_date
              ? "—"
              : item.kinds.includes("overdue")
                ? item.days_overdue === 1
                  ? t(($) => $.delivery.risk_section.overdue_single)
                  : t(($) => $.delivery.risk_section.overdue_days, { days: item.days_overdue })
                : item.days_left === 0
                  ? t(($) => $.delivery.risk_section.due_today)
                  : item.days_left === 1
                    ? t(($) => $.delivery.risk_section.due_tomorrow)
                    : t(($) => $.delivery.risk_section.due_in, { days: item.days_left });
            return (
              <li key={item.id} className="border-b border-border/50 last:border-b-0">
                <button
                  type="button"
                  onClick={() => onOpenIssue(item.id)}
                  aria-label={t(($) => $.delivery.risk_section.open, { identifier: item.identifier })}
                  className="flex w-full min-w-0 cursor-pointer items-center gap-3 px-4 py-2.5 text-left text-caption hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span className="flex shrink-0 flex-col items-start gap-1">
                    {item.kinds.map((kind) => (
                      <span key={kind} className={cn("rounded-full px-2 py-0.5 text-caption font-medium", KIND_STYLE[kind])}>
                        {t(($) => $.delivery.risk_section[kind])}
                      </span>
                    ))}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body">
                      <span className="mr-2 tabular-nums text-muted-foreground">{item.identifier}</span>
                      {item.title}
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-muted-foreground">
                      {item.project_title ? <span className="truncate">{item.project_title}</span> : null}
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
                        {item.due_date ? `${item.due_date} · ${dueText}` : "—"}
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
    </section>
  );
}
