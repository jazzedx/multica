import { queryOptions } from "@tanstack/react-query";
import {
  getCompanyMemberActivity,
  type CompanyFilter,
  type CompanyUsagePeriod,
} from "@multica/core/company-usage";

export interface PlatformBoardQuery {
  days: CompanyUsagePeriod;
  company: CompanyFilter;
  scope: string;
  tz: string;
}

/** The platform management board's report; its own query key. */
export function platformBoardOptions(wsId: string, query: PlatformBoardQuery) {
  return queryOptions({
    queryKey: ["platform-board", wsId, query.days, query.company, query.scope, query.tz] as const,
    queryFn: () => getCompanyMemberActivity(query.days, query.tz, query.company, query.scope),
    enabled: !!wsId,
    staleTime: 5 * 60_000,
    retry: false,
    // Keep the last report on screen while a new company or period loads.
    placeholderData: (previous) => previous,
  });
}
