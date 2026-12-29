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
  variant = "default",
  tone,
  size = "default",
}: {
  status: IssueStatus;
  count: number;
  /**
   * Board-only icon tint. When set, the heading icon takes this tone instead
   * of the status's own color (so a "done" column can read neutral on the
   * board without changing the global status mapping). Omitted in list and
   * swimlane headings, and on custom status columns, which keep the status's
   * own color.
   */
  tone?: StatusHeadingTone;
  variant?: "list" | "default";
  /**
   * Heading scale. Board columns draw every status — built-in or custom — at
   * "board" (body-size name, 14px icon) independent of `tone`; list and
   * swimlane headings keep the default caption size and 12px icon.
   */
  size?: "default" | "board";
}) {
  const { t } = useT("issues");
  const wsId = useWorkspaceId();
  const labelOf = useStatusLabel(wsId);
  const { categoryOf, colorOf, iconOf, isParked } = useIssueStatuses(wsId);
  const parked = isParked(status);
  const board = size === "board";
  const isList = variant === "list";
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span
        className={
          isList
            ? "inline-flex min-w-0 items-center gap-2 text-label font-medium text-foreground"
            : board ? "inline-flex items-center gap-1.5 text-body font-medium" : "inline-flex items-center gap-1.5 text-caption font-semibold"
        }
      >
        <StatusIcon
          category={categoryOf(status)}
          color={colorOf(status)}
          icon={iconOf(status)}
          status={status}
          className={`${(board || isList) ? "h-3.5 w-3.5 shrink-0" : "h-3 w-3"}${tone ? ` ${TONE_ICON_CLASS[tone]}` : ""}`}
          inheritColor={tone !== undefined}
        />
        <span className={isList ? "truncate" : undefined}>{labelOf(status)}</span>
        {parked && (
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="inline-flex shrink-0 items-center text-faint-foreground" aria-label={t(($) => $.parked_status.heading_tooltip)}>
                  <CirclePause className="size-3" aria-hidden="true" />
                </span>
              }
            />
            <TooltipContent className="max-w-64">{t(($) => $.parked_status.heading_tooltip)}</TooltipContent>
          </Tooltip>
        )}
      </span>
      <NumberFlow value={count} format={{ maximumFractionDigits: 0 }} className="shrink-0 text-caption tabular-nums text-muted-foreground" />
    </div>
  );
}
