import type { ExperienceFeedbackSummary } from "./types";

/**
 * App Rail badge: viewers who may triage (summary.can_manage) see 待受理 +
 * 待我验证; everyone else 待我验证 only. The server decides who may triage,
 * so the badge never counts a queue the viewer cannot open.
 */
export function experienceFeedbackRailBadgeCount(
  summary: ExperienceFeedbackSummary | undefined,
): number {
  const needsVerify = summary?.needs_verify_for_reporter ?? 0;
  if (!summary?.can_manage) return needsVerify;
  return (summary.pending_for_admin ?? 0) + needsVerify;
}
