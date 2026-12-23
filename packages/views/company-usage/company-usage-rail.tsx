"use client";

import { useQuery } from "@tanstack/react-query";
import { Building2 } from "@multica/ui/icons";
import { companyAccessOptions } from "@multica/core/company-usage";
import { useCurrentWorkspace, useWorkspacePaths } from "@multica/core/paths";
import { TooltipHint } from "@multica/ui/components/common/tooltip-hint";
import { cn } from "@multica/ui/lib/utils";
import { useCompanyUsageT } from "./i18n";
import { AppLink, useNavigation } from "../navigation";
import { isPathWithin } from "../layout/panel-nav";
import { RAIL_ICON_BUTTON_CLASS } from "../layout/rail-styles";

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
        className={cn(RAIL_ICON_BUTTON_CLASS, "group")}
      >
        <Building2 aria-hidden />
        <span className="sr-only">{t(($) => $.rail_entry)}</span>
      </AppLink>
    </TooltipHint>
  );
}
