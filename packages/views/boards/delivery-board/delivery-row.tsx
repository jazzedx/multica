"use client";

import type { DeliveryRiskItem, DeliveryRiskProjectCount, DeliveryRow, ProjectProgress } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@multica/ui/components/ui/collapsible";
import { ChevronRight, Lock, Pencil } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import type { CollaborationIndex } from "../boards-model";
import { DeliveryInlineEdit } from "./delivery-inline-edit";
import { DeliveryDrilldown } from "./delivery-drilldown";
import { BoardCompactProgress } from "./board-compact-progress";
import { DeliveryRiskCounts, type DeliveryRiskState } from "./delivery-risk-drawer";
import {
  dayDifference,
  formatPlanRange,
  isProgressActive,
  ruleRisk,
  nearDeadline,
  toneOf,
  type DeliveryCtx,
} from "./delivery-model";

export const deliveryGrid =
  "grid-cols-2 items-center gap-x-4 gap-y-2 px-3 @xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.85fr)] @xl:px-4";

function DeliveryRisk({ row, ctx }: { row: DeliveryRow; ctx: DeliveryCtx }) {
  const { t } = useBoardsT();
  const { project, health } = row;
  const risks = ruleRisk(row, ctx);
  const tone = toneOf(row);
  const flags: [string, string][] = [];
  if (tone === "cancelled") flags.push([t(($) => $.delivery.risk.cancelled), "text-muted-foreground"]);
  else if (tone === "done") flags.push([t(($) => $.delivery.risk.done), "text-success"]);
  else {
    if (risks.includes("overdue") && project.due_date) {
      const days = dayDifference(ctx.today, project.due_date);
      flags.push([
        days === 1 ? t(($) => $.delivery.risk.late_one_day) : t(($) => $.delivery.risk.late, { days }),
        "text-destructive",
      ]);
    }
    const deadline = nearDeadline(row, ctx);
    if (deadline) flags.push([t(($) => $.delivery.risk[deadline]), "text-warning"]);
    if (health.blocked_issues)
      flags.push([t(($) => $.delivery.risk.blocked, { total: health.blocked_issues }), "text-warning"]);
    if (health.failed_issues)
      flags.push([t(($) => $.delivery.risk.failed, { total: health.failed_issues }), "text-destructive"]);
    if (health.awaiting_me) flags.push([t(($) => $.delivery.kpi.mine), "text-brand"]);
    if (health.unavailable) flags.push([t(($) => $.delivery.risk.unknown), "text-warning"]);
    if (!project.progress?.scope)
      flags.push([
        project.progress?.cancelled
          ? t(($) => $.delivery.risk.all_cancelled)
          : t(($) => $.delivery.risk.unplanned),
        risks.includes("started_without_task") ? "text-warning" : "text-muted-foreground",
      ]);
    if (project.status === "paused") flags.push([t(($) => $.delivery.risk.paused), "text-muted-foreground"]);
  }
  if (!flags.length) flags.push([t(($) => $.delivery.risk.ongoing), "text-muted-foreground"]);
  return (
    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption">
      {flags.map(([label, style]) => (
        <span key={label} className={cn("inline-flex items-center gap-1", style)}>
          <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
          {label}
        </span>
      ))}
    </span>
  );
}

