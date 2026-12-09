import { gateOf, gatesLocking, isStepUnlocked, stepOf } from "./config";
import {
  DISPATCH_LIMITS,
  HANDLER_KINDS,
  START_MODES,
  handlerKey,
  isHandlerRef,
  type DispatchCommand,
  type DispatchContext,
  type DispatchEffect,
  type DispatchError,
  type DispatchInstructions,
  type DispatchLedger,
  type DispatchLedgerEntry,
  type DispatchPlan,
  type DispatchRecord,
  type FlowConfig,
  type HandlerRef,
  type StartMode,
  type TargetDirectory,
} from "./contract";

/**
 * Dispatch planning: pure validation over a command and what the platform
 * holds. A plan says what the adapter should do; it does nothing itself. The
 * only state a plan touches is reserving the dispatch_key in the supplied
 * ledger, which is what makes a second click a duplicate instead of a second
 * sub-issue.
 */

const DISPATCH_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function blank(value: unknown): boolean {
  return typeof value !== "string" || value.trim() === "";
}

export interface FieldIssue {
  field: string;
  message: string;
}

/** Everything wrong with a command's shape, in field order; empty when it is well formed. */
export function validateDispatchCommand(command: DispatchCommand): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const add = (field: string, message: string) => issues.push({ field, message });
  if (!isRecord(command)) return [{ field: "command", message: "派发命令格式不正确" }];

  if (blank(command.parent_issue_id)) add("parent_issue_id", "缺少父任务");
  if (blank(command.source_step)) add("source_step", "缺少来源步骤");
  if (blank(command.title)) add("title", "缺少标题");
  else if (command.title.trim().length > DISPATCH_LIMITS.title) {
    add("title", `标题不能超过 ${DISPATCH_LIMITS.title} 个字符`);
  }

  const instructions: unknown = command.instructions;
  if (!isRecord(instructions)) add("instructions", "缺少任务说明");
  else {
    for (const section of ["inputs", "scope", "acceptance"] as const) {
      if (blank(instructions[section])) add(`instructions.${section}`, "任务说明不完整");
    }
  }

  const target: unknown = command.target;
  if (!isRecord(target)) add("target", "缺少派发目标");
  else {
    if (!HANDLER_KINDS.includes(target.kind as HandlerRef["kind"])) {
      add("target.kind", "未知的派发目标类型");
    }
    if (blank(target.id)) add("target.id", "派发目标 id 不能为空");
  }

  if (typeof command.stage !== "number" || !Number.isInteger(command.stage) || command.stage < 1) {
    add("stage", "Stage 必须是不小于 1 的整数");
  }
  if (!START_MODES.includes(command.start_mode as StartMode)) {
    add("start_mode", "启动方式只能是 now 或 backlog");
  }

  const outputs: unknown = command.expected_outputs;
  if (!Array.isArray(outputs) || outputs.length === 0) add("expected_outputs", "至少需要一项期望产出");
  else outputs.forEach((output, index) => {
    if (blank(output)) add(`expected_outputs[${index}]`, "期望产出不能为空白");
  });

  const key = command.dispatch_key;
  if (typeof key !== "string" || key.trim() === "") add("dispatch_key", "缺少 dispatch_key");
  else if (!DISPATCH_KEY_PATTERN.test(key) || key.length > DISPATCH_LIMITS.dispatchKey) {
    add("dispatch_key", "dispatch_key 只能包含字母、数字、. _ : -，且不超过 128 个字符");
  }

  return issues;
}

function normalize(command: DispatchCommand): DispatchCommand {
  const instructions: DispatchInstructions = {
    inputs: command.instructions.inputs.trim(),
    scope: command.instructions.scope.trim(),
    constraints: command.instructions.constraints.trim(),
    acceptance: command.instructions.acceptance.trim(),
  };
  return {
    ...command,
    parent_issue_id: command.parent_issue_id.trim(),
    source_step: command.source_step.trim(),
    title: command.title.trim(),
    instructions,
    target: { kind: command.target.kind, id: command.target.id.trim() },
    expected_outputs: command.expected_outputs.map((output) => output.trim()),
    dispatch_key: command.dispatch_key.trim(),
  };
}

function reject(
  code: DispatchError["code"],
  message: string,
  detail: Pick<DispatchError, "field" | "existing"> = {},
): DispatchPlan {
  return { ok: false, error: { code, message, ...detail } };
}

