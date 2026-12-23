/**
 * Settings page model (Stage 3): pure helpers around the control loop's
 * `.pipeline/config.yaml` schema. The canonical validation still runs on the
 * server with `pipelineConfigSchema`; these helpers shape the editable form,
 * reject illegal values early, and compute the confirm diff.
 */

export type MergeStrategy = "squash" | "merge" | "rebase";
export type RequiredEvidenceType = "implementation" | "review";

export interface PipelineGateRules {
  schema: boolean;
  evidence_chain: boolean;
  required_evidence: boolean;
  independent_review: boolean;
  commands: boolean;
  ci: boolean;
  changed_files: boolean;
}

export interface PipelineSettingsConfig {
  project: string;
  workflow: string;
  root_issue?: string;
  run_id?: string;
  max_parallel: number;
  max_retries: number;
  merge_strategy: MergeStrategy;
  escalation_exit_code: number;
  evidence_schema_dir: string;
  state_branch: string;
  state_file: string;
  workflow_file: string;
  evidence_dir: string;
  multica_bin?: string;
  workspace_id?: string;
  agents: Record<string, string>;
  gate: {
    rules: PipelineGateRules;
    path_allowlist: string[];
    required_evidence: RequiredEvidenceType[];
    require_ci_green: boolean;
  };
}

export interface SettingsForm {
  project: string;
  workflow: string;
  merge_strategy: string;
  require_ci_green: boolean;
  state_branch: string;
  max_parallel: string;
  max_retries: string;
  escalation_exit_code: string;
  evidence_schema_dir: string;
  path_allowlist: string;
  required_evidence: RequiredEvidenceType[];
  rules: PipelineGateRules;
}

export interface SettingsIssue {
  field: keyof SettingsForm | "locked";
  message: string;
}

export interface SettingsBuildResult {
  ok: boolean;
  errors: SettingsIssue[];
  config: PipelineSettingsConfig;
}

