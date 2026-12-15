"use client";

import { SegmentedToggle } from "../../common/segmented-toggle";
import { useBoardsT } from "../i18n";

const PRESETS = ["7", "30"] as const;
export type PipelineRangePreset = (typeof PRESETS)[number];

export function parsePipelineRangePeriod(period: string): PipelineRangePreset {
  return period === "30" ? "30" : "7";
}

export function PipelineRangePicker({
  period,
  onPeriodChange,
}: {
  period: string;
  onPeriodChange: (days: string) => void;
}) {
  const { t } = useBoardsT();
  const value = parsePipelineRangePeriod(period);

  return (
    <SegmentedToggle
      size="board"
      value={value}
      options={[
        ["7", t(($) => $.pipeline.range_7d)],
        ["30", t(($) => $.pipeline.range_30d)],
      ]}
      onChange={(days) => onPeriodChange(days)}
      aria-label={t(($) => $.pipeline.range_label)}
    />
  );
}