function targetProblem(
  target: HandlerRef,
  startMode: StartMode,
  directory: TargetDirectory,
): string | null {
  if (target.kind === "member") {
    return directory.members.some((member) => member.id === target.id)
      ? null
      : "目标成员不在当前工作区";
  }
  if (target.kind === "agent") {
    const agent = directory.agents.find((candidate) => candidate.id === target.id);
    if (!agent || agent.archived_at) return "目标智能体不存在或已归档";
    // An agent without a runtime can wait in the backlog, but cannot start now.
    if (startMode === "now" && agent.runtime_bound === false) return "目标智能体未绑定运行时，无法立即启动";
    return null;
  }
  const squad = directory.squads.find((candidate) => candidate.id === target.id);
  if (!squad || squad.archived_at) return "目标 Squad 不存在或已归档";
  const leader = directory.agents.find((agent) => agent.id === squad.leader_id);
  if (!leader || leader.archived_at) return "目标 Squad 的 Leader 不存在或已归档";
  return null;
}

function entryOf(command: DispatchCommand): DispatchLedgerEntry {
  return {
    dispatch_key: command.dispatch_key,
    parent_issue_id: command.parent_issue_id,
    source_step: command.source_step,
    target: command.target,
    stage: command.stage,
    start_mode: command.start_mode,
  };
}

/** What creating the sub-issue does, derived from the start mode and the target kind. */
export function dispatchEffect(command: DispatchCommand): DispatchEffect {
  const startsRun = command.start_mode === "now" && command.target.kind !== "member";
  return {
    issueStatus: command.start_mode === "now" ? "todo" : "backlog",
    assignee: command.target,
    startsRun,
    // A squad is addressed as a squad; only its leader runs.
    runner: startsRun ? (command.target.kind === "squad" ? "squad_leader" : "agent") : null,
  };
}

/**
 * Checks a command against the flow and the platform, and reserves its key
 * when everything holds. A rejected plan reserves nothing.
 */
export function planDispatch(command: DispatchCommand, context: DispatchContext): DispatchPlan {
  const issues = validateDispatchCommand(command);
  if (issues.length > 0) {
    return reject("invalid_command", issues[0]!.message, { field: issues[0]!.field });
  }
  const planned = normalize(command);
  const { config, directory, ledger } = context;

  const step = stepOf(config, planned.source_step);
  if (!step) return reject("unknown_step", `未知流程步骤：${planned.source_step}`);

  // A request raised for a step the root issue has already left is stale.
  if (context.currentStep !== planned.source_step) {
    return reject("stale_step", `需求项当前不在「${step.title}」步骤，已拒绝过期派发`);
  }
  if (!isStepUnlocked(config, step.id, context.approvedGates)) {
    const gates = gatesLocking(config, step.id).map((gate) => gateOf(config, gate.id)?.title ?? gate.id);
    return reject("gate_locked", `「${step.title}」尚未解锁，需先通过门禁：${gates.join("、")}`);
  }
  const problem = targetProblem(planned.target, planned.start_mode, directory);
  if (problem) return reject("invalid_target", problem);

  const existing = ledger.lookup(planned.parent_issue_id, planned.dispatch_key);
  if (existing) {
    // The same intent twice is a duplicate; an unclear first attempt must be
    // reconciled before anything is created again.
    return existing.status === "unknown"
      ? reject("outcome_unknown", "该派发上次的结果不明确，请先对账，不要重复创建", { existing })
      : reject("duplicate_dispatch_key", "该派发已提交，不要重复创建", { existing });
  }

  const record = ledger.reserve(entryOf(planned));
  return { ok: true, command: planned, effect: dispatchEffect(planned), record };
}

