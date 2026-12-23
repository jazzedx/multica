import type { DecisionCondition, DecisionKind, DecisionRecord } from "./model";

export type SignoffChoice = "approve" | "reject";
export type EscalationChoice = "retry_extra" | "adjust_acceptance" | "manual_takeover" | "terminate";
export type InterventionChoice = "redispatch" | "manual_takeover" | "terminate";
export type DecisionChoice = SignoffChoice | EscalationChoice | InterventionChoice;

export interface DecisionAttemptInput {
  attempt: number;
  verdict: string;
  reason: string;
  evidence_path: string;
  at: string;
}

export interface DecisionRequest {
  kind: DecisionKind;
  run_id: string;
  node_id: string;
  node_identifier: string;
  issue_id: string;
  issue_identifier: string;
  gate_name: string;
  status_from: string;
  next_status_key?: string | null;
  back_status_key?: string | null;
  choice: DecisionChoice;
  actor: string;
  comment: string;
  auto_advance?: boolean;
  conditions?: DecisionCondition[];
  reason?: string;
  attempts?: DecisionAttemptInput[];
  evidence_path?: string | null;
  gate_hash?: string | null;
}

export interface ComposeDecisionInput {
  id: string;
  at: string;
  request: DecisionRequest;
}

export interface ComposedDecision {
  record: Omit<DecisionRecord, "path">;
  comment: string;
  statusUpdate: { issue_id: string; status: string } | null;
  idempotencyKey: string;
}

const SIGNOFF_CHOICE_LABEL: Record<SignoffChoice, string> = {
  approve: "确认（通过并签认）",
  reject: "退回修改",
};

const ESCALATION_CHOICE_LABEL: Record<EscalationChoice, string> = {
  retry_extra: "追加一次重试（上限 +1）",
  adjust_acceptance: "调整验收标准",
  manual_takeover: "人工接管",
  terminate: "终止运行",
};

const ESCALATION_CHOICE_ACTION: Record<EscalationChoice, string> = {
  retry_extra: "保留验收标准 AC，记录追加重试决策；由成员按控制循环配置（max_retries）执行并重新派发修复。",
  adjust_acceptance: "记录阈值调整原因，回到验收文档修订后再重新判门；该变更应写入验收文档历史版本。",
  manual_takeover: "运行保持阻塞，由人工在仓库完成修改并提交证据，之后通过 pipeline resume 继续对账。",
  terminate: "保留全部证据与决策记录，标记为未交付，不合并任何开发分支。",
};

const SIGNOFF_CHOICES = new Set<string>(["approve", "reject"]);
const ESCALATION_CHOICES = new Set<string>(["retry_extra", "adjust_acceptance", "manual_takeover", "terminate"]);
const INTERVENTION_CHOICES = new Set<string>(["redispatch", "manual_takeover", "terminate"]);

const INTERVENTION_CHOICE_LABEL: Record<InterventionChoice, string> = {
  redispatch: "重新派发 / 重新处理",
  manual_takeover: "转人工接管（暂停自动推进）",
  terminate: "终止运行",
};

const INTERVENTION_CHOICE_ACTION: Record<InterventionChoice, string> = {
  redispatch: "清除该节点派发记录并重置为待派发，控制循环下一轮会重新派发给 Agent 或重新判门。",
  manual_takeover: "将 Issue 置为 blocked 并标记节点阻塞，控制循环暂停该运行的自动推进，由人工接管处理。",
  terminate: "保留全部证据与决策记录，标记为未交付，取消运行及活动 Issue，不合并任何开发分支。",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown): string => (typeof value === "string" ? value : "");

const asNullableString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

export type DecisionValidation =
  | { ok: true; value: DecisionRequest }
  | { ok: false; error: string };

