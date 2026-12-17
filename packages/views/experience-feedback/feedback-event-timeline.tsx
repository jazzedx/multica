"use client";

import type { ExperienceFeedbackDetail } from "@multica/core/experience-feedback/types";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { RelativeTime } from "../common/relative-time";
import { experienceFeedbackStatusLabel } from "./feedback-labels";

function eventTitle(
  ev: ExperienceFeedbackDetail["events"][number],
  typeKey: string | undefined,
  sync: { source: string; change: string },
): { title: string; body?: string } {
  if (ev.actor_type === "system" && !ev.to_status) return { title: sync.change };
  const actor = ev.actor_type === "system" ? sync.source : ev.actor_name?.trim() || ev.actor_id;
  if (ev.kind === "system" && ev.to_status === "pending") {
    return { title: `${actor} 提交反馈` };
  }
  if (ev.to_status) {
    const label = experienceFeedbackStatusLabel(ev.to_status, typeKey);
    return {
      title: `${actor} · ${label}`,
      body:
        ev.from_status && ev.from_status !== ev.to_status
          ? `由「${experienceFeedbackStatusLabel(ev.from_status, typeKey)}」更新为「${label}」`
          : undefined,
    };
  }
  return { title: `${actor} · ${ev.kind}` };
}

export function FeedbackEventTimeline({
  events,
  typeKey,
}: {
  events: ExperienceFeedbackDetail["events"];
  typeKey?: string;
}) {
  const { t } = useT("issues");
  const sync = {
    source: t(($) => $.feedback_links.sync_source),
    change: t(($) => $.feedback_links.sync_change),
  };
  if (events.length === 0) {
    return <p className="text-caption text-muted-foreground">{t(($) => $.feedback_board.empty_history)}</p>;
  }

  return (
    <ol className="m-0 list-none p-0">
      {events.map((ev, index) => {
        const { title, body } = eventTitle(ev, typeKey, sync);
        const isLast = index === events.length - 1;
        const isActive = isLast;

        return (
          <li
            key={ev.id}
            className={cn("relative pb-4 pl-[22px]", isLast && "pb-0")}
          >
            <span
              className={cn(
                "absolute left-[5px] top-1.5 size-2 rounded-full",
                isActive ? "bg-brand" : "bg-border",
              )}
              aria-hidden
            />
            {!isLast ? (
              <span
                className="absolute bottom-0 left-2 top-4 w-0.5 bg-border"
                aria-hidden
              />
            ) : null}
            <RelativeTime
              value={ev.created_at}
              className="mb-0.5 block text-[11px] leading-4 text-faint-foreground"
            />
            <strong className="text-body-sm font-semibold text-foreground">{title}</strong>
            {body ? <p className="mt-1 text-body-sm text-muted-foreground">{body}</p> : null}
          </li>
        );
      })}
    </ol>
  );
}