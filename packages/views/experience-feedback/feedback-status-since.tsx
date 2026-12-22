"use client";

import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { cn } from "@multica/ui/lib/utils";
import { useLocale } from "../i18n";
import { DeferredTooltip } from "../common/deferred-tooltip";
import { formatExactTime, formattableTimeZone } from "../common/relative-time";
import { useMinuteNow } from "../common/use-now";
import { useViewingTimezone } from "../common/use-viewing-timezone";
import { useFeedbackHubT } from "./i18n";

const DAY_MS = 86_400_000;

/**
 * How long a feedback has been waiting for its reporter to verify it. Other
 * statuses, and rows whose history does not say, show nothing.
 */
export function FeedbackStatusSince({
  row,
  className,
}: {
  row: Pick<ExperienceFeedbackListItem, "status" | "status_changed_at">;
  className?: string;
}) {
  if (row.status !== "awaiting_verification" || !row.status_changed_at) return null;
  if (Number.isNaN(Date.parse(row.status_changed_at))) return null;
  return <WaitingTime since={row.status_changed_at} className={className} />;
}

function WaitingTime({ since, className }: { since: string; className?: string }) {
  const { t } = useFeedbackHubT();
  const locale = useLocale();
  const timeZone = formattableTimeZone(useViewingTimezone());
  const days = Math.floor((useMinuteNow() - Date.parse(since)) / DAY_MS);
  return (
    <DeferredTooltip
      content={t(($) => $.status_since.entered_at, { time: formatExactTime(since, locale, timeZone) })}
      trigger={
        <time dateTime={since} className={cn("text-micro text-muted-foreground", className)}>
          {days < 1
            ? t(($) => $.status_since.under_a_day)
            : t(($) => $.status_since.days, { count: days })}
        </time>
      }
    />
  );
}
