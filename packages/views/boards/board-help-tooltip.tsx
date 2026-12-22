"use client";

import type { ReactElement } from "react";
import { CircleHelp } from "@multica/ui/icons";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";

/**
 * The board's shared help tooltip: a hover / focus tooltip with a bold title
 * and a bulleted list of rules. Pass `trigger` to hang it off a text chip;
 * without one it draws the standard `?` icon button. Every `?` on the boards
 * uses this so the interaction and the look stay the same.
 */
export function BoardHelpTooltip({
  title,
  items,
  trigger,
  ariaLabel,
  side = "top",
  align = "start",
}: {
  /** Tooltip heading, rendered bold above the list. */
  title: string;
  /** One bullet per line of explanation. */
  items: string[];
  /** Custom trigger element; omit to render the `?` icon button. */
  trigger?: ReactElement;
  /** `aria-label` for the default `?` button; defaults to the title. */
  ariaLabel?: string;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
}) {
  return (
    <Tooltip disableHoverablePopup={false}>
      <TooltipTrigger
        render={
          trigger ?? (
            <button
              type="button"
              aria-label={ariaLabel ?? title}
              className="inline-flex size-5 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <CircleHelp className="size-3.5" aria-hidden />
            </button>
          )
        }
      />
      <TooltipContent
        side={side}
        align={align}
        className="w-80 max-w-xs flex-col items-start gap-1 text-left text-caption"
      >
        <p className="text-label font-medium text-foreground">{title}</p>
        {items.length > 0 ? (
          // A deploy can carry up to 200 commits; the popup stays hoverable,
          // so a long list scrolls inside it instead of leaving the window.
          <ul className="max-h-64 list-disc space-y-1 self-stretch overflow-y-auto pl-4">
            {items.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}
