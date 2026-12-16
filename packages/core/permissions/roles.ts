import type { MemberRole } from "../types";

/** Workspace owner or admin (matches backend `isExperienceFeedbackAdmin` and permission rules). */
export function isWorkspaceAdminLike(role: MemberRole | null | undefined): boolean {
  return role === "owner" || role === "admin";
}