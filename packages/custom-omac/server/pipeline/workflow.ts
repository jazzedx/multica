import { stringifyYaml, type YamlValue } from "./yaml-lite.ts";

export const LINEAR_WORKFLOW_ID = "da89fee1-c56e-4bed-9268-c93983a65692";
export const LINEAR_WORKFLOW_NAME = "线性研发流水线";
export const LINEAR_PROJECT_ID = "547ea1d9-d4e3-4041-aa40-bd6db8275770";
export const LINEAR_PROJECT_NAME = "线性研发流水线";

export const REVIEW_COMMENT_TEMPLATE = [
  "## 人工门禁签认",
  "- 结论：确认 / 退回",
  "- 签认人：<姓名>",
  "- 门禁条件：",
  "  - [ ] schema 校验通过",
  "  - [ ] 独立评审通过（review.reviewer != implementation.author 且 verdict = approve）",
  "  - [ ] 实现声明的命令 exit_code 全为 0 且 stdout_hash 可复核",
  "  - [ ] CI 结论为绿（若可获取）",
  "  - [ ] changed_files 在路径白名单内",
  "  - [ ] 必需证据齐全",
  "- 证据引用：<evidence/<run>/<node>/<seq>.json>（hash: <sha256>）",
].join("\n");

export type HandlerType = "none" | "agent" | "member" | "squad";

export interface StationSpec {
  status_key: string;
  station: string;
  handler: { type: HandlerType; id?: string };
  next_status_key?: string;
  back_status_key?: string;
  confirm_before_advance?: boolean;
  skippable?: boolean;
  evidence_required: string[];
  evidence_format: string;
  manual_gate: boolean;
  instructions: string;
}

const EVIDENCE_FORMAT_NOTE =
  "证据写入 pipeline/state 分支 evidence/<run>/<node>/<seq>.json，只追加并带 prev_hash/hash 哈希链；在 issue 评论中贴出证据路径与哈希。";

export const LINEAR_STATIONS: readonly StationSpec[] = [
  {
    status_key: "todo",
    station: "待办",
    handler: { type: "none" },
    next_status_key: "flow_design",
    evidence_required: [],
    evidence_format: "无需证据；负责人确认后进入方案设计。",
    manual_gate: false,
    instructions:
      "新需求进入待办，由负责人确认后进入 flow_design（方案设计）。进入下一状态时按工位要求产出证据。",
  },
  {
    status_key: "flow_design",
    station: "方案设计",
    handler: { type: "agent", id: "b7cf74dd-afb8-434f-82db-0afc77308232" },
    next_status_key: "station_7",
    confirm_before_advance: true,
    skippable: true,
    evidence_required: ["implementation"],
    evidence_format:
      "implementation：node_id、author、commit、changed_files[]、commands[{cmd, exit_code, stdout_hash, tail}]、contract_refs[]；stdout_hash 为 tail 的 UTF-8 sha256。" +
      EVIDENCE_FORMAT_NOTE,
    manual_gate: false,
    instructions: [
      "输出方案设计：范围边界、技术方案、影响面与实施步骤。",
      "必须产出 implementation 证据（node_id、author、commit、changed_files[]、commands[{cmd, exit_code, stdout_hash, tail}]、contract_refs[]；stdout_hash = sha256(tail)），并写入 pipeline/state 分支证据链。",
      "完成后 next → station_7（开发）；需退回时 back → todo。",
    ].join("\n"),
  },
  {
    status_key: "station_7",
    station: "开发",
    handler: { type: "agent", id: "abe90ca8-bc70-4190-9d54-b7c21f5c9c21" },
    next_status_key: "stage_4",
    back_status_key: "flow_design",
    confirm_before_advance: true,
    evidence_required: ["implementation", "review"],
    evidence_format:
      "implementation（提交、变更文件、自测命令与 stdout_hash）+ review（reviewer != author、verdict approve|reject、findings[]）；" +
      EVIDENCE_FORMAT_NOTE,
    manual_gate: false,
    instructions: [
      "按已确认的方案实现代码与单元测试，记录变更文件与自测结果。",
      "必须产出 implementation 证据（node_id、author、commit、changed_files[]、commands[{cmd, exit_code, stdout_hash, tail}]、contract_refs[]；stdout_hash = sha256(tail)）与独立 review 证据（reviewer != author、verdict approve|reject、findings[]）。",
      "完成后 next → stage_4（业务测试）；需退回时 back → flow_design（方案设计）。",
    ].join("\n"),
  },
  {
    status_key: "stage_4",
    station: "业务测试",
    handler: { type: "agent", id: "284b9e93-92da-4216-8018-7d953ec1fe55" },
    next_status_key: "flow_review",
    back_status_key: "station_7",
    confirm_before_advance: true,
    skippable: true,
    evidence_required: ["implementation", "review"],
    evidence_format:
      "implementation（测试命令、exit_code、stdout_hash、tail）+ review（verdict、findings[]）；" +
      EVIDENCE_FORMAT_NOTE,
    manual_gate: false,
    instructions: [
      "按验收标准执行业务场景测试与回归，记录用例、结果与缺陷。",
      "必须产出 implementation 证据（测试命令 commands[{cmd, exit_code, stdout_hash, tail}]、changed_files[]）与 review 证据（verdict、findings[]）。",
      "完成后 next → flow_review（人工审核）；需退回时 back → station_7（开发）。",
    ].join("\n"),
  },
  {
    status_key: "flow_review",
    station: "人工审核",
    handler: { type: "member", id: "30dc0192-201a-4ca2-8435-622c1fd8ae24" },
    next_status_key: "flow_merge",
    back_status_key: "stage_4",
    skippable: true,
    evidence_required: ["review", "gate"],
    evidence_format:
      "人工评审评论模板（结论：确认/退回、签认人、门禁条件逐项勾选、证据引用）+ gate 报告（checks[]、verdict、evidence_hashes[]、timestamp）。",
    manual_gate: true,
    instructions: [
      "人工审核交付物与测试结论，通过后进入代码合并。",
      "人工门禁统一用 `multica issue wakeup` 等待签认（event=comment.created 且 filter-actor-type=member）。",
      "评审评论必须使用模板：结论（确认/退回）、签认人、门禁条件逐项勾选（schema 校验、独立评审、命令 exit_code 全 0 且 stdout_hash 可复核、CI 为绿、changed_files 白名单、必需证据齐全）、证据引用（证据路径与 hash）。",
      `模板：\n${REVIEW_COMMENT_TEMPLATE}`,
      "确认后 next → flow_merge（代码合并）；退回时 back → stage_4（业务测试）。",
    ].join("\n"),
  },
  {
    status_key: "flow_merge",
    station: "代码合并",
    handler: { type: "agent", id: "6b120b93-056f-461a-8c0d-ee0b1d1a694f" },
    next_status_key: "done",
    back_status_key: "flow_review",
    confirm_before_advance: true,
    evidence_required: ["gate", "implementation"],
    evidence_format:
      "gate（checks[]、verdict pass、evidence_hashes[]、timestamp）+ 合并结果证据（commit、变更文件、合并命令）；" +
      EVIDENCE_FORMAT_NOTE,
    manual_gate: false,
    instructions: [
      "完成代码合并并记录合并结果与影响。",
      "必须产出 gate 证据（checks[]、verdict、evidence_hashes[]、timestamp）与合并结果 evidence（commit、changed_files[]、合并命令 exit_code 与 stdout_hash），按 squash 策略合并。",
      "完成后 next → done；需退回时 back → flow_review（人工审核）。",
    ].join("\n"),
  },
  {
    status_key: "done",
    station: "完成",
    handler: { type: "none" },
    evidence_required: [],
    evidence_format: "流程完成，证据链保留在 pipeline/state 分支。",
    manual_gate: false,
    instructions: "流程完成，保留证据链与合并结果记录。",
  },
  {
    status_key: "cancelled",
    station: "取消",
    handler: { type: "none" },
    evidence_required: [],
    evidence_format: "流程取消。",
    manual_gate: false,
    instructions: "流程取消。",
  },
];

