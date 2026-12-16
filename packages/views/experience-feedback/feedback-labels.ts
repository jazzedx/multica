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

export function experienceFeedbackTypeDocumentLabel(typeKey: string): string {
  return TYPE_DOCUMENT_LABELS[typeKey] ?? typeKey;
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

export type ExperienceFeedbackStatusDot = "ring" | "brand" | "pulse" | "solid";

export function experienceFeedbackStatusDotVariant(
  status: string,
  typeKey?: string,
): ExperienceFeedbackStatusDot {
  if (status === "pending") return "ring";
  if (status === "closed" || status === "declined") return "solid";
  if (status === "in_progress") return "pulse";
  if (status === "accepted" && typeKey === "requirement") return "pulse";
  return "brand";
}

export function experienceFeedbackTypeLabel(typeKey: string): string {
  return TYPE_LABELS[typeKey] ?? typeKey;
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