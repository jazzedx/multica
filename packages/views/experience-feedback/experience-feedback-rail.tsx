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

/**
 * The feedback hub's entry in the rail footer, above Help. The rail passes
 * its own badge mark so the count looks like every other rail badge.
 */
export function ExperienceFeedbackRailEntry({ badge }: { badge: (count: number) => ReactNode }) {
  const enabled = useFeatureEnabled(EXPERIENCE_FEEDBACK_V1_FLAG, false);
  return enabled ? <EnabledFeedbackRailEntry badge={badge} /> : null;
}

function EnabledFeedbackRailEntry({ badge }: { badge: (count: number) => ReactNode }) {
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

  return (
    <TooltipHint label={t(($) => $.feedback_board.hub)} side="right">
      <AppLink
        href={href}
        data-rail-footer="feedback"
        aria-current={active ? "page" : undefined}
        className={cn(RAIL_ICON_BUTTON_CLASS, "group")}
      >
        <Megaphone aria-hidden />
        {/* Named by content, like the rail's space links, so the badge's
            count is part of the accessible name. */}
        <span className="sr-only">{t(($) => $.feedback_board.hub)}</span>
        {badge(count)}
      </AppLink>
    </TooltipHint>
  );
}