export function DeliveryRowGroup({
  row,
  ctx,
  editable,
  expanded,
  editing,
  index,
  risks = [],
  riskCounts,
  riskState,
  onOpenRisks,
  onToggle,
  onEdit,
  onCloseEdit,
  onOpenIssue,
}: {
  row: DeliveryRow;
  ctx: DeliveryCtx;
  editable: boolean;
  expanded: boolean;
  editing: boolean;
  index: CollaborationIndex | null;
  risks?: DeliveryRiskItem[];
  riskCounts?: DeliveryRiskProjectCount;
  riskState?: DeliveryRiskState;
  onOpenRisks: (id: string) => void;
  onToggle: (id: string) => void;
  onEdit: (id: string) => void;
  onCloseEdit: () => void;
  onOpenIssue: (id: string) => void;
}) {
  const { t } = useBoardsT();
  const { project, delivery } = row;
  const progress = project.progress;
  const tone = toneOf(row);
  const closed = tone === "done" || tone === "cancelled";
  const category = delivery?.category_id;
  const categoryLabel =
    category === "pipeline" || category === "product" || category === "delivery" || category === "toolkit"
      ? t(($) => $.delivery.category[category])
      : t(($) => $.delivery.category.none);

  return (
    <Collapsible
      open={expanded}
      onOpenChange={() => onToggle(project.id)}
      className="border-t border-border first:border-t-0"
    >
      <div
        className={cn(
          deliveryGrid,
          "grid py-3 text-caption transition-colors hover:bg-surface-hover/40",
          expanded && "bg-brand/5",
        )}
      >
        <CollapsibleTrigger
          className="col-span-2 flex min-w-0 cursor-pointer items-center gap-2 rounded-input text-left focus-visible:ring-2 focus-visible:ring-ring @xl:col-span-1"
          aria-label={t(($) => $.delivery.columns.toggle, { title: project.title })}
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
          />
          <span className="min-w-0">
            <span className="block break-words text-body font-medium text-foreground">{project.title}</span>
            <DeliveryRisk row={row} ctx={ctx} />
          </span>
        </CollapsibleTrigger>
        <div className="col-span-2 min-w-0 pl-6 @xl:col-span-1 @xl:pl-0">
          <DeliveryRiskCounts
            title={project.title}
            items={risks}
            counts={riskCounts}
            state={riskState}
            onClick={() => onOpenRisks(project.id)}
          />
        </div>
        {progress?.scope ? (
          <div className="col-span-2 grid min-w-0 gap-1.5 pl-6 @xl:col-span-1 @xl:pl-0">
            <span className="tabular-nums">
              {t(($) => $.delivery.progress.caption, { done: progress.completed, total: progress.scope })}
            </span>
            <BoardCompactProgress
              percent={progress.percent}
              active={!closed && isProgressActive(progress)}
              label={t(($) => $.delivery.progress.aria, { percent: progress.percent })}
            />
          </div>
        ) : (
          <span className="col-span-2 pl-6 text-muted-foreground @xl:col-span-1 @xl:pl-0">
            {progress?.cancelled
              ? t(($) => $.delivery.progress.excluded)
              : t(($) => $.delivery.progress.no_tasks)}
          </span>
        )}
      </div>
      <CollapsibleContent className="bg-surface-hover/30">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-caption">
          <dl className="grid min-w-0 flex-1 basis-96 gap-3 @lg:grid-cols-2 @3xl:grid-cols-4">
            {[
              [t(($) => $.delivery.columns.artifact), delivery?.delivery_artifact],
              [t(($) => $.delivery.columns.target), delivery?.delivery_target],
              [t(($) => $.delivery.columns.category), categoryLabel],
              [t(($) => $.delivery.columns.plan), formatPlanRange(project.start_date, project.due_date)],
            ].map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="mb-1 text-muted-foreground">{label}</dt>
                <dd className="break-words">{value || "—"}</dd>
              </div>
            ))}
          </dl>
          <Button
            variant="outline"
            size="sm"
            disabled={!editable}
            aria-disabled={!editable}
            aria-label={
              editable
                ? t(($) => $.delivery.edit.button_aria, { title: project.title })
                : t(($) => $.delivery.edit.locked)
            }
            title={editable ? undefined : t(($) => $.delivery.edit.locked)}
            onClick={() => onEdit(project.id)}
          >
            {editable ? <Pencil /> : <Lock />}
            {editing ? t(($) => $.delivery.edit.editing) : t(($) => $.delivery.edit.button)}
          </Button>
        </div>
        {editing && editable ? <DeliveryInlineEdit row={row} onClose={onCloseEdit} /> : null}
        <DeliveryDrilldown project={project} index={index} risks={risks} onOpenIssue={onOpenIssue} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Key used in the board's expanded state for the 无项目 group. */
