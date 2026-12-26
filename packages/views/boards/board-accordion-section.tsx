"use client";

import { useState, type ReactNode } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@multica/ui/components/ui/collapsible";
import { ChevronDown } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { BoardHelpTooltip } from "./board-help-tooltip";

/**
 * The boards' shared section-level accordion. Content slides open and closed
 * with the same height + opacity motion everywhere; a collapsed section
 * unmounts its content, so queries and subscriptions inside it are released.
 *
 * Pass `open` + `onOpenChange` for a controlled section (the platform board's
 * single-open accordion), or `defaultOpen` for an independent section.
 */
export function BoardAccordionSection({
  title,
  highlight,
  hideHighlightWhenOpen = false,
  icon,
  help,
  open,
  onOpenChange,
  defaultOpen = false,
  testId,
  contentClassName,
  children,
}: {
  title: string;
  /** Header summary line shown beside the title (e.g. KPI counts). */
  highlight?: string;
  /** Drop the summary while open; the panel already carries those numbers.
   * The spacer stays so the header does not shift. */
  hideHighlightWhenOpen?: boolean;
  icon?: ReactNode;
  help?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
  /** Section key for tests: the root gets `section-<testId>` and the trigger
   * `section-toggle-<testId>`. */
  testId?: string;
  contentClassName?: string;
  children: ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isOpen = open ?? uncontrolledOpen;
  const showHighlight = !(isOpen && hideHighlightWhenOpen);

  return (
    <section
      className="overflow-hidden rounded-xl border border-border bg-card"
      data-testid={testId ? `section-${testId}` : undefined}
      data-open={isOpen}
      aria-label={title}
    >
      <Collapsible
        open={isOpen}
        onOpenChange={(next) => {
          if (open === undefined) setUncontrolledOpen(next);
          onOpenChange?.(next);
        }}
      >
        <div className="flex items-center">
          <CollapsibleTrigger
            data-testid={testId ? `section-toggle-${testId}` : undefined}
            className="flex min-w-0 flex-1 items-center gap-2.5 px-4 py-3 text-left transition-colors outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          >
            {icon ? <span className="shrink-0 text-muted-foreground">{icon}</span> : null}
            <span className="shrink-0 text-label font-medium">{title}</span>
            <span className="flex-1 truncate text-caption tabular-nums text-muted-foreground">
              {showHighlight ? highlight : null}
            </span>
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform duration-[180ms] ease-ui-out motion-reduce:transition-none",
                isOpen && "rotate-180",
              )}
            />
          </CollapsibleTrigger>
          {help ? (
            <span className="shrink-0 pr-2">
              <BoardHelpTooltip title={help} items={[]} />
            </span>
          ) : null}
        </div>
        <CollapsibleContent className={cn("border-t border-border", contentClassName)}>
          {children}
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
