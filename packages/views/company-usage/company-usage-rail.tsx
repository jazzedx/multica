"use client";

import { useQuery } from "@tanstack/react-query";
import { Building2 } from "@multica/ui/icons";
import { companyAccessOptions } from "@multica/core/company-usage";
import { useCurrentWorkspace, useWorkspacePaths } from "@multica/core/paths";
import { TooltipHint } from "@multica/ui/components/common/tooltip-hint";
import { useCompanyUsageT } from "./i18n";
import { cn } from "@multica/ui/lib/utils";
import { AppLink, useNavigation } from "../navigation";
import { isPathWithin } from "../layout/panel-nav";
import { RAIL_SPACE_ITEM_WIDTH_CLASS } from "../layout/rail-styles";

/**
 * The company usage entry in the app rail, right below the spaces (under
 * "Automation"). It shows only where the server says the viewer may see it:
 * in the admin workspace, to its owners and admins.
 */
export function CompanyUsageRailEntry() {
  const { t } = useCompanyUsageT();
  const ws = useCurrentWorkspace();
  const p = useWorkspacePaths();
  const { pathname } = useNavigation();
  const wsId = ws?.id ?? "";
  const query = useQuery(companyAccessOptions(wsId));
  if (query.data?.available !== true) return null;

  const href = p.companyUsage();
  const active = isPathWithin(pathname, href);
  return (
    <TooltipHint label={t(($) => $.rail_entry)} side="right">
      <AppLink
        href={href}
        data-rail="company-usage"
        aria-current={active ? "page" : undefined}
        className={cn(
          "group relative flex h-12 flex-col items-center justify-center gap-1 rounded-rail-item text-rail-item transition-colors outline-none hover:bg-rail-item-hover hover:text-rail-item-active-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring aria-[current=page]:bg-rail-item-active aria-[current=page]:font-medium aria-[current=page]:text-rail-item-active-foreground",
          RAIL_SPACE_ITEM_WIDTH_CLASS,
        )}
      >
        <Building2 aria-hidden className="size-5" />
        <span className="max-w-full truncate px-0.5 text-micro leading-3.5">
          {t(($) => $.rail_entry)}
        </span>
      </AppLink>
    </TooltipHint>
  );
}
