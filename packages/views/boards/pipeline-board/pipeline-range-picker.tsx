"use client";

import { Input } from "@multica/ui/components/ui/input";
import { BoardSelect } from "../../common/board-select";
import { usePipelineFilters } from "./pipeline-filters";
import { useBoardsT } from "../i18n";

const PRESETS = ["7", "30", "3", "1"] as const;
export type PipelineRangePreset = (typeof PRESETS)[number] | "custom";

export function parsePipelineRangePeriod(period: string): PipelineRangePreset {
  return PRESETS.find((value) => value === period) ?? "custom";
}

/**
 * Range picker shared with the retired code activity page: the four presets
 * plus a custom calendar range, written to the same `days`/`since`/`until`
 * filters the pipeline already reads.
 */
export function PipelineRangePicker({
  period,
  onPeriodChange,
}: {
  period: string;
  onPeriodChange: (days: string) => void;
}) {
  const { t } = useBoardsT();
  const { sinceDate, untilDate, update } = usePipelineFilters();
  const value = parsePipelineRangePeriod(period);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <BoardSelect
        ariaLabel={t(($) => $.pipeline.range_label)}
        matchTriggerWidth={false}
        value={value}
        onChange={(next) => {
          if (next === "custom") {
            update({ days: "custom", since: sinceDate, until: untilDate });
            return;
          }
          onPeriodChange(next);
        }}
        options={[
          { value: "7", label: t(($) => $.pipeline.range_7d) },
          { value: "30", label: t(($) => $.pipeline.range_30d) },
          { value: "3", label: t(($) => $.pipeline.range_3d) },
          { value: "1", label: t(($) => $.pipeline.range_1d) },
          { value: "custom", label: t(($) => $.pipeline.range_custom) },
        ]}
      />
      {value === "custom" ? (
        <>
          <Input
            type="date"
            aria-label={t(($) => $.pipeline.range_start)}
            className="h-7 w-42 md:text-label"
            value={sinceDate}
            max={untilDate}
            onChange={(event) =>
              update({
                days: "custom",
                since: event.target.value || sinceDate,
                until: untilDate,
              })
            }
          />
          <span className="text-caption text-muted-foreground" aria-hidden>
            —
          </span>
          <Input
            type="date"
            aria-label={t(($) => $.pipeline.range_end)}
            className="h-7 w-42 md:text-label"
            value={untilDate}
            min={sinceDate}
            onChange={(event) =>
              update({
                days: "custom",
                since: sinceDate,
                until: event.target.value || untilDate,
              })
            }
          />
        </>
      ) : null}
    </div>
  );
}
