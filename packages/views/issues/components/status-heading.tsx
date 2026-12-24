import type { IssueStatus } from "@multica/core/types";
import { CirclePause } from "@multica/ui/icons";
import { StatusIcon } from "./status-icon";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { useT } from "../../i18n";
import { useStatusLabel } from "../utils/status-label";

/**
 * The semantic emphasis a board column puts on its heading. Only the three
 * statuses that need attention get one; everything else is neutral so the
 * board stays within two or three semantic colors at a time.
 */
export type StatusHeadingTone = "warning" | "success" | "destructive" | "neutral";

const TONE_ICON_CLASS: Record<StatusHeadingTone, string> = {
  warning: "text-status-in-progress",
  success: "text-status-in-review",
  destructive: "text-status-blocked",
  neutral: "text-muted-foreground",
};

export function StatusHeading({
  status,
  count,
  tone,
}: {
  status: IssueStatus;
  count: number;
  /**
   * Board-only emphasis. When set, the heading is drawn at board scale (body
   * text, 14px icon) and the icon takes this tone instead of the status's own
   * color (so a "done" column can read neutral on the board without changing
   * the global status mapping). Omitted in list and swimlane headings, which
   * keep the original caption size, 12px icon and the status's own color.
   */
  tone?: StatusHeadingTone;
}) {
  const { t } = useT("issues");
  const wsId = useWorkspaceId();
  const labelOf = useStatusLabel(wsId);
  const { categoryOf, colorOf, iconOf, isParked } = useIssueStatuses(wsId);
  const parked = isParked(status);
  const board = tone !== undefined;
  return (
    <div className="flex items-center gap-2">
      <span className={`inline-flex items-center gap-1.5 font-medium ${board ? "text-body" : "text-caption"}`}>
        <StatusIcon
          category={categoryOf(status)}
          color={colorOf(status)}
          icon={iconOf(status)}
          status={status}
          className={board ? `h-3.5 w-3.5 ${TONE_ICON_CLASS[tone]}` : "h-3 w-3"}
          inheritColor={board}
        />
        {labelOf(status)}
        {parked && (
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="inline-flex items-center text-faint-foreground" aria-label={t(($) => $.parked_status.heading_tooltip)}>
                  <CirclePause className="size-3" aria-hidden="true" />
                </span>
              }
            />
            <TooltipContent className="max-w-64">{t(($) => $.parked_status.heading_tooltip)}</TooltipContent>
          </Tooltip>
        )}
      </span>
      <NumberFlow value={count} format={{ maximumFractionDigits: 0 }} className="text-caption text-muted-foreground" />
    </div>
  );
}
