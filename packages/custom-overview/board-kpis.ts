import type { CompanyUsageModel } from "@multica/core/company-usage";
import { formatEstimatedCostUsd } from "@multica/views/runtimes/utils";
import type { AiDeliveryKpi } from "./ai-delivery-board/ai-delivery-board-model";
import { totalModelCost } from "./platform-board/platform-board-model";

/**
 * Prices the shared KPI band's cost cell with the reference rate table. The
 * server sends the model rows and the merged count; the three boards show the
 * same period cost, cumulative cost and cost per merged change (VTX-599).
 */
export function enrichBoardCostKpi(
  kpis: readonly AiDeliveryKpi[],
  periodModels: readonly CompanyUsageModel[] | null,
  totalModels: readonly CompanyUsageModel[] | null,
  periodMerged: number,
): AiDeliveryKpi[] {
  const periodCost = totalModelCost(periodModels);
  const totalCost = totalModelCost(totalModels);
  const perMerge =
    periodCost != null && periodMerged > 0 ? formatEstimatedCostUsd(periodCost / periodMerged) : "—";
  return kpis.map((kpi) => {
    if (kpi.key !== "cost") return kpi;
    return {
      ...kpi,
      value: periodCost == null ? "—" : formatEstimatedCostUsd(periodCost),
      unit: undefined,
      side: [
        { label: "累计费用", value: totalCost == null ? "—" : formatEstimatedCostUsd(totalCost) },
        { label: "单次合入", value: perMerge },
      ],
    };
  });
}
