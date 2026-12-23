import type { CompanyUsageWorkspace } from "@multica/core/company-usage";

/**
 * Whether a detail row links into its workspace's own usage page. Only
 * workspaces the viewer is a member of open; the rest show numbers only,
 * because entering them would land on a page the viewer cannot read.
 */
export function companyWorkspaceIsOpenable(row: Pick<CompanyUsageWorkspace, "slug" | "viewer_role">): boolean {
  return row.viewer_role !== null && row.slug !== "";
}

/** The role label key for a viewer role, or null when it is not one we name. */
export function companyRoleKey(role: string | null): "owner" | "admin" | "member" | "guest" | null {
  switch (role) {
    case "owner":
    case "admin":
    case "member":
    case "guest":
      return role;
    default:
      return null;
  }
}