export interface SettingsDiffItem {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface SettingsEnvelopeAvailable {
  available: true;
  repo: string;
  path: string;
  exists: boolean;
  config: PipelineSettingsConfig;
  yaml: string;
  editable: boolean;
  read_only_reason: string | null;
  saved_at: string | null;
}

export interface SettingsEnvelopeUnavailable {
  available: false;
  code: string;
  message: string;
}

export type SettingsEnvelope = SettingsEnvelopeAvailable | SettingsEnvelopeUnavailable;

export interface SettingsSaveResult {
  ok: boolean;
  stage?: "auth" | "validate" | "permission" | "write" | "request";
  error?: string;
  errors?: string[];
  config?: PipelineSettingsConfig;
  yaml?: string;
  saved_at?: string | null;
}

export const DEFAULT_SETTINGS_CONFIG: PipelineSettingsConfig = {
  project: "",
  workflow: "",
  max_parallel: 1,
  max_retries: 2,
  merge_strategy: "squash",
  escalation_exit_code: 20,
  evidence_schema_dir: "packages/custom-omac/server/pipeline/fixtures",
  state_branch: "pipeline/state",
  state_file: "pipeline/state.json",
  workflow_file: "pipeline/workflow.yaml",
  evidence_dir: "evidence",
  agents: {},
  gate: {
    rules: {
      schema: true,
      evidence_chain: true,
      required_evidence: true,
      independent_review: true,
      commands: true,
      ci: true,
      changed_files: true,
    },
    path_allowlist: ["packages/**", "docs/**", "scripts/**"],
    required_evidence: ["implementation", "review"],
    require_ci_green: true,
  },
};

export const MERGE_STRATEGY_OPTIONS: Array<{ value: MergeStrategy; label: string; hint: string }> = [
  { value: "squash", label: "squash", hint: "默认，合并为单个提交" },
  { value: "merge", label: "merge", hint: "保留分支提交历史" },
  { value: "rebase", label: "rebase", hint: "线性历史（等价 ff-only 线性合并）" },
];

export const LOCKED_RULES: Array<{ key: keyof PipelineGateRules; label: string; hint: string }> = [
  { key: "independent_review", label: "强制独立评审", hint: "reviewer 必须不同于 author，锁定不可关闭" },
  { key: "evidence_chain", label: "证据只追加不可改写", hint: "哈希链 prev_hash 连续校验，锁定不可关闭" },
];

export const TOGGLE_RULES: Array<{ key: keyof PipelineGateRules; label: string; hint: string }> = [
  { key: "schema", label: "Schema 校验", hint: "证据 JSON 匹配 JSON Schema" },
  { key: "required_evidence", label: "必需证据齐全", hint: "implementation / review 等必需证据" },
  { key: "commands", label: "命令日志哈希", hint: "自测命令 exit_code 与 stdout_hash 可复核" },
  { key: "ci", label: "CI 结论", hint: "读取 PR / 分支检查结论" },
  { key: "changed_files", label: "路径白名单", hint: "changed_files 落在 path_allowlist 内" },
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

const asBool = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

const asInt = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isInteger(value) ? value : fallback;

const asEvidenceList = (value: unknown): RequiredEvidenceType[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is RequiredEvidenceType => item === "implementation" || item === "review",
      )
    : [];

function parseRules(raw: unknown): PipelineGateRules {
  const record = isRecord(raw) ? raw : {};
  const fallback = DEFAULT_SETTINGS_CONFIG.gate.rules;
  return {
    schema: asBool(record.schema, fallback.schema),
    evidence_chain: asBool(record.evidence_chain, fallback.evidence_chain),
    required_evidence: asBool(record.required_evidence, fallback.required_evidence),
    independent_review: asBool(record.independent_review, fallback.independent_review),
    commands: asBool(record.commands, fallback.commands),
    ci: asBool(record.ci, fallback.ci),
    changed_files: asBool(record.changed_files, fallback.changed_files),
  };
}

export function coerceSettingsConfig(raw: unknown): PipelineSettingsConfig {
  const record = isRecord(raw) ? raw : {};
  const gate = isRecord(record.gate) ? record.gate : {};
  const fallback = DEFAULT_SETTINGS_CONFIG;
  const merge = asString(record.merge_strategy, "squash");
  const agents: Record<string, string> = {};
  if (isRecord(record.agents)) {
    for (const [key, value] of Object.entries(record.agents)) {
      if (typeof value === "string") agents[key] = value;
    }
  }
  return {
    project: asString(record.project),
    workflow: asString(record.workflow),
    ...(typeof record.root_issue === "string" && record.root_issue
      ? { root_issue: record.root_issue }
      : {}),
    ...(typeof record.run_id === "string" && record.run_id ? { run_id: record.run_id } : {}),
    max_parallel: asInt(record.max_parallel, fallback.max_parallel),
    max_retries: asInt(record.max_retries, fallback.max_retries),
    merge_strategy: merge === "merge" || merge === "rebase" ? merge : "squash",
    escalation_exit_code: asInt(record.escalation_exit_code, fallback.escalation_exit_code),
    evidence_schema_dir: asString(record.evidence_schema_dir, fallback.evidence_schema_dir),
    state_branch: asString(record.state_branch, fallback.state_branch),
    state_file: asString(record.state_file, fallback.state_file),
    workflow_file: asString(record.workflow_file, fallback.workflow_file),
    evidence_dir: asString(record.evidence_dir, fallback.evidence_dir),
    ...(typeof record.multica_bin === "string" && record.multica_bin
      ? { multica_bin: record.multica_bin }
      : {}),
    ...(typeof record.workspace_id === "string" && record.workspace_id
      ? { workspace_id: record.workspace_id }
      : {}),
    agents,
    gate: {
      rules: parseRules(gate.rules),
      path_allowlist: Array.isArray(gate.path_allowlist)
        ? gate.path_allowlist.filter(
            (item): item is string => typeof item === "string" && item.trim().length > 0,
          )
        : [...fallback.gate.path_allowlist],
      required_evidence: Array.isArray(gate.required_evidence)
        ? asEvidenceList(gate.required_evidence)
        : [...fallback.gate.required_evidence],
      require_ci_green: asBool(gate.require_ci_green, fallback.gate.require_ci_green),
    },
  };
}

export function parseSettingsEnvelope(raw: unknown): SettingsEnvelope | null {
  if (!isRecord(raw)) return null;
  if (raw.available === false) {
    return {
      available: false,
      code: asString(raw.code, "unavailable"),
      message: asString(raw.message, "流水线设置暂不可用"),
    };
  }
  if (raw.available !== true) return null;
  return {
    available: true,
    repo: asString(raw.repo),
    path: asString(raw.path, ".pipeline/config.yaml"),
    exists: raw.exists === true,
    config: coerceSettingsConfig(raw.config),
    yaml: asString(raw.yaml),
    editable: raw.editable === true,
    read_only_reason:
      typeof raw.read_only_reason === "string" && raw.read_only_reason
        ? raw.read_only_reason
        : null,
    saved_at: typeof raw.saved_at === "string" ? raw.saved_at : null,
  };
}

export function formFromConfig(config: PipelineSettingsConfig): SettingsForm {
  return {
    project: config.project,
    workflow: config.workflow,
    merge_strategy: config.merge_strategy,
    require_ci_green: config.gate.require_ci_green,
    state_branch: config.state_branch,
    max_parallel: String(config.max_parallel),
    max_retries: String(config.max_retries),
    escalation_exit_code: String(config.escalation_exit_code),
    evidence_schema_dir: config.evidence_schema_dir,
    path_allowlist: config.gate.path_allowlist.join("\n"),
    required_evidence: [...config.gate.required_evidence],
    rules: { ...config.gate.rules },
  };
}

function parseIntField(
  raw: string,
  field: string,
  min: number,
  max: number,
  errors: SettingsIssue[],
): number {
  const trimmed = raw.trim();
  const value = Number(trimmed);
  if (!trimmed || !Number.isInteger(value)) {
    errors.push({ field: field as keyof SettingsForm, message: `${field} 必须是整数` });
    return min;
  }
  if (value < min || value > max) {
    errors.push({
      field: field as keyof SettingsForm,
      message: `${field} 必须在 ${min}–${max} 之间`,
    });
    return value;
  }
  return value;
}

export function buildConfigFromForm(
  base: PipelineSettingsConfig,
  form: SettingsForm,
): SettingsBuildResult {
  const errors: SettingsIssue[] = [];
  const maxParallel = parseIntField(form.max_parallel, "max_parallel", 1, 64, errors);
  const maxRetries = parseIntField(form.max_retries, "max_retries", 0, 20, errors);
  const exitCode = parseIntField(form.escalation_exit_code, "escalation_exit_code", 1, 125, errors);
  if (form.merge_strategy !== "squash" && form.merge_strategy !== "merge" && form.merge_strategy !== "rebase") {
    errors.push({ field: "merge_strategy", message: "合并策略必须是 squash / merge / rebase" });
  }
  const requiredStrings: Array<[keyof SettingsForm, string]> = [
    ["state_branch", "状态分支不能为空"],
    ["evidence_schema_dir", "证据 Schema 目录不能为空"],
  ];
  for (const [field, message] of requiredStrings) {
    if (!String(form[field] ?? "").trim()) errors.push({ field, message });
  }
  if (form.rules.independent_review !== true) {
    errors.push({ field: "locked", message: "强制独立评审为锁定项，不可关闭" });
  }
  if (form.rules.evidence_chain !== true) {
    errors.push({ field: "locked", message: "证据只追加不可改写为锁定项，不可关闭" });
  }
  const allowlist = form.path_allowlist
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
  const requiredEvidence = Array.from(new Set(form.required_evidence)).filter(
    (item): item is RequiredEvidenceType => item === "implementation" || item === "review",
  );
  const config: PipelineSettingsConfig = {
    ...base,
    project: form.project.trim(),
    workflow: form.workflow.trim(),
    max_parallel: maxParallel,
    max_retries: maxRetries,
    merge_strategy: form.merge_strategy as MergeStrategy,
    escalation_exit_code: exitCode,
    evidence_schema_dir: form.evidence_schema_dir.trim(),
    state_branch: form.state_branch.trim(),
    agents: { ...base.agents },
    gate: {
      rules: {
        ...form.rules,
        independent_review: true,
        evidence_chain: true,
      },
      path_allowlist: allowlist,
      required_evidence: requiredEvidence,
      require_ci_green: form.require_ci_green,
    },
  };
  return { ok: errors.length === 0, errors, config };
}

function formatValue(value: unknown): string {
  if (Array.isArray(value)) return value.length > 0 ? value.join(", ") : "（空）";
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  if (typeof value === "number") return String(value);
  return String(value ?? "") || "（空）";
}

export function configDiff(
  base: PipelineSettingsConfig,
  next: PipelineSettingsConfig,
): SettingsDiffItem[] {
  const items: SettingsDiffItem[] = [];
  const push = (field: string, label: string, before: unknown, after: unknown) => {
    const beforeText = formatValue(before);
    const afterText = formatValue(after);
    if (beforeText !== afterText) items.push({ field, label, before: beforeText, after: afterText });
  };
  push("project", "绑定项目", base.project, next.project);
  push("workflow", "工作流", base.workflow, next.workflow);
  push("merge_strategy", "合并策略", base.merge_strategy, next.merge_strategy);
  push(
    "gate.require_ci_green",
    "要求 CI 通过后才允许合并",
    base.gate.require_ci_green,
    next.gate.require_ci_green,
  );
  push("state_branch", "状态分支", base.state_branch, next.state_branch);
  push("max_parallel", "最大并行节点", base.max_parallel, next.max_parallel);
  push("max_retries", "最大尝试次数", base.max_retries, next.max_retries);
  push("escalation_exit_code", "升级退出码", base.escalation_exit_code, next.escalation_exit_code);
  push("gate.path_allowlist", "路径白名单", base.gate.path_allowlist, next.gate.path_allowlist);
  push(
    "gate.required_evidence",
    "必需证据",
    base.gate.required_evidence,
    next.gate.required_evidence,
  );
  push("evidence_schema_dir", "证据 Schema 目录", base.evidence_schema_dir, next.evidence_schema_dir);
  for (const key of Object.keys(base.gate.rules) as Array<keyof PipelineGateRules>) {
    push(`gate.rules.${key}`, `门禁校验项 · ${key}`, base.gate.rules[key], next.gate.rules[key]);
  }
  return items;
}

const PLAIN_SCALAR = /^[^\s:#[\]{},&*!|>'"%@`]+$/u;
const RESERVED_SCALARS = new Set(["true", "false", "null", "~", "yes", "no", "on", "off"]);

function yamlScalar(value: string | number | boolean | null): string {
  if (value === null) return "null";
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

function emitYaml(value: unknown, indent: number): string[] {
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${pad}[]`];
    return value.map((item) => `${pad}- ${yamlScalar(item as string | number | boolean | null)}`);
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (entries.length === 0) return [`${pad}{}`];
    const lines: string[] = [];
    for (const [key, item] of entries) {
      if (isRecord(item)) {
        lines.push(`${pad}${key}:`);
        lines.push(...emitYaml(item, indent + 2));
      } else if (Array.isArray(item)) {
        if (item.length === 0) lines.push(`${pad}${key}: []`);
        else {
          lines.push(`${pad}${key}:`);
          lines.push(...emitYaml(item, indent + 2));
        }
      } else {
        lines.push(
          `${pad}${key}: ${yamlScalar((item ?? null) as string | number | boolean | null)}`,
        );
      }
    }
    return lines;
  }
  return [`${pad}${yamlScalar(value as string | number | boolean | null)}`];
}

/** YAML preview for the settings page, matching the control loop's writer style. */
export function renderConfigYaml(config: PipelineSettingsConfig): string {
  const ordered: Record<string, unknown> = {
    project: config.project,
    workflow: config.workflow,
    ...(config.root_issue ? { root_issue: config.root_issue } : {}),
    ...(config.run_id ? { run_id: config.run_id } : {}),
    max_parallel: config.max_parallel,
    max_retries: config.max_retries,
    merge_strategy: config.merge_strategy,
    escalation_exit_code: config.escalation_exit_code,
    evidence_schema_dir: config.evidence_schema_dir,
    state_branch: config.state_branch,
    state_file: config.state_file,
    workflow_file: config.workflow_file,
    evidence_dir: config.evidence_dir,
    ...(config.multica_bin ? { multica_bin: config.multica_bin } : {}),
    ...(config.workspace_id ? { workspace_id: config.workspace_id } : {}),
    agents: config.agents,
    gate: {
      rules: config.gate.rules,
      path_allowlist: config.gate.path_allowlist,
      required_evidence: config.gate.required_evidence,
      require_ci_green: config.gate.require_ci_green,
    },
  };
  return `${emitYaml(ordered, 0).join("\n")}\n`;
}

export function formDiff(
  base: PipelineSettingsConfig,
  form: SettingsForm,
): SettingsDiffItem[] {
  const built = buildConfigFromForm(base, form);
  return configDiff(base, built.config);
}
