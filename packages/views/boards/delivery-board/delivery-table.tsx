"use client";

import type { DeliveryRiskItem, DeliveryRow } from "@multica/core/types";
import type { CollaborationIndex } from "../boards-model";
import { useBoardsT } from "../i18n";
import { DeliveryRowGroup, deliveryGrid } from "./delivery-row";
import type { DeliveryCtx } from "./delivery-model";

export function DeliveryTable({
  rows,
  ctx,
  canEdit,
  expandedId,
  editingId,
  index,
  risksByProject,
  onToggle,
  onEdit,
  onCloseEdit,
  onOpenIssue,
}: {
  rows: DeliveryRow[];
  ctx: DeliveryCtx;
  canEdit: (row: DeliveryRow) => boolean;
  expandedId: string | null;
  editingId: string | null;
  index: CollaborationIndex | null;
  risksByProject?: Map<string, DeliveryRiskItem[]>;
  onToggle: (projectId: string) => void;
  onEdit: (projectId: string) => void;
  onCloseEdit: () => void;
  onOpenIssue: (id: string) => void;
}) {
  const { t } = useBoardsT();
  return (
    <section className="overflow-hidden rounded-xl border bg-card" aria-label={t(($) => $.delivery.title)}>
      <div
        className={
          deliveryGrid + " hidden bg-surface-hover/40 py-2 text-caption text-muted-foreground @2xl:grid"
        }
      >
        <span className="pl-6">{t(($) => $.delivery.columns.title)}</span>
        <span>{t(($) => $.delivery.columns.owner)}</span>
        <span>{t(($) => $.delivery.columns.progress)}</span>
        <span>{t(($) => $.delivery.columns.next)}</span>
      </div>
      {rows.map((row) => (
        <DeliveryRowGroup
          key={row.project.id}
          row={row}
          ctx={ctx}
          editable={canEdit(row)}
          expanded={expandedId === row.project.id}
          editing={editingId === row.project.id}
          index={index}
          risks={risksByProject?.get(row.project.id) ?? []}
          onToggle={onToggle}
          onEdit={onEdit}
          onCloseEdit={onCloseEdit}
          onOpenIssue={onOpenIssue}
        />
      ))}
    </section>
  );
}
