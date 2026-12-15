"use client";

import type { DeliveryRow, Issue } from "@multica/core/types";
import type { CollaborationIndex } from "../boards-model";
import { useBoardsT } from "../i18n";
import { DeliveryRowGroup } from "./delivery-row";
import type { DeliveryCtx, RiskReason } from "./delivery-model";
import { ruleRisk } from "./delivery-model";

/**
 * The total table. Nine columns, one `<tbody>` per project so a row's editor
 * and drill-down travel with it; there is no separate header for the expanded
 * task list — the columns line up with the project row above on purpose.
 */
export function DeliveryTable({
  rows,
  ctx,
  canEdit,
  expandedIds,
  editingId,
  index,
  nowIso,
  onToggle,
  onEdit,
  onCloseEdit,
  onOpenIssue,
}: {
  rows: DeliveryRow[];
  ctx: DeliveryCtx;
  canEdit: (row: DeliveryRow) => boolean;
  expandedIds: ReadonlySet<string>;
  editingId: string | null;
  index: CollaborationIndex | null;
  nowIso: string;
  onToggle: (projectId: string) => void;
  onEdit: (projectId: string) => void;
  onCloseEdit: () => void;
  onOpenIssue: (issue: Issue) => void;
}) {
  const { t } = useBoardsT();

  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <table className="w-full min-w-[1000px] border-collapse text-caption">
        <thead className="sticky top-0 z-[1] bg-card shadow-[0_1px_0_var(--border)]">
          <tr className="text-left text-muted-foreground">
            <th scope="col" className="w-8 py-2 pl-3 pr-1" aria-label={t(($) => $.delivery.columns.toggle)} />
            <th scope="col" className="py-2 pr-3 font-medium">
              {t(($) => $.delivery.columns.title)}
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              {t(($) => $.delivery.columns.owner)}
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              {t(($) => $.delivery.columns.plan)}
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              {t(($) => $.delivery.columns.artifact)}
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              {t(($) => $.delivery.columns.target)}
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              {t(($) => $.delivery.columns.category)}
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              {t(($) => $.delivery.columns.progress)}
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              {t(($) => $.delivery.columns.actions)}
            </th>
          </tr>
        </thead>
        {rows.map((row) => {
          const reasons: RiskReason[] = ruleRisk(row, ctx);
          return (
            <DeliveryRowGroup
              key={row.project.id}
              row={row}
              riskReasons={reasons}
              editable={canEdit(row)}
              expanded={expandedIds.has(row.project.id)}
              editing={editingId === row.project.id}
              index={index}
              nowIso={nowIso}
              onToggle={() => onToggle(row.project.id)}
              onEdit={() => onEdit(row.project.id)}
              onCloseEdit={onCloseEdit}
              onOpenIssue={onOpenIssue}
            />
          );
        })}
      </table>
    </div>
  );
}
