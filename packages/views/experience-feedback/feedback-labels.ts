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

export function experienceFeedbackTypeDocumentLabel(typeKey: string): string {
  return TYPE_DOCUMENT_LABELS[typeKey] ?? typeKey;
}

/** Type choices of the filters, named like the rows they select. */
export const EXPERIENCE_FEEDBACK_TYPE_OPTIONS: readonly { value: string; label: string }[] =
  Object.entries(TYPE_DOCUMENT_LABELS).map(([value, label]) => ({ value, label }));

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

/**
 * Status choices of the filters, named like the list's status pills so a
 * filter selects rows that read the same.
 */
export function experienceFeedbackStatusOptions(): { value: string; label: string }[] {
  return EXPERIENCE_FEEDBACK_STATUS_ORDER.map((value) => ({
    value,
    label: experienceFeedbackStatusLabel(value),
  }));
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
