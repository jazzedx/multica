"use client";

import type { TFunction } from "i18next";
import type { ExperienceFeedbackDetail } from "@multica/core/experience-feedback/types";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { RelativeTime } from "../common/relative-time";
import { experienceFeedbackStatusLabel } from "./feedback-labels";

type TimelineEvent = ExperienceFeedbackDetail["events"][number];
type TimelineT = TFunction<"issues">;

// Events that keep the status say what the actor did; unknown actions get a
// plain sentence rather than the raw event kind.
function actionTitle(action: string | undefined, actor: string, t: TimelineT): string {
  switch (action) {
    case "set_handler":
      return t(($) => $.feedback_timeline.set_handler, { actor });
    case "link_issue":
      return t(($) => $.feedback_timeline.link_issue, { actor });
    case "add_issue":
      return t(($) => $.feedback_timeline.add_issue, { actor });
    case "remove_issue":
      return t(($) => $.feedback_timeline.remove_issue, { actor });
    case "updated":
      return t(($) => $.feedback_timeline.updated, { actor });
    case "attachment_added":
      return t(($) => $.feedback_timeline.attachment_added, { actor });
    default:
      return t(($) => $.feedback_timeline.other, { actor });
  }
}

function eventTitle(
  ev: TimelineEvent,
  typeKey: string | undefined,
  t: TimelineT,
): { title: string; body?: string } {
  if (ev.actor_type === "system" && !ev.to_status) return { title: t(($) => $.feedback_links.sync_change) };
  const actor =
    ev.actor_type === "system"
      ? t(($) => $.feedback_links.sync_source)
      : ev.actor_name?.trim() || ev.actor_id;
  if (ev.kind === "system" && ev.to_status === "pending") {
    return { title: t(($) => $.feedback_timeline.submitted, { actor }) };
  }
  if (ev.to_status) {
    const label = experienceFeedbackStatusLabel(t, ev.to_status, typeKey);
    return {
      title: t(($) => $.feedback_timeline.status, { actor, status: label }),
      body:
        ev.from_status && ev.from_status !== ev.to_status
          ? t(($) => $.feedback_timeline.status_change, {
              from: experienceFeedbackStatusLabel(t, ev.from_status, typeKey),
              to: label,
            })
          : undefined,
    };
  }
  return { title: actionTitle(ev.action, actor, t) };
}

export function FeedbackEventTimeline({
  events,
  typeKey,
}: {
  events: ExperienceFeedbackDetail["events"];
  typeKey?: string;
}) {
  const { t } = useT("issues");
  if (events.length === 0) {
    return <p className="text-caption text-muted-foreground">{t(($) => $.feedback_board.empty_history)}</p>;
  }

  return (
    <ol className="m-0 list-none p-0">
      {events.map((ev, index) => {
        const { title, body } = eventTitle(ev, typeKey, t);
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