export function validateDecisionRequest(raw: unknown): DecisionValidation {
  if (!isRecord(raw)) return { ok: false, error: "请求体必须是 JSON 对象" };
  const kind =
    raw.kind === "signoff" || raw.kind === "escalation" || raw.kind === "intervention"
      ? raw.kind
      : null;
  if (!kind) return { ok: false, error: "kind 必须是 signoff、escalation 或 intervention" };
  const choice = asString(raw.choice);
  if (kind === "signoff" && !SIGNOFF_CHOICES.has(choice)) {
    return { ok: false, error: "签认 choice 必须是 approve 或 reject" };
  }
  if (kind === "escalation" && !ESCALATION_CHOICES.has(choice)) {
    return { ok: false, error: "升级决策 choice 必须是 retry_extra / adjust_acceptance / manual_takeover / terminate" };
  }
  if (kind === "intervention" && !INTERVENTION_CHOICES.has(choice)) {
    return { ok: false, error: "卡住处理 choice 必须是 redispatch / manual_takeover / terminate" };
  }
  const actor = asString(raw.actor).trim();
  if (!actor) return { ok: false, error: "缺少签认人（actor）" };
  const required: Array<keyof DecisionRequest> = [
    "run_id",
    "node_id",
    "issue_id",
    "gate_name",
  ];
  for (const field of required) {
    if (!asString(raw[field]).trim()) {
      return { ok: false, error: `缺少字段 ${field}` };
    }
  }
  const autoAdvance = kind === "signoff" ? raw.auto_advance !== false : false;
  const nextStatusKey = asNullableString(raw.next_status_key);
  const backStatusKey = asNullableString(raw.back_status_key);
  if (kind === "signoff" && autoAdvance) {
    const target = choice === "approve" ? nextStatusKey : backStatusKey;
    if (!target) {
      return {
        ok: false,
        error: choice === "approve" ? "自动流转需要 next_status_key" : "退回修改需要 back_status_key",
      };
    }
  }
  const conditionsRaw = Array.isArray(raw.conditions) ? raw.conditions : [];
  const conditions: DecisionCondition[] = conditionsRaw
    .filter(isRecord)
    .map((item) => ({ label: asString(item.label), checked: item.checked === true }));
  const attemptsRaw = Array.isArray(raw.attempts) ? raw.attempts : [];
  const attempts: DecisionAttemptInput[] = attemptsRaw.filter(isRecord).map((item) => ({
    attempt: typeof item.attempt === "number" ? item.attempt : 0,
    verdict: asString(item.verdict),
    reason: asString(item.reason),
    evidence_path: asString(item.evidence_path),
    at: asString(item.at),
  }));
  const comment = asString(raw.comment).trim();
  if (comment.length > 4000) return { ok: false, error: "意见过长（最多 4000 字符）" };

  return {
    ok: true,
    value: {
      kind,
      run_id: asString(raw.run_id).trim(),
      node_id: asString(raw.node_id).trim(),
      node_identifier: asString(raw.node_identifier).trim() || asString(raw.node_id).trim(),
      issue_id: asString(raw.issue_id).trim(),
      issue_identifier: asString(raw.issue_identifier).trim() || asString(raw.issue_id).trim(),
      gate_name: asString(raw.gate_name).trim(),
      status_from: asString(raw.status_from).trim(),
      next_status_key: nextStatusKey,
      back_status_key: backStatusKey,
      choice: choice as DecisionChoice,
      actor,
      comment,
      auto_advance: autoAdvance,
      conditions,
      reason: asString(raw.reason).trim(),
      attempts,
      evidence_path: asNullableString(raw.evidence_path),
      gate_hash: asNullableString(raw.gate_hash),
    },
  };
}

function signoffStatusTarget(request: DecisionRequest): string | null {
  if (request.kind !== "signoff") return null;
  if (request.auto_advance === false) return null;
  return request.choice === "approve" ? request.next_status_key ?? null : request.back_status_key ?? null;
}

function escalationStatusTarget(request: DecisionRequest): string | null {
  if (request.kind !== "escalation" && request.kind !== "intervention") return null;
  if (request.choice === "terminate") return "cancelled";
  if (request.kind === "intervention" && request.choice === "manual_takeover") return "blocked";
  return null;
}

function composeInterventionComment(input: ComposeDecisionInput, statusTo: string | null): string {
  const { request } = input;
  const label = INTERVENTION_CHOICE_LABEL[request.choice as InterventionChoice] ?? request.choice;
  return [
    "## 卡住处理",
    `- 操作：${label}`,
    `- 操作人：${request.actor}`,
    `- 节点：${request.node_identifier}`,
    `- 门禁：${request.gate_name}`,
    `- 原因：${request.reason || "控制循环未继续推进"}`,
    `- 执行动作：${INTERVENTION_CHOICE_ACTION[request.choice as InterventionChoice]}`,
    `- 结果状态：${statusTo ?? "保持当前状态"}`,
    `- 意见：${request.comment || "无"}`,
    `- 决策记录：decisions/${input.id}.json`,
  ].join("\n");
}

