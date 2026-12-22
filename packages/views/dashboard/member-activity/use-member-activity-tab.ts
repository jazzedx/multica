"use client";

import { isWorkspaceAdminLike, useCurrentMember } from "@multica/core/permissions";
import { useMemberActivityT } from "./i18n";

/** The `?tab=` value of the Member activity tab on the Statistics page. */
export const MEMBER_ACTIVITY_TAB = "members";

/**
 * Whether this viewer gets the tab, and its label. Owners and admins only; the
 * server refuses everyone else, so a shared link just opens the default tab.
 */
export function useMemberActivityTab(wsId: string): { visible: boolean; label: string } {
  const { t } = useMemberActivityT();
  const { role } = useCurrentMember(wsId);
  return { visible: isWorkspaceAdminLike(role), label: t(($) => $.tab) };
}
