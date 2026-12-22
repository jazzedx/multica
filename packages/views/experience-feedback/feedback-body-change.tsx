"use client";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@multica/ui/components/ui/collapsible";
import { ChevronRight } from "@multica/ui/icons";
import { useFeedbackHubT } from "./i18n";

/**
 * An edit of the details in the activity. Both versions can be long Markdown
 * sources, so they stay folded, and each scrolls inside a limited height.
 */
export function FeedbackBodyChange({ from, to }: { from: string; to: string }) {
  const { t } = useFeedbackHubT();
  const sides = [
    { key: "before", label: t(($) => $.timeline.before), text: from },
    { key: "after", label: t(($) => $.timeline.after), text: to },
  ];
  return (
    <Collapsible className="mt-1.5 rounded-md border border-border/60 bg-muted/30 px-2.5 py-2">
      <CollapsibleTrigger className="group inline-flex cursor-pointer items-center gap-1 rounded-sm text-caption text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 transition-transform duration-[180ms] ease-ui-out group-aria-expanded:rotate-90 motion-reduce:transition-none"
        />
        {t(($) => $.timeline.body_edited)}
      </CollapsibleTrigger>
      <CollapsibleContent>
        {sides.map((side) => (
          <div key={side.key} className="mt-2">
            <div className="mb-1 text-micro font-medium text-muted-foreground">{side.label}</div>
            <div
              role="region"
              aria-label={side.label}
              tabIndex={0}
              className="max-h-48 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words rounded-sm text-body-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              {side.text}
            </div>
          </div>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}