export function createDispatchLedger(records: readonly DispatchRecord[] = []): DispatchLedger {
  const byKey = new Map<string, DispatchRecord>();
  // A key is unique per parent issue, so the pair is the map key.
  const keyOf = (parentIssueId: string, dispatchKey: string) => JSON.stringify([parentIssueId, dispatchKey]);
  const store = (record: DispatchRecord) => {
    const next: DispatchRecord = {
      dispatch_key: record.dispatch_key,
      parent_issue_id: record.parent_issue_id,
      child_issue_id: record.child_issue_id ?? null,
      source_step: record.source_step,
      target: { kind: record.target.kind, id: record.target.id },
      stage: record.stage,
      start_mode: record.start_mode,
      status: record.status,
    };
    byKey.set(keyOf(next.parent_issue_id, next.dispatch_key), next);
    return next;
  };
  for (const record of records) store(record);

  return {
    lookup: (parentIssueId, dispatchKey) => byKey.get(keyOf(parentIssueId, dispatchKey)),
    reserve: (entry) => {
      if (byKey.has(keyOf(entry.parent_issue_id, entry.dispatch_key))) {
        throw new Error(`dispatch_key 已被占用：${entry.dispatch_key}`);
      }
      return store({ ...entry, child_issue_id: null, status: "accepted" });
    },
    settle: (parentIssueId, dispatchKey, status, childIssueId) => {
      const current = byKey.get(keyOf(parentIssueId, dispatchKey));
      if (!current) throw new Error(`未登记的 dispatch_key：${dispatchKey}`);
      return store({ ...current, status, child_issue_id: childIssueId ?? current.child_issue_id });
    },
    list: (parentIssueId) => [...byKey.values()].filter((record) => record.parent_issue_id === parentIssueId),
  };
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/**
 * The dispatch_key of one intent. The same step, target and purpose always
 * give the same key, so a double click sends the same key twice and the
 * second one is refused as a duplicate. A new round of work needs a new
 * purpose.
 */
export function dispatchKey(parts: {
  sourceStep: string;
  target: HandlerRef;
  purpose: string;
}): string {
  const base = `${parts.sourceStep}.${parts.target.kind}-${parts.target.id}`;
  const purpose = slug(parts.purpose);
  return purpose ? `${base}.${purpose}` : base;
}

/**
 * The command that hands a step to its configured handler when the root
 * issue enters the step, or null when the step has no handler. Building it
 * dispatches nothing; only `DispatchAdapter.dispatch` does.
 */
export function stepEntryCommand(
  config: FlowConfig,
  stepId: string,
  input: { parentIssueId: string; instructions: DispatchInstructions },
): DispatchCommand | null {
  const step = stepOf(config, stepId);
  const handler = step?.handler;
  if (!step || !handler) return null;
  return {
    parent_issue_id: input.parentIssueId,
    source_step: step.id,
    title: step.title,
    instructions: input.instructions,
    target: handler,
    stage: 1,
    start_mode: "now",
    expected_outputs: [...step.expectedOutputs],
    dispatch_key: dispatchKey({ sourceStep: step.id, target: handler, purpose: "enter" }),
  };
}

// ---------------------------------------------------------------------------
// Persisted association

const RECORD_MARKER = /<!--\s*collab:dispatch\s+([^>]*?)\s*-->/g;
const ATTRIBUTE = /([a-z]+)=([^\s]+)/g;

/**
 * The marker that saves a dispatch record. Put it in the child issue's
 * description so the sub-issue and its parent + dispatch_key association are
 * created in one write; `child` is present once the child id is known.
 */
export function recordMarker(record: DispatchRecord): string {
  const attributes = [
    `key=${record.dispatch_key}`,
    `parent=${record.parent_issue_id}`,
    `step=${record.source_step}`,
    `target=${handlerKey(record.target)}`,
    `mode=${record.start_mode}`,
    `stage=${record.stage}`,
  ];
  if (record.child_issue_id) attributes.push(`child=${record.child_issue_id}`);
  return `<!-- collab:dispatch ${attributes.join(" ")} -->`;
}

function parseMarker(attributes: string): DispatchRecord | null {
  const values: Record<string, string> = {};
  for (const match of attributes.matchAll(ATTRIBUTE)) values[match[1]!] = match[2]!;

  const [kind, id] = (values.target ?? "").split(/:(.+)/);
  const target = { kind, id };
  const stage = Number(values.stage);
  if (
    !values.key ||
    !values.parent ||
    !values.step ||
    !isHandlerRef(target) ||
    !START_MODES.includes(values.mode as StartMode) ||
    !Number.isInteger(stage) ||
    stage < 1
  ) {
    return null;
  }
  return {
    dispatch_key: values.key,
    parent_issue_id: values.parent,
    child_issue_id: values.child ?? null,
    source_step: values.step,
    target,
    stage,
    start_mode: values.mode as StartMode,
    status: values.child ? "created" : "accepted",
  };
}

/**
 * Reads every dispatch record from texts (issue descriptions, comments).
 * A malformed marker is skipped rather than guessed at.
 */
export function parseDispatchRecords(texts: readonly string[]): DispatchRecord[] {
  const records: DispatchRecord[] = [];
  for (const text of texts) {
    for (const match of text.matchAll(RECORD_MARKER)) {
      const record = parseMarker(match[1] ?? "");
      if (record) records.push(record);
    }
  }
  return records;
}

function block(title: string, body: string): string {
  const lines = body.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  return [`## ${title}`, "", ...lines.map((line) => `- ${line}`), ""].join("\n");
}

/** The child issue's description: the association marker, then the task. */
export function dispatchIssueDescription(command: DispatchCommand): string {
  const { instructions } = command;
  return [
    recordMarker({ ...entryOf(command), child_issue_id: null, status: "accepted" }),
    "## 输入",
    "",
    instructions.inputs,
    "",
    "## 范围",
    "",
    instructions.scope,
    "",
    "## 约束",
    "",
    instructions.constraints || "（无）",
    "",
    block("验收标准", instructions.acceptance),
    block("期望产出", command.expected_outputs.join("\n")),
  ].join("\n");
}
