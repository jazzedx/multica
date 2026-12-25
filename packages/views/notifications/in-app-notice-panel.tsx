"use client";

import { useEffect, useRef, useState } from "react";
import {
  AtSign,
  ChevronDown,
  ChevronUp,
  MessageCircleQuestion,
  MessageSquare,
  TriangleAlert,
  X,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import {
  dismissAllInAppNotices,
  dismissInAppNotice,
  MAX_VISIBLE_NOTICES,
  useInAppNoticeStore,
  type InAppNotice,
  type InAppNoticeKind,
} from "@multica/core/notifications/in-app-notice-store";
import { useActorName } from "@multica/core/workspace/hooks";
import { useT, useTimeAgo } from "../i18n";
import { useNavigation } from "../navigation";
import { useNoticeAutoDismiss } from "./use-notice-auto-dismiss";

const KIND_ICON: Record<InAppNoticeKind, typeof MessageSquare> = {
  agent_reply: MessageSquare,
  mentioned: AtSign,
  task_failed: TriangleAlert,
  agent_question: MessageCircleQuestion,
};

const KIND_STYLE: Record<InAppNoticeKind, string> = {
  agent_reply: "bg-info-soft text-info",
  mentioned: "bg-info-soft text-info",
  task_failed: "bg-destructive-soft text-destructive",
  agent_question: "bg-warning-soft text-warning",
};

/**
 * Aggregate panel in the content area's top-right corner (prototype B).
 * Shows what arrived while the app was focused; clicking a row jumps to the
 * issue's latest reply. Dismissing the panel never touches unread state.
 */
export function InAppNoticePanel() {
  const notices = useInAppNoticeStore((state) => state.notices);
  const { t } = useT("notifications");
  const timeAgo = useTimeAgo();
  const { push } = useNavigation();
  const { getActorName, hasActor } = useActorName();
  const [expanded, setExpanded] = useState(false);
  const [paused, setPaused] = useState(false);
  const [entered, setEntered] = useState(false);
  const [liveCount, setLiveCount] = useState(0);
  const lastCountRef = useRef(0);

  useNoticeAutoDismiss(notices, paused);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (notices.length === 0) {
      setExpanded(false);
      setPaused(false);
    }
  }, [notices.length]);

  useEffect(() => {
    if (notices.length > lastCountRef.current) setLiveCount(notices.length);
    lastCountRef.current = notices.length;
  }, [notices.length]);

  useEffect(() => {
    if (notices.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismissAllInAppNotices();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [notices.length]);

  if (notices.length === 0) return null;

  const kindLabels: Record<InAppNoticeKind, string> = {
    agent_reply: t(($) => $.kind.agent_reply),
    mentioned: t(($) => $.kind.mentioned),
    task_failed: t(($) => $.kind.task_failed),
    agent_question: t(($) => $.kind.agent_question),
  };

  const visible = expanded ? notices : notices.slice(0, MAX_VISIBLE_NOTICES);
  const hiddenCount = notices.length - visible.length;

  const actorNameFor = (notice: InAppNotice): string | null => {
    if (!notice.actorId || !notice.actorType) return null;
    if (hasActor(notice.actorType, notice.actorId) !== true) return null;
    return getActorName(notice.actorType, notice.actorId);
  };

  return (
    <section
      role="region"
      aria-label={t(($) => $.panel.title)}
      className={cn(
        "absolute top-3 right-3 z-40 w-[360px] max-w-[calc(100%-1.5rem)] rounded-xl bg-surface-raised shadow-floating ring-1 ring-floating-border",
        "max-md:top-2 max-md:right-2 max-md:left-2 max-md:w-auto",
        "transition-[translate,opacity] duration-150 ease-ui-out motion-reduce:transition-none",
        entered ? "translate-y-0 opacity-100" : "-translate-y-1 opacity-0",
      )}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setPaused(false);
        }
      }}
    >
      <p className="sr-only" aria-live="polite">
        {liveCount > 0 ? t(($) => $.panel.live, { count: liveCount }) : ""}
      </p>
      <header className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <h2 className="text-label font-medium text-foreground">
            {t(($) => $.panel.title)}
          </h2>
          <span className="text-caption text-muted-foreground">
            {t(($) => $.panel.count, { count: notices.length })}
          </span>
        </div>
        <button
          type="button"
          aria-label={t(($) => $.panel.close_all)}
          onClick={() => dismissAllInAppNotices()}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-ui-out hover:bg-muted hover:text-foreground motion-reduce:transition-none"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </header>
      <p className="px-3 pt-2 text-caption text-muted-foreground">
        {t(($) => $.panel.hint)}
      </p>
      <ul className="flex flex-col p-1.5">
        {visible.map((notice, index) => {
          const Icon = KIND_ICON[notice.kind];
          const actorName = actorNameFor(notice);
          return (
            <li
              key={notice.id}
              className={index > 0 ? "max-md:hidden" : undefined}
            >
              <button
                type="button"
                onClick={() => {
                  push(notice.href);
                  dismissInAppNotice(notice.id);
                }}
                className="flex w-full items-start gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors duration-150 ease-ui-out hover:bg-muted motion-reduce:transition-none"
              >
                <span
                  className={cn(
                    "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md",
                    KIND_STYLE[notice.kind],
                  )}
                >
                  <Icon className="size-3.5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-label text-foreground">
                      {actorName
                        ? `${actorName} ${kindLabels[notice.kind]}`
                        : kindLabels[notice.kind]}
                    </span>
                    <span className="shrink-0 text-micro text-muted-foreground">
                      {timeAgo(new Date(notice.receivedAt).toISOString())}
                    </span>
                  </span>
                  <span className="block truncate text-caption text-muted-foreground">
                    {notice.issueIdentifier
                      ? `${notice.issueIdentifier} · ${notice.issueTitle}`
                      : notice.issueTitle}
                  </span>
                  {notice.body ? (
                    <span className="block truncate text-caption text-muted-foreground">
                      {notice.body}
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {notices.length > MAX_VISIBLE_NOTICES ? (
        <footer className="border-t border-border/60 p-1.5 max-md:hidden">
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            className="flex w-full items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-caption text-muted-foreground transition-colors duration-150 ease-ui-out hover:bg-muted hover:text-foreground motion-reduce:transition-none"
          >
            {expanded ? (
              <>
                <ChevronUp className="size-3.5" aria-hidden />
                {t(($) => $.panel.collapse)}
              </>
            ) : (
              <>
                <ChevronDown className="size-3.5" aria-hidden />
                {t(($) => $.panel.more, { count: hiddenCount })}
              </>
            )}
          </button>
        </footer>
      ) : null}
    </section>
  );
}
