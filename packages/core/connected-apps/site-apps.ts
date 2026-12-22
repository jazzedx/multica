import { queryOptions } from "@tanstack/react-query";
import { api } from "../api";
import { connectedAppsKeys } from "./queries";

/**
 * The caller's saved account for one site app. The sign-in form starts from
 * it, so nothing is kept between openings.
 */
export const siteAppInfoOptions = (wsId: string, slug: string) =>
  queryOptions({
    queryKey: [...connectedAppsKeys.all(wsId), "site", slug, "info"] as const,
    queryFn: () => api.getSiteAppInfo(slug),
    gcTime: 0,
    refetchOnMount: "always",
  });