export function stationForStatus(status: string): StationSpec | undefined {
  return LINEAR_STATIONS.find((station) => station.status_key === status);
}

export function nextStatusFor(status: string): string | undefined {
  return stationForStatus(status)?.next_status_key;
}

/** Agent that owns the station after `status`; used as the wakeup target at a manual gate. */
export function nextStationAgentForStatus(status: string): string | undefined {
  const nextKey = stationForStatus(status)?.next_status_key;
  if (!nextKey) return undefined;
  const next = stationForStatus(nextKey);
  return next?.handler.type === "agent" ? next.handler.id : undefined;
}

export function backStatusFor(status: string): string | undefined {
  return stationForStatus(status)?.back_status_key;
}

export function stationInstructions(status: string): string | undefined {
  return stationForStatus(status)?.instructions;
}

/** Status -> station/owner/agent/evidence mapping persisted as pipeline/workflow.yaml. */
export function workflowMapping(): YamlValue {
  const statuses: Record<string, YamlValue> = {};
  for (const station of LINEAR_STATIONS) {
    statuses[station.status_key] = {
      station: station.station,
      handler_type: station.handler.type,
      ...(station.handler.id ? { handler_id: station.handler.id } : {}),
      ...(station.next_status_key ? { next_status_key: station.next_status_key } : {}),
      ...(station.back_status_key ? { back_status_key: station.back_status_key } : {}),
      confirm_before_advance: Boolean(station.confirm_before_advance),
      skippable: Boolean(station.skippable),
      manual_gate: station.manual_gate,
      evidence_required: [...station.evidence_required],
      evidence_format: station.evidence_format,
    };
  }
  return {
    workflow: {
      id: LINEAR_WORKFLOW_ID,
      name: LINEAR_WORKFLOW_NAME,
      project_id: LINEAR_PROJECT_ID,
      project_name: LINEAR_PROJECT_NAME,
    },
    statuses,
    evidence: {
      types: ["implementation", "review", "gate"],
      chain: "prev_hash + hash (sha256 of canonical JSON)",
      path: "evidence/<run>/<node>/<seq>.json",
    },
    review_comment_template: REVIEW_COMMENT_TEMPLATE,
    manual_gate_wait: "multica issue wakeup create <issue> --event comment.created --filter-actor-type member --filter-actor-id <member-id>",
  };
}

export function workflowMappingYaml(): string {
  return stringifyYaml(workflowMapping());
}

export interface WorkflowStepLike {
  status_key: string;
  handler?: { type: string; id?: string };
  instructions?: string;
  next_status_key?: string;
  back_status_key?: string;
  confirm_before_advance?: boolean;
  skippable?: boolean;
  [key: string]: unknown;
}

/**
 * Builds updated steps for `multica workflow update --steps-file`: keeps every
 * existing handler, next/back, confirm and skippable flag untouched and only
 * fills the station instructions (plus the workflow's review template).
 */
export function buildUpdatedWorkflowSteps(currentSteps: readonly WorkflowStepLike[]): WorkflowStepLike[] {
  return currentSteps.map((step) => {
    const spec = stationForStatus(step.status_key);
    if (!spec) return { ...step };
    return { ...step, instructions: spec.instructions };
  });
}
