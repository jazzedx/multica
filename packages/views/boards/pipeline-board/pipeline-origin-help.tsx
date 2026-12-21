"use client";

import { CircleHelp } from "@multica/ui/icons";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { useBoardsT } from "../i18n";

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
    <Tooltip disableHoverablePopup={false}>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={t(($) => $.pipeline.origin_help.title)}
            className="inline-flex size-5 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <CircleHelp className="size-3.5" aria-hidden />
          </button>
        }
      />
      <TooltipContent
        side="top"
        align="end"
        className="w-80 flex-col items-start gap-1 text-left"
      >
        <p className="font-medium">{t(($) => $.pipeline.origin_help.title)}</p>
        {lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}
