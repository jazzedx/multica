"use client";

import { useActorName } from "@multica/core/workspace/hooks";
import { AlertTriangle, ArrowRight } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import type { DeliveryRiskItem, DeliveryRiskKind } from "@multica/core/types";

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

/** One risk task. Used inside a project's expanded panel and the 无项目 group. */
export function RiskTaskItem({
  item,
  compact = false,
  onOpenIssue,
}: {
  item: DeliveryRiskItem;
  compact?: boolean;
  onOpenIssue: (id: string) => void;
}) {
  const { t } = useBoardsT();
  const { getActorName } = useActorName();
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
    <li className="border-b border-border/50 last:border-b-0">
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
            {!compact && item.project_title ? <span className="truncate">{item.project_title}</span> : null}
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
}

/** The risk and blocker tasks that belong to one project, shown when its row expands. */
export function ProjectRiskList({
  items,
  onOpenIssue,
}: {
  items: DeliveryRiskItem[];
  onOpenIssue: (id: string) => void;
}) {
  const { t } = useBoardsT();
  if (items.length === 0) return null;
  return (
    <div className="mx-4 mb-3 overflow-hidden rounded-lg border border-destructive/20 bg-card">
      <header className="flex items-center gap-2 border-b border-border/60 px-3 py-2 text-caption">
        <AlertTriangle className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
        <span className="font-medium">{t(($) => $.delivery.risk_section.title)}</span>
        <span className="text-muted-foreground">{items.length}</span>
      </header>
      <ul className="max-h-64 overflow-y-auto">
        {items.map((item) => (
          <RiskTaskItem key={item.id} item={item} compact onOpenIssue={onOpenIssue} />
        ))}
      </ul>
    </div>
  );
}

/**
 * Risk and blocker tasks whose project is missing or invisible, rendered inside
 * the "无项目" row's expanded panel. Uses the same list layout as a project's
 * task drilldown so the row reads as one more project row.
 */
export function NoProjectRiskContent({
  items,
  isLoading,
  isError,
  onRetry,
  onOpenIssue,
}: {
  items: DeliveryRiskItem[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  onOpenIssue: (id: string) => void;
}) {
  const { t } = useBoardsT();
  const { getActorName } = useActorName();
  if (isLoading && items.length === 0) {
    return (
      <p role="status" className="px-4 py-3 text-caption text-muted-foreground">
        {t(($) => $.delivery.risk_section.loading)}
      </p>
    );
  }
  if (isError && items.length === 0) {
    return (
      <section className="border-t border-border/60">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-caption">
          <span role="alert" className="text-destructive">
            {t(($) => $.delivery.risk_section.error)}
          </span>
          <Button size="sm" variant="outline" onClick={onRetry}>
            {t(($) => $.delivery.risk_section.retry)}
          </Button>
        </div>
      </section>
    );
  }
  if (items.length === 0) {
    return (
      <p role="status" className="px-4 py-3 text-caption text-muted-foreground">
        {t(($) => $.delivery.risk_section.empty)}
      </p>
    );
  }
  return (
    <section aria-label={t(($) => $.delivery.risk_section.title)} className="border-t border-border/60">
      <ul>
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
            <li key={item.id} className="border-b border-border/60">
              <button
                type="button"
                onClick={() => onOpenIssue(item.id)}
                aria-label={t(($) => $.delivery.risk_section.open, { identifier: item.identifier })}
                className="grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 px-3 py-2 text-left text-caption hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @2xl:grid-cols-[auto_minmax(0,1fr)_minmax(5rem,18%)_minmax(5rem,15%)] @2xl:gap-x-4 @2xl:px-6"
              >
                <span className="flex shrink-0 flex-col items-start gap-1">
                  {item.kinds.map((kind) => (
                    <span
                      key={kind}
                      className={cn("rounded-full px-2 py-0.5 text-caption font-medium", KIND_STYLE[kind])}
                    >
                      {t(($) => $.delivery.risk_section[kind])}
                    </span>
                  ))}
                </span>
                <span className="min-w-0 break-words">
                  <span className="mr-2 tabular-nums text-muted-foreground">{item.identifier}</span>{" "}
                  <span>{item.title}</span>
                </span>
                <span className="col-start-2 truncate text-muted-foreground @2xl:col-auto">{owner}</span>
                <span className="col-start-3 row-start-1 flex max-w-40 flex-col gap-1 @2xl:col-auto @2xl:row-auto">
                  <span className="flex items-baseline gap-1.5 tabular-nums">
                    {item.due_date ? (
                      <>
                        <span className="text-muted-foreground">{item.due_date}</span>
                        <span
                          className={
                            item.kinds.includes("overdue")
                              ? "text-destructive"
                              : item.kinds.includes("due_soon")
                                ? "text-brand"
                                : "text-muted-foreground"
                          }
                        >
                          {dueText}
                        </span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
