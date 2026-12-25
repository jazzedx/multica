"use client";

import { cn } from "@multica/ui/lib/utils";
import type { FeatureId } from "../feature-map/registry";
import { PAGE_GUTTER } from "../layout/page-header";
import { useT } from "../i18n";

/**
 * One muted line under a fork screen's page header saying what the screen is
 * for, read from the feature registry's `purpose` so the Boards panel, the
 * feature map and the page itself never describe a screen differently.
 *
 * It always sits directly below the header row, aligned with the title on
 * the page gutter, and never inside a scroll container, so every fork screen
 * shows it in the same place. The copy is synchronous (bundled locale), so
 * the line is in the first paint and nothing moves when data arrives. From
 * `sm` up it is one line with a fixed height, truncated, with the full
 * sentence as the tooltip. Below `sm` (phones, where a hover tooltip cannot
 * be reached) it may wrap to two lines so the part that explains the page is
 * not cut off; its height is still settled in the first paint.
 */
export function PageIntro({
  feature,
  format,
  className,
}: {
  feature: FeatureId;
  /** Wraps the purpose, e.g. to add who can see the page. */
  format?: (purpose: string) => string;
  className?: string;
}) {
  const { t } = useT("feature-map");
  const purpose = t(($) => $.entries[feature].purpose);
  const text = format ? format(purpose) : purpose;
  return (
    <p
      data-slot="page-intro"
      data-feature={feature}
      title={text}
      className={cn(
        "min-h-8 shrink-0 py-1.5 text-body leading-5 text-muted-foreground line-clamp-2",
        "sm:block sm:h-8 sm:min-h-0 sm:truncate sm:py-0 sm:leading-8",
        PAGE_GUTTER,
        className,
      )}
    >
      {text}
    </p>
  );
}
