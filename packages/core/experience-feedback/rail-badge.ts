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

/**
 * The hub view the rail entry opens: the queue its badge counts, so a click
 * lands on the items that need the viewer. The intake queue comes first for
 * viewers who may triage; null opens the plain hub.
 */
export function experienceFeedbackRailView(
  summary: ExperienceFeedbackSummary | undefined,
): "pending_admin" | "needs_verify" | null {
  if (summary?.can_manage && (summary.pending_for_admin ?? 0) > 0) return "pending_admin";
  if ((summary?.needs_verify_for_reporter ?? 0) > 0) return "needs_verify";
  return null;
}
