import { z } from "zod";
import { parseWithFallback } from "@multica/core/api";
import type { Issue } from "@multica/core/types";
import { parseOpenQuestions } from "../delivery-control/model";
import { parseRequirementSections } from "./research/requirement-model";

const text = z.string().catch("");
const gate = z.boolean().catch(false);
const schema = z.object({
  issue_revision: z.int().positive(),
  updated_at: z.iso.datetime({ offset: true }).optional().catch(undefined),
  scope_changed: gate,
  pending_check: z.enum(["technical", "release", "online", "returned"]).optional(),
  can_check: gate,
  revision: z.int().nonnegative(),
  delivery: z.object({
    next_action: text,
    blocking_reason: text,
    handoff_owner: text,
    remaining_scope: text,
  }).nullable(),
  receipt: z.object({
    revision: z.int().positive(),
    decision: z.enum(["received", "returned"]),
    reason: text,
  }).nullable(),
  can_receive: gate,
  can_accept: gate,
  can_review: gate,
  can_edit: gate,
  acceptance: z.enum(["pending", "accepted", "returned"]),
});
export type Evidence = z.infer<typeof schema>;

export function readEvidence(raw: unknown) {
  return parseWithFallback<Evidence | null>(raw, schema, null, {
    endpoint: "GET /api/issues/{id}/latest-delivery",
    sensitive: true,
  });
}

export type StepIssue = Pick<Issue, "status" | "status_category" | "description" | "revision" | "blocked_by" | "blocked_count">;
type Context = {
  issue: StepIssue;
  owner: string | null;
  reviewer: string | null;
  evidence: Evidence | null;
  candidate: boolean;
  action?: string;
  mine: boolean;
};

export const stepCopy = {
  label: "当前需求的下一步",
  owner: "负责人",
  blocker: "阻塞",
  acceptance: "验收条件",
  version: (value: number) => `交件第 ${value} 版`,
  updated: "更新于",
  unknown: "待核实",
  loading: "正在核对当前版本…",
  refresh: "刷新",
  detail: "查看依据",
  assign: "需要指定",
  absent: "尚未列明",
  none: "暂无已知阻塞",
  noEvidence: "没有可核验的交件",
  incomplete: "验收记录不完整",
  changed: "需求范围已变，请更新交件",
  returned: "按退回意见补证",
  review: "核对范围并验收",
  receipt: "核收交件",
  waiting: "等待需求方验收",
  technical: "独立核对代码与权限",
  release: "核对发布授权和回退办法",
  online: "验证上线结果",
  technicalOwner: "有权独立复验的成员",
  releaseOwner: "发布记录负责人",
  returnedCheck: "检查未通过，请补证",
  waitingReceipt: "等待独立核收",
  accepted: "已验收",
  blocked: "等待依赖解除",
  waitingOn: "核实依赖和复查日期",
  add: "补充材料",
  candidate: "确认范围和负责人",
  clarify: "补充验收条件",
  revisit: "查看待补材料",
  ended: "已终止",
  na: "不适用",
  verify: "核实当前版本",
  pending: "待验收",
  open: "打开任务",
  reviewOpen: "去任务核对",
  fallback: "核对当前阶段",
} as const;

// A status, workflow gate, successful run or receipt alone is never sign-off.
export function nextStep({ issue, owner, reviewer, evidence, candidate, action, mine }: Context) {
  const c = stepCopy;
  const criteria = parseRequirementSections(issue.description).acceptance.join(" · ");
  const delivery = evidence?.delivery;
  const receipt = evidence?.receipt;
  const start = {
    owner: delivery?.handoff_owner || owner || c.assign,
    criteria: criteria || c.absent,
    blocker: c.none as string,
    action: c.detail as string,
  };
  if (!evidence || issue.revision !== evidence.issue_revision ||
    Boolean(evidence.revision) !== Boolean(delivery) ||
    (receipt && receipt.revision !== evidence.revision) ||
    (evidence.acceptance !== "pending" && receipt?.decision !== "received")) {
    return { ...start, owner: owner || c.unknown, next: c.verify, blocker: c.incomplete, action: c.refresh };
  }
  if (issue.status === "cancelled" || issue.status_category === "closed") {
    return { ...start, next: c.ended, blocker: c.na, criteria: c.na };
  }
  if (evidence.scope_changed) {
    return { ...start, next: c.returned, blocker: c.changed, action: evidence.can_edit ? c.open : c.detail };
  }
  if (evidence.acceptance === "accepted" && issue.status === "done") {
    return { ...start, next: c.accepted };
  }
  if (receipt?.decision === "returned" || evidence.acceptance === "returned") {
    return {
      ...start, next: c.returned, action: evidence.can_edit ? c.open : c.detail,
      blocker: receipt?.decision === "returned" ? receipt.reason : delivery?.remaining_scope || c.revisit,
    };
  }
  const question = parseOpenQuestions(issue.description).find((q) => q.blocking);
  const dep = issue.blocked_by?.find((b) => !b.closed);
  const blocker = delivery?.blocking_reason || question?.text || (dep && [dep.identifier, dep.title].join(" "));
  if (blocker || issue.status === "blocked" || (issue.blocked_count ?? 0) > 0) {
    return { ...start, blocker: blocker || c.waitingOn, next: mine ? c.add : c.blocked, action: mine ? c.open : c.detail };
  }
  if (delivery && !receipt) {
    return { ...start, next: evidence.can_receive ? c.receipt : c.waitingReceipt,
      action: evidence.can_receive ? c.reviewOpen : c.detail, owner: reviewer || c.assign };
  }
  if (evidence.pending_check === "returned") {
    return { ...start, next: c.returned, blocker: c.returnedCheck, action: evidence.can_edit ? c.open : c.detail };
  }
  if (evidence.pending_check) {
    return { ...start, next: c[evidence.pending_check],
      owner: evidence.pending_check === "technical" ? c.technicalOwner : c.releaseOwner,
      action: evidence.can_check ? c.reviewOpen : c.detail };
  }
  if (receipt?.decision === "received") {
    const canDecide = evidence.can_review || evidence.can_accept;
    return { ...start, next: canDecide ? c.review : c.waiting, owner: reviewer || c.assign,
      action: canDecide ? c.reviewOpen : c.detail };
  }
  if (issue.status === "in_review" || issue.status === "done" || issue.status_category === "done") {
    return { ...start, next: c.pending, blocker: c.noEvidence, owner: reviewer || c.assign };
  }
  if (candidate || !owner) {
    return { ...start, next: c.candidate, blocker: !owner ? c.assign : criteria ? c.none : c.clarify };
  }
  return { ...start, next: action || c.fallback, action: mine ? c.open : c.detail };
}
