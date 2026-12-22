"use client";

import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import type {
  ExperienceFeedbackDetail,
  ExperienceFeedbackEventChange,
  ExperienceFeedbackEventHandler,
} from "@multica/core/experience-feedback/types";
import { cn } from "@multica/ui/lib/utils";
import { useLocale, useT } from "../i18n";
import { formattableTimeZone, formatExactTime } from "../common/relative-time";
import { useViewingTimezone } from "../common/use-viewing-timezone";
import {
  experienceFeedbackStatusLabel,
  experienceFeedbackTypeLabel,
} from "./feedback-labels";
import { FeedbackBodyChange } from "./feedback-body-change";
import { useFeedbackHubT } from "./i18n";

type TimelineEvent = ExperienceFeedbackDetail["events"][number];
type TimelineT = TFunction<"issues">;
type FeedbackHubT = TFunction<"feedback_hub">;

function isSubmission(ev: TimelineEvent): boolean {
  return (
    ev.action === "created" ||
    (ev.kind === "system" && ev.to_status === "pending" && !ev.from_status)
  );
}

function actorLabel(ev: TimelineEvent, t: TimelineT): string {
  if (ev.actor_type === "system") {
    return t(($) => $.feedback_timeline.system_actor);
  }
  return ev.actor_name?.trim() || ev.actor_id;
}

function handlerLabel(
  handler: ExperienceFeedbackEventHandler | null | undefined,
  t: TimelineT,
): string {
  if (!handler) return t(($) => $.feedback_timeline.unassigned);
  return handler.name?.trim() || handler.id || t(($) => $.feedback_timeline.unassigned);
}

// Events that keep the status say what the actor did; unknown actions get a
// plain sentence rather than the raw event kind.
function actionTitle(action: string | undefined, actor: string, t: TimelineT, tHub: FeedbackHubT): string {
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
    case "attachment_removed":
      return tHub(($) => $.timeline.attachment_removed, { actor });
    case "sync_issue":
      return t(($) => $.feedback_timeline.sync_issue, { actor });
    default:
      return t(($) => $.feedback_timeline.other, { actor });
  }
}

function eventTitle(
  ev: TimelineEvent,
  typeKey: string | undefined,
  t: TimelineT,
  tHub: FeedbackHubT,
): string {
  const actor = actorLabel(ev, t);
  if (isSubmission(ev)) {
    return t(($) => $.feedback_timeline.submitted, { actor });
  }
  if (ev.to_status) {
    return t(($) => $.feedback_timeline.status, {
      actor,
      status: experienceFeedbackStatusLabel(t, ev.to_status, typeKey),
    });
  }
  return actionTitle(ev.action, actor, t, tHub);
}

function changeText(
  change: ExperienceFeedbackEventChange,
  t: TimelineT,
  sceneLabel?: (sceneKey: string) => string,
): { label: string; from: string; to: string } {
  const empty = t(($) => $.feedback_timeline.diff_empty);
  const value = (raw: string) => raw || empty;
  switch (change.field) {
    case "title":
      return { label: t(($) => $.feedback_timeline.diff_title), from: value(change.from), to: value(change.to) };
    case "body":
      return { label: t(($) => $.feedback_timeline.diff_body), from: value(change.from), to: value(change.to) };
    case "scene_key": {
      const format = (key: string) => (key ? (sceneLabel ? sceneLabel(key) : key) : empty);
      return { label: t(($) => $.feedback_timeline.diff_scene), from: format(change.from), to: format(change.to) };
    }
    case "type_key": {
      const format = (key: string) =>
        key ? experienceFeedbackTypeLabel(t, key) : empty;
      return { label: t(($) => $.feedback_timeline.diff_type), from: format(change.from), to: format(change.to) };
    }
    default:
      return { label: change.field, from: value(change.from), to: value(change.to) };
  }
}

