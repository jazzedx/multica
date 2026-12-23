import {
  HANDLER_KINDS,
  SQUAD_ROLES,
  isHandlerRef,
  type FlowChainItem,
  type FlowConfig,
  type FlowStep,
  type GateRule,
  type HandlerRef,
} from "./contract";

/**
 * Flow configuration: pure reads and edits over `FlowConfig`. An edit returns
 * a new configuration and touches nothing else — no ledger, no adapter, no
 * platform call. A handler change applies to the next dispatch only; records
 * of work already dispatched keep the target they were created with.
 */

export interface ConfigIssue {
  path: string;
  message: string;
}

export function stepsInOrder(config: FlowConfig): FlowStep[] {
  return [...config.steps].sort((a, b) => a.order - b.order);
}

export function stepOf(config: FlowConfig, stepId: string): FlowStep | undefined {
  return config.steps.find((step) => step.id === stepId);
}

export function gateOf(config: FlowConfig, gateId: string): GateRule | undefined {
  return config.gates.find((gate) => gate.id === gateId);
}

/** The gates a step must wait for before anything may be dispatched into it. */
export function gatesLocking(config: FlowConfig, stepId: string): GateRule[] {
  return config.gates.filter((gate) => gate.unlocks.includes(stepId));
}

export function isStepUnlocked(
  config: FlowConfig,
  stepId: string,
  approvedGates: readonly string[],
): boolean {
  return gatesLocking(config, stepId).every((gate) => approvedGates.includes(gate.id));
}

/** The numbered main chain: each step followed by the gate that sits after it. */
export function flowChain(config: FlowConfig): FlowChainItem[] {
  const chain: FlowChainItem[] = [];
  const push = (kind: FlowChainItem["kind"], id: string, title: string) =>
    chain.push({ index: chain.length + 1, kind, id, title });
  for (const step of stepsInOrder(config)) {
    push("step", step.id, step.title);
    const gate = config.gates.find((candidate) => candidate.afterStep === step.id);
    if (gate) push("gate", gate.id, gate.title);
  }
  return chain;
}

function patchStep(config: FlowConfig, stepId: string, patch: Partial<FlowStep>): FlowConfig {
  let changed = false;
  const steps = config.steps.map((step) => {
    if (step.id !== stepId) return step;
    const next = { ...step, ...patch };
    if (JSON.stringify(next) === JSON.stringify(step)) return step;
    changed = true;
    return next;
  });
  return changed ? { steps, gates: config.gates } : config;
}

/**
 * Sets who takes a step. This is a configuration edit and nothing more: the
 * handler is used by the next dispatch, and no run is started here.
 */
export function setStepHandler(
  config: FlowConfig,
  stepId: string,
  handler: HandlerRef | null,
): FlowConfig {
  return patchStep(config, stepId, { handler });
}

/** Sets the optional helper agents of a step. They are never started by entering the step. */
export function setStepAssistants(
  config: FlowConfig,
  stepId: string,
  assistants: FlowStep["assistants"],
): FlowConfig {
  return patchStep(config, stepId, { assistants: [...assistants] });
}

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Everything wrong with a configuration, by field; empty when it can be used. */
export function validateFlowConfig(config: FlowConfig): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });

  if (config.steps.length === 0) return [{ path: "steps", message: "流程至少需要一个步骤" }];

  const seenSteps = new Set<string>();
  stepsInOrder(config).forEach((step, position) => {
    if (step.order !== position + 1) add(`steps[${position}].order`, "步骤序号必须从 1 起连续");
  });
  config.steps.forEach((step, index) => {
    const at = (field: string) => `steps[${index}].${field}`;
    if (!nonBlank(step.id)) add(at("id"), "步骤 id 不能为空");
    else if (seenSteps.has(step.id)) add(at("id"), "步骤 id 重复");
    seenSteps.add(step.id);
    if (!nonBlank(step.title)) add(at("title"), "步骤标题不能为空");

    if (step.handler !== null) {
      if (!step.handler || !HANDLER_KINDS.includes(step.handler.kind)) add(at("handler.kind"), "未知的处理者类型");
      else if (!step.handler.id || step.handler.id.trim() === "") add(at("handler.id"), "处理者 id 不能为空");
    }
    step.assistants.forEach((assistant, assistantIndex) => {
      if (!isHandlerRef(assistant) || assistant.kind !== "agent") {
        add(at(`assistants[${assistantIndex}]`), "辅助智能体只能是智能体");
      }
    });
    if (step.role !== null && !SQUAD_ROLES.includes(step.role)) add(at("role"), "未知的 Squad 角色");

    if (step.expectedOutputs.length === 0) add(at("expectedOutputs"), "步骤至少需要一项期望产出");
    step.expectedOutputs.forEach((output, outputIndex) => {
      if (!nonBlank(output)) add(at(`expectedOutputs[${outputIndex}]`), "期望产出不能为空白");
    });
  });

  const orderOf = (stepId: string) => stepOf(config, stepId)?.order;
  const seenGates = new Set<string>();
  const gatedSteps = new Set<string>();
  config.gates.forEach((gate, index) => {
    const at = (field: string) => `gates[${index}].${field}`;
    if (!nonBlank(gate.id)) add(at("id"), "门禁 id 不能为空");
    else if (seenGates.has(gate.id)) add(at("id"), "门禁 id 重复");
    seenGates.add(gate.id);
    if (!nonBlank(gate.title)) add(at("title"), "门禁标题不能为空");

    const source = orderOf(gate.afterStep);
    if (source === undefined) add(at("afterStep"), "门禁必须跟在已有步骤之后");
    else if (gatedSteps.has(gate.afterStep)) add(at("afterStep"), "同一步骤之后只能有一道门禁");
    else {
      gatedSteps.add(gate.afterStep);
      if (gate.unlocks.length === 0) add(at("unlocks"), "门禁至少解锁一个步骤");
      gate.unlocks.forEach((stepId) => {
        const target = orderOf(stepId);
        if (target === undefined || target <= source) add(at("unlocks"), "门禁只能解锁其后序的步骤");
      });
    }
  });

  return issues;
}
