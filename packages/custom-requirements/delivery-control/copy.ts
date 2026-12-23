import type { SpecStatus } from "./model";

export const SPEC_STATUS_LABELS: Record<SpecStatus, string> = {
  missing: "未撰写",
  draft: "草稿",
  clarifying: "待澄清",
  finalized: "已定稿",
};