function changeDiff(
  ev: TimelineEvent,
  change: ExperienceFeedbackEventChange,
  index: number,
  t: TimelineT,
  sceneLabel?: (sceneKey: string) => string,
): ReactNode {
  const { label, from, to } = changeText(change, t, sceneLabel);
  if (change.field === "body") {
    return <FeedbackBodyChange key={`${ev.id}-change-${index}`} from={from} to={to} />;
  }
  return (
    <div
      key={`${ev.id}-change-${index}`}
      className="mt-1.5 rounded-md border border-border/60 bg-muted/30 px-2.5 py-2"
    >
      <div className="mb-1 text-micro font-medium text-muted-foreground">{label}</div>
      <del className="block whitespace-pre-wrap break-words text-body-sm text-muted-foreground line-through decoration-muted-foreground/70">
        {from}
      </del>
      <div className="mt-1 whitespace-pre-wrap break-words text-body-sm text-foreground">{to}</div>
    </div>
  );
}

// The task on one side of an event, or undefined when nothing was recorded.
// Older servers send no state; an identifier still names the task there.
function issueSideLabel(
  state: TimelineEvent["to_issue_state"],
  issue: TimelineEvent["to_issue"],
  t: TimelineT,
  tHub: FeedbackHubT,
): string | undefined {
  if (issue?.identifier) return issue.identifier;
  if (state === "none") return t(($) => $.feedback_timeline.unlinked);
  return state ? tHub(($) => $.timeline.issue_unavailable) : undefined;
}

function issueLine(ev: TimelineEvent, t: TimelineT, tHub: FeedbackHubT): string | undefined {
  const to = issueSideLabel(ev.to_issue_state, ev.to_issue, t, tHub);
  if (!to) return undefined;
  switch (ev.action) {
    case "link_issue": {
      const from = issueSideLabel(ev.from_issue_state, ev.from_issue, t, tHub);
      if (from) return t(($) => $.feedback_timeline.issue_change, { from, to });
      return ev.to_issue_state === "none"
        ? tHub(($) => $.timeline.issue_unlinked)
        : tHub(($) => $.timeline.issue_change_to, { to });
    }
    case "add_issue":
      return t(($) => $.feedback_timeline.issue_added, { issue: to });
    case "remove_issue":
      return t(($) => $.feedback_timeline.issue_removed, { issue: to });
    case "sync_issue":
      return tHub(($) => $.timeline.sync_source, { issue: to });
    default:
      return undefined;
  }
}

