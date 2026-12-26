"use client";

import { Badge } from "@multica/ui/components/ui/badge";
import { cn } from "@multica/ui/lib/utils";
import type { ChainStageResult } from "./model";

/**
 * MULT-261: one stage badge and one stage trail shared by all workbenches, so
 * the same requirement cannot show two different stage names in two places.
 * The visible badge text is the stage name only; the trace back to the
 * underlying pipeline node / gate lives in title, aria-label and the trail.
 */

export function stageAccessibleLabel(stage: ChainStageResult, showBlocked = true): string {
  const blocked = stage.blocked && showBlocked;
  return `当前阶段：${stage.label}${blocked ? "（阻塞）" : ""} · ${stage.traceHint} · 工位：${stage.station} · 下一步：${stage.nextAction}`;
}

export function RequirementStageBadge({
  stage,
  size = "sm",
  showBlocked = true,
  className,
}: {
  stage: ChainStageResult;
  size?: "sm" | "md";
  showBlocked?: boolean;
  className?: string;
}) {
  const blocked = stage.blocked && showBlocked;
  const visibleText = blocked ? `${stage.label} · 阻塞` : stage.label;
  const accessibleLabel = stageAccessibleLabel(stage, showBlocked);
  return (
    <Badge
      variant={blocked ? "destructive" : "outline"}
      title={accessibleLabel}
      aria-label={accessibleLabel}
      data-chain-stage={stage.key}
      data-stage-trace-kind={stage.trace.kind}
      data-stage-trace-key={stage.trace.kind === "none" ? "" : stage.trace.key}
      data-stage-blocked={blocked}
      className={cn("whitespace-nowrap", size === "md" && "text-label", className)}
    >
      {visibleText}
    </Badge>
  );
}

export function RequirementStageTrail({
  stage,
  ownerLabel,
  className,
}: {
  stage: ChainStageResult;
  ownerLabel?: string;
  className?: string;
}) {
  const station = ownerLabel?.trim() ? `${stage.station} · ${ownerLabel.trim()}` : stage.station;
  const rows: Array<[string, string]> = [
    ["当前阶段", stage.blocked ? `${stage.label}（阻塞）` : stage.label],
    ["底层节点或门禁", stage.traceHint],
    ["工位·负责人", station],
    ["下一步动作", stage.nextAction],
  ];
  return (
    <dl
      data-stage-trail
      data-chain-stage={stage.key}
      className={cn("grid grid-cols-1 gap-x-3 gap-y-1 text-caption sm:grid-cols-2", className)}
    >
      {rows.map(([term, description]) => (
        <div key={term} className="min-w-0">
          <dt className="text-muted-foreground">{term}</dt>
          <dd className="min-w-0 break-words">{description}</dd>
        </div>
      ))}
    </dl>
  );
}
