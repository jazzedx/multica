const TYPE_LABELS: Record<string, string> = {
  problem: "问题",
  optimization: "优化",
  requirement: "需求",
};

const TYPE_DOCUMENT_LABELS: Record<string, string> = {
  problem: "问题单",
  optimization: "优化单",
  requirement: "需求单",
};

/**
 * One hue per feedback type, so a row's type reads at a glance from the type
 * tag, the display id prefix and the title's leading dot alike. The three
 * hues: destructive (broken), info (slower than it should be), yellow
 * (not built yet). Anything unknown falls back to the muted tail.
 */
export type FeedbackTypeTone = "problem" | "optimization" | "requirement" | "unknown";

export function experienceFeedbackTypeTone(typeKey: string): FeedbackTypeTone {
  return typeKey === "problem" || typeKey === "optimization" || typeKey === "requirement"
    ? typeKey
    : "unknown";
}

/** Foreground/text colour for a type hue. */
export function experienceFeedbackTypeTextClass(typeKey: string): string {
  switch (experienceFeedbackTypeTone(typeKey)) {
    case "problem":
      return "text-destructive";
    case "optimization":
      return "text-info";
    case "requirement":
      return "text-yellow-600 dark:text-yellow-400";
    default:
      return "text-muted-foreground";
  }
}

/** Small solid dot in the type hue. */
export function experienceFeedbackTypeDotClass(typeKey: string): string {
  switch (experienceFeedbackTypeTone(typeKey)) {
    case "problem":
      return "bg-destructive";
    case "optimization":
      return "bg-info";
    case "requirement":
      return "bg-yellow-500";
    default:
      return "bg-muted-foreground/60";
  }
}

export function experienceFeedbackTypeDocumentLabel(typeKey: string): string {
  return TYPE_DOCUMENT_LABELS[typeKey] ?? typeKey;
}

export type ExperienceFeedbackStatusDot = "ring" | "brand" | "pulse" | "solid" | "success";

/**
 * The workflow states, in the order the feedback moves through them, with
 * the display label each state gets for a given type. `accepted` means
 * "being specified" for a requirement and "picked up" for the other two.
 */
export const EXPERIENCE_FEEDBACK_STATUS_ORDER = [
  "pending",
  "accepted",
  "in_progress",
  "awaiting_verification",
  "closed",
  "declined",
] as const;

export const EXPERIENCE_FEEDBACK_TERMINAL_STATUSES: readonly string[] = ["closed", "declined"];

export function isExperienceFeedbackTerminalStatus(status: string): boolean {
  return EXPERIENCE_FEEDBACK_TERMINAL_STATUSES.includes(status);
}

/** List + drawer display labels (not raw DB enums). */
export function experienceFeedbackStatusLabel(status: string, typeKey?: string): string {
  switch (status) {
    case "pending":
      return "待处理";
    case "accepted":
      return typeKey === "requirement" ? "设计中" : "已接纳";
    case "declined":
      return "未接纳";
    case "in_progress":
      return "开发中";
    case "awaiting_verification":
      return "待验证";
    case "closed":
      return "已闭环";
    default:
      return status;
  }
}

export function experienceFeedbackStatusDotVariant(
  status: string,
  typeKey?: string,
): ExperienceFeedbackStatusDot {
  if (status === "pending") return "ring";
  if (status === "closed") return "success";
  if (status === "declined") return "solid";
  if (status === "in_progress") return "pulse";
  if (status === "accepted" && typeKey === "requirement") return "pulse";
  return "brand";
}

export function experienceFeedbackTypeLabel(typeKey: string): string {
  return TYPE_LABELS[typeKey] ?? typeKey;
}

/** Copy for the decline confirm (pending → declined). */
export function experienceFeedbackDeclineConfirmMessage(
  displayId: string,
  typeKey: string,
): string {
  const from = experienceFeedbackStatusLabel("pending", typeKey);
  const to = experienceFeedbackStatusLabel("declined", typeKey);
  return `${displayId}流程状态将由${from}流转到${to}，是否继续？`;
}

/** Copy for verify-pass confirm (awaiting_verification → closed). */
export function experienceFeedbackVerifyPassConfirmMessage(
  displayId: string,
  typeKey: string,
): string {
  const from = experienceFeedbackStatusLabel("awaiting_verification", typeKey);
  const to = experienceFeedbackStatusLabel("closed", typeKey);
  return `${displayId}流程状态将由${from}流转到${to}，是否继续？`;
}

/**
 * The workflow edges the state machine allows, keyed by the state they start
 * from and carrying the action the server expects. This mirrors the server's
 * permission matrix for the ADMIN view; the list rows normally narrow it with
 * the per-row `transitions` the server hands to the current viewer, and this
 * table is the fallback for a stale cached row.
 */
export const EXPERIENCE_FEEDBACK_WORKFLOW_CHOICES: Record<
  string,
  { to_status: string; action: string }[]
> = {
  pending: [
    { to_status: "accepted", action: "accept" },
    { to_status: "declined", action: "decline" },
  ],
  accepted: [
    { to_status: "in_progress", action: "start_progress" },
    { to_status: "pending", action: "rollback" },
  ],
  in_progress: [
    { to_status: "awaiting_verification", action: "request_verification" },
    { to_status: "accepted", action: "rollback" },
    { to_status: "pending", action: "rollback" },
  ],
  awaiting_verification: [
    { to_status: "closed", action: "verify_pass" },
    { to_status: "in_progress", action: "verify_reject" },
    { to_status: "accepted", action: "rollback" },
    { to_status: "pending", action: "rollback" },
  ],
  closed: [
    { to_status: "awaiting_verification", action: "rollback" },
    { to_status: "in_progress", action: "rollback" },
    { to_status: "accepted", action: "rollback" },
    { to_status: "pending", action: "rollback" },
  ],
  declined: [{ to_status: "pending", action: "rollback" }],
};
