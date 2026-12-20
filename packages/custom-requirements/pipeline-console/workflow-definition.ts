/**
 * Workflow definition page model (Stage 3).
 *
 * The server builds the definition from the state branch `pipeline/workflow.yaml`
 * (and optional read-only workspace workflows from the Multica workflow API).
 * The browser keeps a draft, validates references, previews the declarative
 * YAML and computes diffs before saving.
 */

export type WorkflowHandlerType = "none" | "agent" | "member" | "squad";

export type WorkflowSource = "state_branch" | "workflow_api" | "demo";

export interface WorkflowStep {
  status_key: string;
  name: string;
  handler_type: WorkflowHandlerType;
  handler_id: string;
  instructions: string;
  next_status_key: string;
  back_status_key: string;
  confirm_before_advance: boolean;
  skippable: boolean;
  manual_gate: boolean;
  evidence_required: string[];
  evidence_format: string;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  description: string;
  project: string;
  project_id: string;
  version: string;
  source: WorkflowSource;
  editable: boolean;
  read_only_reason: string | null;
  steps: WorkflowStep[];
  yaml: string;
}

export interface WorkflowLoadEnvelope {
  available: true;
  repo: string;
  branch: string;
  revision: string;
  active_id: string;
  workflows: WorkflowDefinition[];
}

export interface WorkflowUnavailableEnvelope {
  available: false;
  code: string;
  message: string;
}

export type WorkflowEnvelope = WorkflowLoadEnvelope | WorkflowUnavailableEnvelope;

export interface WorkflowSaveResult {
  ok: boolean;
  stage?: "auth" | "validate" | "conflict" | "write" | "request";
  error?: string;
  errors?: WorkflowIssue[];
  workflow?: WorkflowDefinition;
  revision?: string;
}

export interface WorkflowIssue {
  status_key: string;
  field: string;
  message: string;
}

export interface WorkflowValidation {
  ok: boolean;
  errors: WorkflowIssue[];
}

