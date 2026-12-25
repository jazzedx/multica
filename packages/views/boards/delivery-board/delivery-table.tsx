"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { deliveryGroupRisksOptions } from "@multica/core/delivery";
import type { DeliveryRiskItem, DeliveryRiskProjectCount, DeliveryRow, ProjectProgress } from "@multica/core/types";
import type { CollaborationIndex } from "../boards-model";
import { useBoardsT } from "../i18n";
import { DeliveryRowGroup, NO_PROJECT_GROUP_ID, NoProjectRowGroup, deliveryGrid } from "./delivery-row";
import { DeliveryRiskDrawer, type DeliveryRiskState } from "./delivery-risk-drawer";
import { NO_PROJECT_RISK_KEY, type DeliveryCtx } from "./delivery-model";

export function DeliveryTable({
  rows,
  ctx,
  canEdit,
  expandedId,
  editingId,
  index,
  risksByProject,
  riskCounts,
  riskState,
  riskScope,
  noProject,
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
  /** Exact risk counts per project id (no-project under NO_PROJECT_RISK_KEY). */
  riskCounts?: Map<string, DeliveryRiskProjectCount> | null;
  /** Loading / failed state of the risk list, so neither reads as "no risks". */
  riskState?: DeliveryRiskState;
  /** Where to read one group's full risk list when the shared list was capped. */
  riskScope?: { wsId: string; today: string; timeZone?: string };
  /** The 无项目 group: tasks outside every project, shown as a row beside the projects. */
  noProject?: {
    total: number;
    progress?: ProjectProgress;
    risks: DeliveryRiskItem[];
    isLoading: boolean;
    isError: boolean;
  };
  onToggle: (projectId: string) => void;
  onEdit: (projectId: string) => void;
  onCloseEdit: () => void;
  onOpenIssue: (id: string) => void;
}) {
  const { t } = useBoardsT();
  const [riskTarget, setRiskTarget] = useState<string | null>(null);
  const selectedProject = riskTarget
    ? rows.find((row) => row.project.id === riskTarget)
    : undefined;
  const drawerTitle =
    riskTarget === NO_PROJECT_GROUP_ID
      ? t(($) => $.delivery.risk_section.no_project)
      : (selectedProject?.project.title ?? "");
  const drawerItems =
    riskTarget === NO_PROJECT_GROUP_ID
      ? (noProject?.risks ?? [])
      : (risksByProject?.get(riskTarget ?? "") ?? []);
  const drawerCounts =
    riskTarget === NO_PROJECT_GROUP_ID
      ? riskCounts?.get(NO_PROJECT_RISK_KEY)
      : riskTarget
        ? riskCounts?.get(riskTarget)
        : undefined;
  // The shared list is capped workspace-wide, so a group can promise more
  // tasks than it carries; the drawer then reads that group on its own.
  const needsGroupRisks =
    riskTarget != null && !!riskScope && (drawerCounts?.total ?? 0) > drawerItems.length;
  const groupRisks = useQuery({
    ...deliveryGroupRisksOptions(
      riskScope?.wsId ?? "",
      riskScope?.today ?? "",
      riskTarget === NO_PROJECT_GROUP_ID ? null : riskTarget,
      riskScope?.timeZone,
    ),
    enabled: needsGroupRisks,
  });
  const groupItems = needsGroupRisks ? groupRisks.data?.items : undefined;
  return (
    <section className="overflow-hidden rounded-xl border bg-card" aria-label={t(($) => $.delivery.title)}>
      <div
        className={
          deliveryGrid + " hidden bg-surface-hover/40 py-2 text-caption text-muted-foreground @2xl:grid"
        }
      >
        <span className="pl-6">{t(($) => $.delivery.columns.title)}</span>
        <span>{t(($) => $.delivery.columns.risks)}</span>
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
          riskCounts={riskCounts?.get(row.project.id)}
          riskState={riskState}
          onOpenRisks={setRiskTarget}
          onToggle={onToggle}
          onEdit={onEdit}
          onCloseEdit={onCloseEdit}
          onOpenIssue={onOpenIssue}
        />
      ))}
      {noProject ? (
        <NoProjectRowGroup
          expanded={expandedId === NO_PROJECT_GROUP_ID}
          total={noProject.total}
          progress={noProject.progress}
          risks={noProject.risks}
          riskCounts={riskCounts?.get(NO_PROJECT_RISK_KEY)}
          riskState={riskState}
          index={index}
          isLoading={noProject.isLoading}
          isError={noProject.isError}
          onOpenRisks={setRiskTarget}
          onToggle={onToggle}
          onOpenIssue={onOpenIssue}
        />
      ) : null}
      <DeliveryRiskDrawer
        open={riskTarget != null}
        title={drawerTitle}
        items={groupItems ?? drawerItems}
        counts={drawerCounts}
        state={
          needsGroupRisks && !groupItems
            ? {
                isLoading: groupRisks.isPending && !groupRisks.isError,
                isError: groupRisks.isError,
                onRetry: () => void groupRisks.refetch(),
              }
            : undefined
        }
        onOpenChange={(open) => {
          if (!open) setRiskTarget(null);
        }}
        onOpenIssue={(id) => {
          setRiskTarget(null);
          onOpenIssue(id);
        }}
      />
    </section>
  );
}
