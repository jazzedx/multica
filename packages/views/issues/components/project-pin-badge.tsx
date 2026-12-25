"use client";

import { ArrowRightToLine } from "@multica/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { useT } from "../../i18n";

/**
 * Marks a task pinned inside its project. The icon is the library's arrow
 * into a line, turned to point up at a horizontal line, so it reads as
 * "top of the project" and stays distinct from the sidebar pin.
 */
export function ProjectPinBadge() {
  const { t } = useT("layout");
  const label = t(($) => $.panels.work.issue_pinned_project);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
          >
            <ArrowRightToLine aria-hidden="true" className="size-3 -rotate-90" />
          </span>
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
