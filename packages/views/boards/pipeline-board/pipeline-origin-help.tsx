"use client";

import { useBoardsT } from "../i18n";
import { BoardHelpTooltip } from "../board-help-tooltip";

/**
 * The `?` beside the agent-share figure and the daily chart. It carries the
 * counting rules in full: the figure is easy to read and easy to misread.
 * The chart variant adds the two categories the share does not show.
 */
export function PipelineOriginHelp() {
  const { t } = useBoardsT();
  const lines = [
    t(($) => $.pipeline.origin_help.scope),
    t(($) => $.pipeline.origin_help.multica),
    t(($) => $.pipeline.origin_help.other),
  ];
  return (
    <BoardHelpTooltip
      title={t(($) => $.pipeline.origin_help.title)}
      items={lines}
      side="top"
      align="end"
    />
  );
}