function composeSignoffComment(input: ComposeDecisionInput, statusTo: string | null): string {
  const { request } = input;
  const approved = request.choice === "approve";
  const conditions =
    (request.conditions ?? []).length > 0
      ? (request.conditions ?? []).map(
          (condition) => `  - [${condition.checked ? "x" : " "}] ${condition.label}`,
        )
      : ["  - [ ] 未提供门禁条件"];
  const advanceLine =
    statusTo ??
    (request.auto_advance === false ? "否（不自动流转）" : "无可用目标状态");
  return [
    "## 人工门禁签认",
    `- 结论：${approved ? "确认" : "退回"}`,
    `- 签认人：${request.actor}`,
    `- 节点：${request.node_identifier}`,
    `- 门禁：${request.gate_name}`,
    `- 签认后自动流转：${advanceLine}`,
    "- 门禁条件：",
    ...conditions,
    `- 意见：${request.comment || "无"}`,
    `- 证据引用：${request.evidence_path ?? "未关联"}（hash: ${request.gate_hash ?? "—"}）`,
    `- 决策记录：decisions/${input.id}.json`,
  ].join("\n");
}

function composeEscalationComment(input: ComposeDecisionInput): string {
  const { request } = input;
  const label = ESCALATION_CHOICE_LABEL[request.choice as EscalationChoice] ?? request.choice;
  const attempts = (request.attempts ?? []).map(
    (attempt, index) =>
      `${index + 1}. attempt ${attempt.attempt}: ${attempt.verdict || "unknown"} - ${attempt.reason || "见门禁报告"}（证据: ${attempt.evidence_path || "未记录"}${attempt.at ? ` · ${attempt.at}` : ""}）`,
  );
  const note =
    request.choice === "terminate"
      ? "- 说明：已终止运行并标记为未交付；未完成节点与活动 Issue 已取消，不合并任何开发分支。"
      : "- 说明：当前控制循环契约仅支持评论 + 人工步骤，恢复动作由成员按所选选项执行。";
  return [
    "## 升级决策",
    `- 决策：${label}`,
    `- 决策人：${request.actor}`,
    `- 节点：${request.node_identifier}`,
    `- 门禁：${request.gate_name}`,
    `- 升级原因：${request.reason ?? "—"}`,
    `- 建议动作：${ESCALATION_CHOICE_ACTION[request.choice as EscalationChoice]}`,
    "- 尝试记录：",
    ...(attempts.length > 0 ? attempts : ["  1. 暂无尝试记录"]),
    `- 意见：${request.comment || "无"}`,
    `- 证据引用：${request.evidence_path ?? "未关联"}（hash: ${request.gate_hash ?? "—"}）`,
    `- 决策记录：decisions/${input.id}.json`,
    note,
  ].join("\n");
}

export function composeDecision(input: ComposeDecisionInput): ComposedDecision {
  const { request, id, at } = input;
  const statusTo = signoffStatusTarget(request) ?? escalationStatusTarget(request);
  const choiceLabel =
    request.kind === "signoff"
      ? SIGNOFF_CHOICE_LABEL[request.choice as SignoffChoice]
      : request.kind === "intervention"
        ? INTERVENTION_CHOICE_LABEL[request.choice as InterventionChoice]
        : ESCALATION_CHOICE_LABEL[request.choice as EscalationChoice];
  const record: Omit<DecisionRecord, "path"> = {
    id,
    run_id: request.run_id,
    kind: request.kind,
    node_id: request.node_id,
    node_identifier: request.node_identifier,
    issue_id: request.issue_id,
    issue_identifier: request.issue_identifier,
    gate_name: request.gate_name,
    choice: request.choice,
    choice_label: choiceLabel,
    actor: request.actor,
    comment: request.comment,
    auto_advance: request.kind === "signoff" && request.auto_advance !== false,
    status_from: request.status_from,
    status_to: statusTo,
    conditions: request.conditions ?? [],
    at,
  };
  return {
    record,
    comment:
      request.kind === "signoff"
        ? composeSignoffComment(input, statusTo)
        : request.kind === "intervention"
          ? composeInterventionComment(input, statusTo)
          : composeEscalationComment(input),
    statusUpdate: statusTo ? { issue_id: request.issue_id, status: statusTo } : null,
    idempotencyKey: `pipeline-console:decision:${id}`,
  };
}

export function createDecisionId(nowMs: number, randomPart: string): string {
  const compact = new Date(nowMs).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const suffix = randomPart.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "decision";
  return `dec-${compact}-${suffix}`;
}

export function verifyDecisionRecordMatchesRequest(record: Omit<DecisionRecord, "path">, request: DecisionRequest): boolean {
  return (
    record.run_id === request.run_id &&
    record.node_id === request.node_id &&
    record.issue_id === request.issue_id &&
    record.choice === request.choice &&
    record.actor === request.actor
  );
}