export interface WorkflowDiffItem {
  status_key: string;
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface WorkflowGateCondition {
  id: string;
  label: string;
  detail: string;
}

export interface WorkflowKpis {
  stations: number;
  gates: number;
  autoHandoff: number;
  manualHandoff: number;
  referenceOk: boolean;
  referenceChecked: number;
  referenceIssues: number;
}

export const WORKFLOW_HANDLER_LABEL: Record<WorkflowHandlerType, string> = {
  none: "无负责人",
  agent: "Agent",
  member: "成员",
  squad: "小队",
};

export const WORKFLOW_FIELD_LABEL: Record<string, string> = {
  name: "工位名称",
  handler_type: "负责人类型",
  handler_id: "负责人 ID",
  instructions: "工位指令",
  next_status_key: "通过状态",
  back_status_key: "退回状态",
  confirm_before_advance: "完成后等待确认",
  skippable: "可跳过",
  manual_gate: "人工门禁",
  evidence_required: "必需证据",
  evidence_format: "证据格式",
};

const HANDLER_TYPES: readonly WorkflowHandlerType[] = ["agent", "member", "squad", "none"];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const asHandlerType = (value: unknown): WorkflowHandlerType =>
  HANDLER_TYPES.includes(value as WorkflowHandlerType) ? (value as WorkflowHandlerType) : "none";

function parseStep(raw: unknown): WorkflowStep {
  const record = isRecord(raw) ? raw : {};
  return {
    status_key: asString(record.status_key),
    name: asString(record.name),
    handler_type: asHandlerType(record.handler_type),
    handler_id: asString(record.handler_id),
    instructions: asString(record.instructions),
    next_status_key: asString(record.next_status_key),
    back_status_key: asString(record.back_status_key),
    confirm_before_advance: record.confirm_before_advance === true,
    skippable: record.skippable === true,
    manual_gate: record.manual_gate === true,
    evidence_required: asStringArray(record.evidence_required),
    evidence_format: asString(record.evidence_format),
  };
}

function parseWorkflow(raw: unknown): WorkflowDefinition {
  const record = isRecord(raw) ? raw : {};
  const source = asString(record.source, "state_branch");
  return {
    id: asString(record.id),
    name: asString(record.name),
    description: asString(record.description),
    project: asString(record.project),
    project_id: asString(record.project_id),
    version: asString(record.version, "声明式 v1"),
    source:
      source === "workflow_api" || source === "demo" ? source : "state_branch",
    editable: record.editable === true,
    read_only_reason:
      typeof record.read_only_reason === "string" && record.read_only_reason
        ? record.read_only_reason
        : null,
    steps: Array.isArray(record.steps) ? record.steps.map(parseStep) : [],
    yaml: asString(record.yaml),
  };
}

export function parseWorkflowEnvelope(raw: unknown): WorkflowEnvelope | null {
  if (!isRecord(raw)) return null;
  if (raw.available === false) {
    return {
      available: false,
      code: asString(raw.code, "unavailable"),
      message: asString(raw.message, "工作流定义暂不可用"),
    };
  }
  if (raw.available !== true) return null;
  const workflows = Array.isArray(raw.workflows) ? raw.workflows.map(parseWorkflow) : [];
  if (workflows.length === 0) {
    return {
      available: false,
      code: asString(raw.code, "workflow_missing"),
      message: asString(raw.message, "没有可展示的工作流定义"),
    };
  }
  const activeId = asString(raw.active_id) || workflows[0]!.id;
  return {
    available: true,
    repo: asString(raw.repo),
    branch: asString(raw.branch, "pipeline/state"),
    revision: asString(raw.revision),
    active_id: workflows.some((workflow) => workflow.id === activeId) ? activeId : workflows[0]!.id,
    workflows,
  };
}

/** Gate conditions shown in the inspector, derived from the station evidence. */
export function gateConditionsForStep(step: WorkflowStep): WorkflowGateCondition[] {
  if (step.handler_type === "none" && step.evidence_required.length === 0) return [];
  const conditions: WorkflowGateCondition[] = [
    { id: "schema", label: "Schema 校验", detail: "证据 JSON 匹配 schema v1" },
    {
      id: "evidence_chain",
      label: "证据哈希链",
      detail: "prev_hash + sha256(canonical JSON) 连续",
    },
    {
      id: "required_evidence",
      label: "必需证据齐全",
      detail: step.evidence_required.length > 0 ? step.evidence_required.join(" + ") : "未声明必需证据",
    },
  ];
  if (step.evidence_required.includes("review")) {
    conditions.push({
      id: "independent_review",
      label: "独立评审",
      detail: "reviewer != author 且 verdict = approve",
    });
  }
  if (step.evidence_required.includes("implementation")) {
    conditions.push({
      id: "commands",
      label: "自测命令可复核",
      detail: "exit_code 全为 0 且 stdout_hash 匹配",
    });
    conditions.push({
      id: "changed_files",
      label: "变更文件在白名单内",
      detail: "changed_files 匹配 path_allowlist",
    });
  }
  if (step.handler_type !== "none") {
    conditions.push({ id: "ci", label: "CI 结论为绿", detail: "读取 PR / 分支的检查结论" });
  }
  return conditions;
}

export function validateWorkflowSteps(steps: readonly WorkflowStep[]): WorkflowValidation {
  const errors: WorkflowIssue[] = [];
  if (steps.length === 0) {
    errors.push({ status_key: "", field: "steps", message: "工作流至少需要一个工位" });
    return { ok: false, errors };
  }
  const keys = new Set<string>();
  for (const step of steps) {
    if (!step.status_key.trim()) {
      errors.push({ status_key: step.status_key, field: "status_key", message: "状态 key 不能为空" });
    } else if (keys.has(step.status_key)) {
      errors.push({
        status_key: step.status_key,
        field: "status_key",
        message: `状态 key ${step.status_key} 重复`,
      });
    } else {
      keys.add(step.status_key);
    }
    if (!step.name.trim()) {
      errors.push({ status_key: step.status_key, field: "name", message: "工位名称不能为空" });
    }
    if (!HANDLER_TYPES.includes(step.handler_type)) {
      errors.push({
        status_key: step.status_key,
        field: "handler_type",
        message: "负责人类型必须是 none / agent / member / squad",
      });
    }
    if (step.handler_type !== "none") {
      if (!step.handler_id.trim()) {
        errors.push({
          status_key: step.status_key,
          field: "handler_id",
          message: `${WORKFLOW_HANDLER_LABEL[step.handler_type]}负责人必须填写 ID`,
        });
      } else if (!UUID_PATTERN.test(step.handler_id.trim())) {
        errors.push({
          status_key: step.status_key,
          field: "handler_id",
          message: "负责人 ID 必须是有效的 UUID",
        });
      }
    }
  }
  for (const step of steps) {
    if (step.next_status_key && !keys.has(step.next_status_key)) {
      errors.push({
        status_key: step.status_key,
        field: "next_status_key",
        message: `通过状态引用了不存在的状态 key：${step.next_status_key}`,
      });
    }
    if (step.back_status_key && !keys.has(step.back_status_key)) {
      errors.push({
        status_key: step.status_key,
        field: "back_status_key",
        message: `退回状态引用了不存在的状态 key：${step.back_status_key}`,
      });
    }
    if (step.next_status_key === step.status_key && step.next_status_key) {
      errors.push({
        status_key: step.status_key,
        field: "next_status_key",
        message: "通过状态不能指向自身",
      });
    }
    if (step.back_status_key === step.status_key && step.back_status_key) {
      errors.push({
        status_key: step.status_key,
        field: "back_status_key",
        message: "退回状态不能指向自身",
      });
    }
  }
  return { ok: errors.length === 0, errors };
}

export function deriveWorkflowKpis(steps: readonly WorkflowStep[]): WorkflowKpis {
  const validation = validateWorkflowSteps(steps);
  let gates = 0;
  let autoHandoff = 0;
  let manualHandoff = 0;
  let refs = 0;
  for (const step of steps) {
    if (gateConditionsForStep(step).length > 0) gates += 1;
    if (step.handler_type === "agent" || step.handler_type === "squad") autoHandoff += 1;
    if (step.handler_type === "member") manualHandoff += 1;
    if (step.next_status_key) refs += 1;
    if (step.back_status_key) refs += 1;
  }
  return {
    stations: steps.length,
    gates,
    autoHandoff,
    manualHandoff,
    referenceOk: validation.ok,
    referenceChecked: steps.length + refs,
    referenceIssues: validation.errors.length,
  };
}

function displayValue(field: string, step: WorkflowStep): string {
  if (field === "evidence_required") return step.evidence_required.join(", ") || "—";
  if (field === "confirm_before_advance") return step.confirm_before_advance ? "是" : "否";
  if (field === "skippable") return step.skippable ? "是" : "否";
  if (field === "manual_gate") return step.manual_gate ? "是" : "否";
  const raw = step[field as keyof WorkflowStep];
  if (Array.isArray(raw)) return raw.join(", ") || "—";
  if (typeof raw === "boolean") return raw ? "是" : "否";
  return String(raw ?? "") || "—";
}

const DIFF_FIELDS: readonly string[] = [
  "name",
  "handler_type",
  "handler_id",
  "instructions",
  "next_status_key",
  "back_status_key",
  "confirm_before_advance",
  "skippable",
  "manual_gate",
  "evidence_required",
  "evidence_format",
];

/** Field-level diff between saved steps and the draft, used by the confirm dialog. */
export function diffWorkflowSteps(
  base: readonly WorkflowStep[],
  draft: readonly WorkflowStep[],
): WorkflowDiffItem[] {
  const baseByKey = new Map(base.map((step) => [step.status_key, step]));
  const draftByKey = new Map(draft.map((step) => [step.status_key, step]));
  const items: WorkflowDiffItem[] = [];
  for (const step of draft) {
    const before = baseByKey.get(step.status_key);
    if (!before) {
      items.push({
        status_key: step.status_key,
        field: "status_key",
        label: "新增工位",
        before: "—",
        after: step.name || step.status_key,
      });
      continue;
    }
    for (const field of DIFF_FIELDS) {
      const beforeValue = displayValue(field, before);
      const afterValue = displayValue(field, step);
      if (beforeValue !== afterValue) {
        items.push({
          status_key: step.status_key,
          field,
          label: WORKFLOW_FIELD_LABEL[field] ?? field,
          before: beforeValue,
          after: afterValue,
        });
      }
    }
  }
  for (const step of base) {
    if (!draftByKey.has(step.status_key)) {
      items.push({
        status_key: step.status_key,
        field: "status_key",
        label: "删除工位",
        before: step.name || step.status_key,
        after: "—",
      });
    }
  }
  return items;
}

const PLAIN_SCALAR = /^[^\s:#[\]{},&*!|>'"%@`]+$/u;
const RESERVED_SCALARS = new Set(["true", "false", "null", "~", "yes", "no", "on", "off"]);

function yamlScalar(value: string | number | boolean): string {
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (
    value &&
    PLAIN_SCALAR.test(value) &&
    !value.startsWith("-") &&
    !value.endsWith(":") &&
    !RESERVED_SCALARS.has(value.toLowerCase()) &&
    Number.isNaN(Number(value))
  ) {
    return value;
  }
  return JSON.stringify(value);
}

/** Declarative `pipeline/workflow.yaml` preview derived from the draft steps. */
export function renderWorkflowYaml(workflow: WorkflowDefinition, steps: readonly WorkflowStep[]): string {
  const lines: string[] = ["# pipeline/workflow.yaml（步骤映射预览）", "workflow:"];
  if (workflow.id) lines.push(`  id: ${yamlScalar(workflow.id)}`);
  lines.push(`  name: ${yamlScalar(workflow.name)}`);
  if (workflow.project_id) lines.push(`  project_id: ${yamlScalar(workflow.project_id)}`);
  if (workflow.project) lines.push(`  project_name: ${yamlScalar(workflow.project)}`);
  lines.push("statuses:");
  for (const step of steps) {
    lines.push(`  ${yamlScalar(step.status_key)}:`);
    lines.push(`    station: ${yamlScalar(step.name)}`);
    lines.push(`    handler_type: ${yamlScalar(step.handler_type)}`);
    if (step.handler_id) lines.push(`    handler_id: ${yamlScalar(step.handler_id)}`);
    if (step.instructions) lines.push(`    instructions: ${yamlScalar(step.instructions)}`);
    if (step.next_status_key) lines.push(`    next_status_key: ${yamlScalar(step.next_status_key)}`);
    if (step.back_status_key) lines.push(`    back_status_key: ${yamlScalar(step.back_status_key)}`);
    lines.push(`    confirm_before_advance: ${step.confirm_before_advance ? "true" : "false"}`);
    lines.push(`    skippable: ${step.skippable ? "true" : "false"}`);
    lines.push(`    manual_gate: ${step.manual_gate ? "true" : "false"}`);
    if (step.evidence_required.length === 0) {
      lines.push("    evidence_required: []");
    } else {
      lines.push("    evidence_required:");
      for (const item of step.evidence_required) {
        lines.push(`      - ${yamlScalar(item)}`);
      }
    }
    if (step.evidence_format) lines.push(`    evidence_format: ${yamlScalar(step.evidence_format)}`);
  }
  return `${lines.join("\n")}\n`;
}

export function changedStepKeys(
  base: readonly WorkflowStep[],
  draft: readonly WorkflowStep[],
): Set<string> {
  return new Set(diffWorkflowSteps(base, draft).map((item) => item.status_key));
}

/** Parses a `pipeline/workflow.yaml` mapping (already decoded to JSON) into a definition. */
export function parseWorkflowMappingToDefinition(
  mapping: Record<string, unknown>,
): WorkflowDefinition | null {
  const statuses = mapping.statuses;
  if (!isRecord(statuses)) return null;
  const meta = isRecord(mapping.workflow) ? mapping.workflow : {};
  const steps: WorkflowStep[] = [];
  for (const [statusKey, rawStep] of Object.entries(statuses)) {
    const record = isRecord(rawStep) ? rawStep : {};
    steps.push(
      parseStep({
        status_key: statusKey,
        name: asString(record.station, statusKey),
        handler_type: record.handler_type,
        handler_id: record.handler_id,
        instructions: record.instructions,
        next_status_key: record.next_status_key,
        back_status_key: record.back_status_key,
        confirm_before_advance: record.confirm_before_advance,
        skippable: record.skippable,
        manual_gate: record.manual_gate,
        evidence_required: record.evidence_required,
        evidence_format: record.evidence_format,
      }),
    );
  }
  const definition: WorkflowDefinition = {
    id: asString(meta.id) || "state-workflow",
    name: asString(meta.name) || "流水线工作流",
    description: asString(meta.description),
    project: asString(meta.project_name) || asString(meta.project_id),
    project_id: asString(meta.project_id),
    version: "声明式 v1",
    source: "state_branch",
    editable: false,
    read_only_reason: null,
    steps,
    yaml: "",
  };
  return { ...definition, yaml: renderWorkflowYaml(definition, steps) };
}

/** Applies edited steps onto a parsed workflow mapping, preserving unrelated keys. */
export function applyWorkflowStepsToMapping(
  current: Record<string, unknown>,
  steps: readonly WorkflowStep[],
): Record<string, unknown> {
  const statuses: Record<string, unknown> = {};
  for (const step of steps) {
    const entry: Record<string, unknown> = {
      station: step.name,
      handler_type: step.handler_type,
    };
    if (step.handler_id) entry.handler_id = step.handler_id;
    if (step.instructions) entry.instructions = step.instructions;
    if (step.next_status_key) entry.next_status_key = step.next_status_key;
    if (step.back_status_key) entry.back_status_key = step.back_status_key;
    entry.confirm_before_advance = step.confirm_before_advance;
    entry.skippable = step.skippable;
    entry.manual_gate = step.manual_gate;
    entry.evidence_required = [...step.evidence_required];
    entry.evidence_format = step.evidence_format;
    statuses[step.status_key] = entry;
  }
  return { ...current, statuses };
}

/** Defensive parser for step arrays posted by the editor. */
export function parseWorkflowSteps(raw: unknown): WorkflowStep[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(parseStep);
}

export function emptyWorkflowStep(): WorkflowStep {
  return {
    status_key: "",
    name: "",
    handler_type: "none",
    handler_id: "",
    instructions: "",
    next_status_key: "",
    back_status_key: "",
    confirm_before_advance: false,
    skippable: false,
    manual_gate: false,
    evidence_required: [],
    evidence_format: "",
  };
}
