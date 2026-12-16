import type { MemberRole } from "../types";
import { isWorkspaceAdminLike } from "../permissions/roles";
import type { ExperienceFeedbackSummary } from "./types";

/** App Rail badge: admins = 待我处理 + 待我验证; members = 待我验证 only. */
export function experienceFeedbackRailBadgeCount(
  summary: ExperienceFeedbackSummary | undefined,
  role: MemberRole | null | undefined,
): number {
  const needsVerify = summary?.needs_verify_for_reporter ?? 0;
  if (!isWorkspaceAdminLike(role)) return needsVerify;
  return (summary?.pending_for_admin ?? 0) + needsVerify;
}