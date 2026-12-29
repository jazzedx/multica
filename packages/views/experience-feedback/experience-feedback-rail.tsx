"use client";

import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Megaphone } from "@multica/ui/icons";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { useFeatureEnabled } from "@multica/core/config";
import { useCurrentWorkspace, useWorkspacePaths } from "@multica/core/paths";
import {
  experienceFeedbackSummaryOptions,
  useExperienceFeedbackPolling,
} from "@multica/core/experience-feedback/queries";
import {
  experienceFeedbackRailBadgeCount,
  experienceFeedbackRailView,
} from "@multica/core/experience-feedback/rail-badge";
import { TooltipHint } from "@multica/ui/components/common/tooltip-hint";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { AppLink, useNavigation } from "../navigation";
import { isPathWithin } from "../layout/panel-nav";
import { RAIL_ICON_BUTTON_CLASS } from "../layout/rail-styles";

type FeedbackRailProps =
  | { badge: (count: number) => ReactNode }
  | { renderLink: (entry: { href: string; label: string; active: boolean; count: number }) => ReactNode };

/** Both sidebar layouts use the same visibility, queue selection and badge count. */
export function ExperienceFeedbackRailEntry(props: FeedbackRailProps) {
  const enabled = useFeatureEnabled(EXPERIENCE_FEEDBACK_V1_FLAG, false);
  return enabled ? <EnabledFeedbackRailEntry {...props} /> : null;
}

function EnabledFeedbackRailEntry(props: FeedbackRailProps) {
  const { t } = useT("issues");
  const ws = useCurrentWorkspace();
  const p = useWorkspacePaths();
  const { pathname } = useNavigation();
  const hubHref = p.feedback();
  const active = isPathWithin(pathname, hubHref);

  const wsId = ws?.id ?? "";
  const summaryQuery = useQuery(experienceFeedbackSummaryOptions(wsId));
  // The rail is mounted on every workspace page, so it owns the fallback
  // refresh for feedback that change events do not reach here.
  useExperienceFeedbackPolling(wsId, summaryQuery.data?.poll_changes ?? false);

  const count = experienceFeedbackRailBadgeCount(summaryQuery.data);
  // Away from the hub the entry opens the queue its badge counts. On the hub
  // itself it stays a plain link: the open page keeps its own view state.
  const railView = active ? null : experienceFeedbackRailView(summaryQuery.data);
  const href = railView ? `${hubHref}?view=${railView}` : hubHref;
  const label = t(($) => $.feedback_board.hub);
  if ("renderLink" in props) return props.renderLink({ href, label, active, count });

  return (
    <TooltipHint label={label} side="right">
      <AppLink
        href={href}
        data-rail-footer="feedback"
        aria-current={active ? "page" : undefined}
        className={cn(RAIL_ICON_BUTTON_CLASS, "group")}
      >
        <Megaphone aria-hidden />
        {/* Named by content, like the rail's space links, so the badge's
            count is part of the accessible name. */}
        <span className="sr-only">{label}</span>
        {props.badge(count)}
      </AppLink>
    </TooltipHint>
  );
}
