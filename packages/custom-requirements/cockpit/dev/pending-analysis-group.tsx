import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import type { WorkbenchRequirement } from "../workbench-model";
import { DEV_COPY } from "./copy";
import {
  PENDING_ANALYSIS_ITEM_LIMIT,
  pendingAnalysisDocsHref,
  pendingAnalysisStageLabel,
} from "./model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

export interface PendingAnalysisGroupProps {
  slug: string;
  projectId: string;
  /** 待分析通过需求（pendingAnalysisRequirements 的结果）。 */
  rows: readonly WorkbenchRequirement[];
  /** 复用 DevWorkbench 既有 openHref（navigation.push）；可缺省时不渲染入口。 */
  onOpenHref: (href: string | undefined) => void;
  /** 交付区卡片（完整说明）或概览区卡片（紧凑说明）；仅影响说明文案。 */
  variant?: "delivery" | "overview";
}

export function PendingAnalysisGroup({
  slug,
  projectId,
  rows,
  onOpenHref,
  variant = "delivery",
}: PendingAnalysisGroupProps) {
  if (rows.length === 0) return null;
  const visibleRows = rows.slice(0, PENDING_ANALYSIS_ITEM_LIMIT);
  const remaining = rows.length - visibleRows.length;

  return (
    <section
      aria-label={DEV_COPY.pendingAnalysisGroupTitle(rows.length)}
      data-pending-analysis-group
      data-pending-analysis-count={rows.length}
      data-variant={variant}
      className="rounded-xl border border-dashed bg-muted/30 p-4 text-muted-foreground"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-label font-semibold">
            {DEV_COPY.pendingAnalysisGroupTitle(rows.length)}
          </h3>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {DEV_COPY.pendingAnalysisHint}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-pending-analysis-go-docs
          onClick={() => onOpenHref(pendingAnalysisDocsHref(slug, projectId, rows[0]?.id))}
        >
          {DEV_COPY.pendingAnalysisGoDocs}
        </Button>
      </div>

      <div className="mt-3 grid gap-1.5">
        {visibleRows.map((row) => {
          const stage = pendingAnalysisStageLabel(row);
          return (
            <button
              key={row.id}
              type="button"
              data-pending-analysis-item={row.id}
              aria-label={DEV_COPY.pendingAnalysisItemLabel(row.id, row.title, stage)}
              onClick={() => onOpenHref(pendingAnalysisDocsHref(slug, projectId, row.id))}
              className={cn(
                "flex w-full min-w-0 items-center gap-2 rounded-md border border-dashed bg-background/60 px-2.5 py-1.5 text-left text-label text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                focusRing(),
              )}
            >
              <span className="shrink-0 font-mono text-caption">{row.id}</span>
              <span className="min-w-0 flex-1 truncate">{row.title}</span>
              <Badge variant="outline" className="shrink-0">
                {stage}
              </Badge>
            </button>
          );
        })}
      </div>

      {remaining > 0 ? (
        <p className="mt-2 text-caption">{DEV_COPY.pendingAnalysisMore(remaining)}</p>
      ) : null}
    </section>
  );
}