export const NO_PROJECT_GROUP_ID = "__no_project__";

/**
 * The "无项目" group, rendered as a regular row in the project table so tasks
 * without a project sit beside the project groups and expand in place instead
 * of living in a separate card below the table. It lists every task outside a
 * project, like a project row lists its own tasks, with risk labels inline.
 */
export function NoProjectRowGroup({
  expanded,
  total,
  progress,
  risks,
  riskCounts,
  riskState,
  index,
  isLoading,
  isError,
  onOpenRisks,
  onToggle,
  onOpenIssue,
}: {
  expanded: boolean;
  total: number;
  progress?: ProjectProgress;
  risks: DeliveryRiskItem[];
  riskCounts?: DeliveryRiskProjectCount;
  riskState?: DeliveryRiskState;
  index: CollaborationIndex | null;
  isLoading: boolean;
  isError: boolean;
  onOpenRisks: (id: string) => void;
  onToggle: (id: string) => void;
  onOpenIssue: (id: string) => void;
}) {
  const { t } = useBoardsT();
  return (
    <Collapsible
      open={expanded}
      onOpenChange={() => onToggle(NO_PROJECT_GROUP_ID)}
      className="border-t border-border first:border-t-0"
    >
      <div
        className={cn(
          deliveryGrid,
          "grid py-3 text-caption transition-colors hover:bg-surface-hover/40",
          expanded && "bg-brand/5",
        )}
      >
        <CollapsibleTrigger
          className="col-span-2 flex min-w-0 cursor-pointer items-center gap-2 rounded-input text-left focus-visible:ring-2 focus-visible:ring-ring @xl:col-span-1"
          aria-label={t(($) => $.delivery.risk_section.no_project)}
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
          />
          <span className="min-w-0">
            <span className="block break-words text-body font-medium text-foreground">
              {t(($) => $.delivery.risk_section.no_project)}
            </span>
            <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption">
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
                {t(($) => $.delivery.risk_section.no_project_hint)}
              </span>
            </span>
          </span>
        </CollapsibleTrigger>
        <div className="col-span-2 min-w-0 pl-6 @xl:col-span-1 @xl:pl-0">
          <DeliveryRiskCounts
            title={t(($) => $.delivery.risk_section.no_project)}
            items={risks}
            counts={riskCounts}
            state={riskState}
            onClick={() => onOpenRisks(NO_PROJECT_GROUP_ID)}
          />
        </div>
        <div className="col-span-2 min-w-0 pl-6 @xl:col-span-1 @xl:pl-0">
          {isError && total === 0 ? (
            <span className="text-muted-foreground">{t(($) => $.delivery.risk_section.error)}</span>
          ) : isLoading && total === 0 ? (
            <span className="text-muted-foreground">{t(($) => $.delivery.risk_section.loading)}</span>
          ) : progress?.scope ? (
            <div className="grid min-w-0 gap-1.5">
              <span className="tabular-nums">
                {t(($) => $.delivery.progress.caption, { done: progress.completed, total: progress.scope })}
              </span>
              <BoardCompactProgress
                percent={progress.percent}
                active={isProgressActive(progress)}
                label={t(($) => $.delivery.progress.aria, { percent: progress.percent })}
              />
            </div>
          ) : progress ? (
            <span className="text-muted-foreground">
              {progress.cancelled
                ? t(($) => $.delivery.progress.excluded)
                : t(($) => $.delivery.progress.no_tasks)}
            </span>
          ) : (
            <span className="tabular-nums">
              {t(($) => $.delivery.risk_section.no_project_count, { total })}
            </span>
          )}
        </div>
      </div>
      <CollapsibleContent className="bg-surface-hover/30">
        <DeliveryDrilldown risks={risks} index={index} onOpenIssue={onOpenIssue} />
      </CollapsibleContent>
    </Collapsible>
  );
}
