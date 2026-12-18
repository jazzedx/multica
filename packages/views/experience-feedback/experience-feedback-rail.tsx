"use client";

import { useQuery } from "@tanstack/react-query";
import { MessageSquare } from "@multica/ui/icons";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { useFeatureEnabled } from "@multica/core/config";
import { useCurrentWorkspace, useWorkspacePaths } from "@multica/core/paths";
import {
  experienceFeedbackSummaryOptions,
  useExperienceFeedbackPolling,
} from "@multica/core/experience-feedback/queries";
import { experienceFeedbackRailBadgeCount } from "@multica/core/experience-feedback/rail-badge";
import { CappedNumberFlow } from "@multica/ui/components/ui/number-flow";
import { TooltipHint } from "@multica/ui/components/common/tooltip-hint";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { AppLink, useNavigation } from "../navigation";
import { RAIL_ICON_BUTTON_CLASS } from "../layout/rail-styles";

export function ExperienceFeedbackRailEntry() {
  const enabled = useFeatureEnabled(EXPERIENCE_FEEDBACK_V1_FLAG, false);
  return enabled ? <EnabledFeedbackRailEntry /> : null;
}

function EnabledFeedbackRailEntry() {
  const { t } = useT("issues");
  const ws = useCurrentWorkspace();
  const p = useWorkspacePaths();
  const { pathname } = useNavigation();
  const href = p.feedback();
  const active = pathname.includes("/feedback");

  const wsId = ws?.id ?? "";
  const summaryQuery = useQuery(experienceFeedbackSummaryOptions(wsId));
  // The rail is mounted on every workspace page, so it owns the fallback
  // refresh for feedback that change events do not reach here.
  useExperienceFeedbackPolling(wsId, summaryQuery.data?.poll_changes ?? false);

  const badge = experienceFeedbackRailBadgeCount(summaryQuery.data);

  return (
    <li className="list-none">
      <TooltipHint label={t(($) => $.feedback_board.hub)} side="right">
        <AppLink
          href={href}
          aria-label={t(($) => $.feedback_board.hub)}
          aria-current={active ? "page" : undefined}
          className={cn(
            RAIL_ICON_BUTTON_CLASS,
            "relative flex size-12 flex-col items-center justify-center gap-1 rounded-rail-item text-rail-item hover:bg-rail-item-hover hover:text-rail-item-active-foreground aria-[current=page]:bg-rail-item-active aria-[current=page]:text-rail-item-active-foreground",
          )}
        >
          <MessageSquare className="size-5" aria-hidden />
          <span className="max-w-full truncate px-0.5 text-micro leading-[14px]">{t(($) => $.feedback_board.rail)}</span>
          {badge > 0 ? (
            <span className="absolute right-1 top-1 flex min-w-[16px] items-center justify-center rounded-full bg-brand px-1 text-[10px] font-semibold leading-4 text-brand-foreground">
              <CappedNumberFlow value={badge} max={99} />
            </span>
          ) : null}
        </AppLink>
      </TooltipHint>
    </li>
  );
}