function detailLines(
  ev: TimelineEvent,
  typeKey: string | undefined,
  t: TimelineT,
  tHub: FeedbackHubT,
  sceneLabel?: (sceneKey: string) => string,
): ReactNode[] {
  const lines: ReactNode[] = [];
  const lineClass = "text-body-sm text-muted-foreground";

  if (ev.initial) {
    const status = ev.initial.status
      ? experienceFeedbackStatusLabel(t, ev.initial.status, typeKey)
      : t(($) => $.feedback_timeline.unassigned);
    lines.push(
      <p key={`${ev.id}-initial`} className={lineClass}>
        {t(($) => $.feedback_timeline.initial_state, {
          status,
          handler: handlerLabel(ev.initial.handler, t),
        })}
      </p>,
    );
    // Older submissions did not record these.
    const { title, type_key, scene_key } = ev.initial;
    const fields = [
      { key: "title", label: t(($) => $.feedback_timeline.diff_title), value: title },
      {
        key: "type",
        label: t(($) => $.feedback_timeline.diff_type),
        value: type_key && experienceFeedbackTypeLabel(t, type_key),
      },
      {
        key: "scene",
        label: t(($) => $.feedback_timeline.diff_scene),
        value: scene_key && (sceneLabel ? sceneLabel(scene_key) : scene_key),
      },
    ];
    for (const { key, label, value } of fields) {
      if (!value) continue;
      lines.push(
        <p key={`${ev.id}-initial-${key}`} className={cn(lineClass, "break-words")}>
          {tHub(($) => $.timeline.initial_field, { label, value })}
        </p>,
      );
    }
  }

  if (ev.from_status && ev.to_status && ev.from_status !== ev.to_status) {
    lines.push(
      <p key={`${ev.id}-status`} className={lineClass}>
        {t(($) => $.feedback_timeline.status_change, {
          from: experienceFeedbackStatusLabel(t, ev.from_status, typeKey),
          to: experienceFeedbackStatusLabel(t, ev.to_status, typeKey),
        })}
      </p>,
    );
  }

  if (ev.handler_change) {
    lines.push(
      <p key={`${ev.id}-handler`} className={lineClass}>
        {t(($) => $.feedback_timeline.handler_change, {
          from: handlerLabel(ev.handler_change.from, t),
          to: handlerLabel(ev.handler_change.to, t),
        })}
      </p>,
    );
  } else if (ev.action === "set_handler") {
    lines.push(
      <p key={`${ev.id}-handler-unknown`} className={lineClass}>
        {t(($) => $.feedback_timeline.change_unknown)}
      </p>,
    );
  }

  if (ev.action === "updated") {
    if (ev.changes && ev.changes.length > 0) {
      ev.changes.forEach((change, index) => {
        lines.push(changeDiff(ev, change, index, t, sceneLabel));
      });
    } else {
      lines.push(
        <p key={`${ev.id}-changes-unknown`} className={lineClass}>
          {t(($) => $.feedback_timeline.change_unknown)}
        </p>,
      );
    }
  }

  const issueText = issueLine(ev, t, tHub);
  if (issueText) {
    lines.push(
      <p key={`${ev.id}-issue`} className={lineClass}>
        {issueText}
      </p>,
    );
  }

  if ((ev.action === "attachment_added" || ev.action === "attachment_removed") && ev.attachment?.filename) {
    lines.push(
      <p key={`${ev.id}-attachment`} className={lineClass}>
        {t(($) => $.feedback_timeline.attachment_name, { filename: ev.attachment.filename })}
      </p>,
    );
  }

  return lines;
}

export function FeedbackEventTimeline({
  events,
  typeKey,
  sceneLabel,
}: {
  events: ExperienceFeedbackDetail["events"];
  typeKey?: string;
  /** Scene key → display label; falls back to the raw key. */
  sceneLabel?: (sceneKey: string) => string;
}) {
  const { t } = useT("issues");
  const { t: tHub } = useFeedbackHubT();
  const locale = useLocale();
  const timeZone = formattableTimeZone(useViewingTimezone());
  if (events.length === 0) {
    return <p className="text-caption text-muted-foreground">{t(($) => $.feedback_board.empty_history)}</p>;
  }

  return (
    <ol className="m-0 list-none p-0">
      {events.map((ev, index) => {
        const title = eventTitle(ev, typeKey, t, tHub);
        const lines = detailLines(ev, typeKey, t, tHub, sceneLabel);
        const actor = actorLabel(ev, t);
        const exactTime = formatExactTime(ev.created_at, locale, timeZone);
        const isLast = index === events.length - 1;
        const isActive = isLast;

        return (
          <li
            key={ev.id}
            className={cn("relative pb-4 pl-5.5", isLast && "pb-0")}
          >
            <span
              className={cn(
                "absolute left-1 top-1.5 size-2 rounded-full",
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
            <div className="mb-0.5 flex flex-wrap items-center gap-x-1.5 text-micro leading-4 text-faint-foreground">
              <span>{t(($) => $.feedback_timeline.operator, { actor })}</span>
              <span aria-hidden>·</span>
              <time dateTime={ev.created_at}>
                {t(($) => $.feedback_timeline.changed_at, { time: exactTime })}
              </time>
            </div>
            <strong className="text-body-sm font-medium text-foreground">{title}</strong>
            {lines.length > 0 ? <div className="mt-1 space-y-1">{lines}</div> : null}
          </li>
        );
      })}
    </ol>
  );
}
