"use client";

import { Button } from "@multica/ui/components/ui/button";
import { ChevronRight, Lock, Pencil } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useActorName } from "@multica/core/workspace/hooks";
import type { DeliveryRow, Issue } from "@multica/core/types";
import { useBoardsT } from "../i18n";
import { EllipsisText } from "../ellipsis-text";
import type { CollaborationIndex } from "../boards-model";
import { DeliveryInlineEdit } from "./delivery-inline-edit";
import { DeliveryDrilldown } from "./delivery-drilldown";
import { BoardCompactProgress } from "./board-compact-progress";
import { isProgressActive, formatPlanRange, type RiskReason } from "./delivery-model";

/** The nine cells a project row and its drill-down share, so the two stay aligned. */
export const DELIVERY_COLUMN_COUNT = 9;

const DASH = "—";

/**
 * One project: its row, then its inline editor and drill-down as full-width
 * sub-rows below it. Grouping the three in one `<tbody>` is what keeps the
 * editor and the task list attached to the row they belong to, and lets both
 * span the table without a nested table.
 *
 * The plan dates, owner and progress all come from the project itself; only the
 * artifact, the target and the group are this board's own data, so a project
 * edited on its own page cannot fall out of step here.
 */
export function DeliveryRowGroup({
  row,
  riskReasons,
  editable,
  expanded,
  editing,
  index,
  nowIso,
  onToggle,
  onEdit,
  onCloseEdit,
  onOpenIssue,
}: {
  row: DeliveryRow;
  riskReasons: RiskReason[];
  editable: boolean;
  expanded: boolean;
  editing: boolean;
  index: CollaborationIndex | null;
  nowIso: string;
  onToggle: () => void;
  onEdit: () => void;
  onCloseEdit: () => void;
  onOpenIssue: (issue: Issue) => void;
}) {
  const { t } = useBoardsT();
  const { getActorName } = useActorName();
  const project = row.project;
  const progress = project.progress;
  const percent = progress?.percent ?? 0;
  const scope = progress?.scope ?? 0;
  const owner =
    project.lead_type && project.lead_id
      ? getActorName(project.lead_type, project.lead_id)
      : DASH;
  const category = row.delivery?.category_id ?? "";
  const categoryLabel = category
    ? t(($) => $.delivery.category[category as "pipeline" | "product" | "delivery" | "toolkit"])
    : t(($) => $.delivery.category.none);
  const riskTip = riskReasons
    .map((reason) => t(($) => $.delivery.risk[reason]))
    .join(" · ");

  return (
    <tbody className={cn("border-t border-border", editing && "bg-surface-hover/30")}>
      <tr className="align-middle transition-colors hover:bg-surface-hover/50">
        <td className="w-8 py-2.5 pl-3 pr-1">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls={`delivery-drill-${project.id}`}
            aria-label={t(($) => $.delivery.columns.toggle)}
            className="inline-grid size-5 place-items-center rounded-input text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRight
              className={cn("size-3.5 transition-transform", expanded && "rotate-90")}
              aria-hidden="true"
            />
          </button>
        </td>
        <td className="min-w-0 py-2.5 pr-3">
          <span className="block truncate font-medium">{project.title}</span>
          {riskReasons.length > 0 ? (
            <span
              className="mt-0.5 inline-flex items-center rounded-full bg-warning/15 px-1.5 text-caption text-warning-ink"
              title={riskTip}
            >
              {t(($) => $.delivery.risk.short)}
            </span>
          ) : null}
        </td>
        <td className="max-w-32 truncate py-2.5 pr-3 text-muted-foreground">{owner}</td>
        <td className="whitespace-nowrap py-2.5 pr-3 tabular-nums text-muted-foreground">
          {formatPlanRange(project.start_date, project.due_date)}
        </td>
        <td className="max-w-56 py-2.5 pr-3">
          {row.delivery?.delivery_artifact ? (
            <EllipsisText content={row.delivery.delivery_artifact} className="line-clamp-2">
              {row.delivery.delivery_artifact}
            </EllipsisText>
          ) : (
            <span className="text-muted-foreground">{DASH}</span>
          )}
        </td>
        <td className="max-w-56 py-2.5 pr-3">
          {row.delivery?.delivery_target ? (
            <EllipsisText content={row.delivery.delivery_target} className="line-clamp-2">
              {row.delivery.delivery_target}
            </EllipsisText>
          ) : (
            <span className="text-muted-foreground">{DASH}</span>
          )}
        </td>
        <td className="py-2.5 pr-3">
          {category ? (
            <span className="inline-flex items-center rounded-full bg-surface-hover px-1.5 py-0.5 whitespace-nowrap text-caption text-muted-foreground">
              {categoryLabel}
            </span>
          ) : (
            <span className="text-muted-foreground">{DASH}</span>
          )}
        </td>
        <td className="w-48 py-2.5 pr-3">
          <div className="flex flex-col gap-1">
            <span className="flex items-baseline gap-1.5">
              <span className="tabular-nums text-muted-foreground">{percent}%</span>
              <span className="truncate text-caption text-muted-foreground">
                {scope > 0
                  ? t(($) => $.delivery.progress.caption, {
                      done: String(progress?.completed ?? 0),
                      total: String(scope),
                    })
                  : t(($) => $.delivery.progress.no_tasks)}
              </span>
            </span>
            <BoardCompactProgress
              percent={percent}
              active={isProgressActive(progress)}
              label={t(($) => $.delivery.progress.aria, { percent: String(percent) })}
            />
          </div>
        </td>
        <td className="w-24 py-2.5 pr-4">
          {editable ? (
            <Button
              size="sm"
              variant={editing ? "secondary" : "brand"}
              onClick={onEdit}
              aria-pressed={editing}
              aria-label={t(($) => $.delivery.edit.button_aria, { title: project.title })}
            >
              <Pencil className="size-3.5" aria-hidden="true" />
              <span>{editing ? t(($) => $.delivery.edit.editing) : t(($) => $.delivery.edit.button)}</span>
            </Button>
          ) : (
            // Greying out is a hint, not a gate: the server re-checks every
            // write, so this button never sends one.
            <span title={t(($) => $.delivery.edit.locked)}>
              <Button
                size="sm"
                variant="ghost"
                disabled
                aria-disabled="true"
                aria-label={t(($) => $.delivery.edit.locked)}
              >
                <Lock className="size-3.5" aria-hidden="true" />
                <span>{t(($) => $.delivery.edit.button)}</span>
              </Button>
            </span>
          )}
        </td>
      </tr>

      {editing ? (
        <tr className="border-t border-border/60">
          <td colSpan={DELIVERY_COLUMN_COUNT} className="p-0">
            <DeliveryInlineEdit row={row} onClose={onCloseEdit} />
          </td>
        </tr>
      ) : null}

      {expanded ? (
        <tr id={`delivery-drill-${project.id}`} className="border-t border-border/60 bg-surface/60">
          <td colSpan={DELIVERY_COLUMN_COUNT} className="p-0">
            <DeliveryDrilldown
              project={project}
              index={index}
              nowIso={nowIso}
              onOpenIssue={onOpenIssue}
            />
          </td>
        </tr>
      ) : null}
    </tbody>
  );
}
