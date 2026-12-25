"use client";

import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import type { DeliveryRiskKind } from "@multica/core/types";

export const RISK_KIND_STYLE: Record<DeliveryRiskKind, string> = {
  blocked: "bg-warning/15 text-warning",
  overdue: "bg-destructive/15 text-destructive",
  due_soon: "bg-brand/15 text-brand",
};

/** The risk and blocker labels of one task, shown inline on its row. */
export function RiskKindBadges({ kinds }: { kinds: readonly DeliveryRiskKind[] }) {
  const { t } = useBoardsT();
  if (kinds.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {kinds.map((kind) => (
        <span
          key={kind}
          className={cn("rounded-full px-2 py-0.5 text-caption font-medium", RISK_KIND_STYLE[kind])}
        >
          {t(($) => $.delivery.risk_section[kind])}
        </span>
      ))}
    </span>
  );
}
