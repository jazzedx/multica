import { stepsInOrder } from "./config";
import type { FlowConfig, FlowStep, GateRule, StepArtifact } from "./contract";

/**
 * The scope gate (MULT-43): what the product step must deliver, and what a
 * person confirms before downstream work may start.
 *
 * The workflow in Multica has no dedicated 范围确认 column, and adding one
 * would rewrite a workspace's shared board. So the scope gate is derived from
 * the chain instead: it sits right behind the PRD step and unlocks everything
 * downstream of it. Its decision is recorded with the same `pipeline:gate`
 * marker the materials gate uses, which is what makes it survive a reload.
 *
 * The product step produces two documents, one PRD and one UED, both
 * registered on the root requirement issue. This module counts them, so the
 * page can refuse to approve the gate while either is missing, duplicated or
 * attached to a step other than the product one.
 */

/** The gate id used when the workflow does not carry a 范围确认 column. */
export const SCOPE_GATE_ID = "scope";

export const SCOPE_GATE_TITLE = "范围确认";

export const SCOPE_GATE_SUMMARY = "人确认 PRD 的范围（In / Out of scope）与验收标准后，PRD 定稿；通过前下游步骤不可派发";

/** Titles the product drafting column may carry; the seed uses the first. */
const PRD_STEP_TITLES: readonly string[] = ["PRD 草案", "PRD/UED 草案", "PRD 与 UED 草案"];

export type ScopeArtifactKind = "prd" | "ued";

export const SCOPE_ARTIFACT_KINDS: readonly ScopeArtifactKind[] = ["prd", "ued"];

/** Whether this step is the product drafting column, by the title a person sees. */
export function isPrdStep(step: FlowStep): boolean {
  return PRD_STEP_TITLES.includes(step.title.trim());
}

/** The product drafting step: the column the seed names, else the first Squad step. */
export function prdStepOf(config: FlowConfig): FlowStep | null {
  const steps = stepsInOrder(config);
  const named = steps.find(isPrdStep);
  if (named) return named;
  return steps.find((step) => step.handler?.kind === "squad") ?? null;
}

/** The gate that reviews the product step's output, whoever named it. */
export function scopeGateOf(config: FlowConfig): GateRule | null {
  const prd = prdStepOf(config);
  if (!prd) return null;
  return config.gates.find((gate) => gate.afterStep === prd.id) ?? null;
}

export function isScopeGate(config: FlowConfig, gateId: string): boolean {
  return scopeGateOf(config)?.id === gateId;
}

/**
 * The workflow with the derived scope gate in place. A workflow that already
 * gates the product step (a 范围确认 column, or any member column the page
 * reads as a gate) keeps its own gate: the real column is never duplicated.
 */
export function withScopeGate(config: FlowConfig): FlowConfig {
  const prd = prdStepOf(config);
  if (!prd) return config;
  if (config.gates.some((gate) => gate.afterStep === prd.id)) return config;
  if (config.gates.some((gate) => gate.id === SCOPE_GATE_ID)) return config;

  const unlocks = stepsInOrder(config)
    .filter((step) => step.order > prd.order)
    .map((step) => step.id);
  if (unlocks.length === 0) return config;

  return {
    steps: config.steps,
    gates: [
      ...config.gates,
      {
        id: SCOPE_GATE_ID,
        title: SCOPE_GATE_TITLE,
        summary: SCOPE_GATE_SUMMARY,
        afterStep: prd.id,
        unlocks,
      },
    ],
  };
}

/** The kind of one registered document: the marker's own kind, else its title. */
export function artifactKind(artifact: StepArtifact): ScopeArtifactKind | null {
  if (artifact.kind === "prd" || artifact.kind === "ued") return artifact.kind;
  const title = artifact.title ?? "";
  const mentionsPrd = /PRD/i.test(title);
  const mentionsUed = /UED|交互|设计/i.test(title);
  if (mentionsPrd && !mentionsUed) return "prd";
  if (mentionsUed && !mentionsPrd) return "ued";
  return null;
}

export interface ScopeArtifactReport {
  /** Every registration of the PRD, oldest first. */
  prd: StepArtifact[];
  /** Every registration of the UED, oldest first. */
  ued: StepArtifact[];
  /** Documents of the product step whose kind cannot be told. */
  unknown: StepArtifact[];
  /**
   * The document in force for each kind: the last one registered. A rework
   * necessarily adds a second registration, so the newest wins instead of the
   * gate locking itself out.
   */
  current: { prd?: StepArtifact; ued?: StepArtifact };
}

/**
 * The product step's registered documents, split by kind. Only the root
 * issue's own timeline feeds this. A workflow with no legacy product drafting
 * step (the nine-station pipeline, where PRD 定稿 and UED 设计 are separate
 * stations) still reports every registered document by kind.
 */
export function scopeArtifacts(
  config: FlowConfig,
  artifacts: readonly StepArtifact[],
): ScopeArtifactReport {
  const report: ScopeArtifactReport = { prd: [], ued: [], unknown: [], current: {} };
  const prdStep = prdStepOf(config);
  for (const artifact of artifacts) {
    if (prdStep && artifact.step !== prdStep.id) continue;
    const kind = artifactKind(artifact);
    if (kind === "prd") {
      report.prd.push(artifact);
      report.current.prd = artifact;
    } else if (kind === "ued") {
      report.ued.push(artifact);
      report.current.ued = artifact;
    } else {
      report.unknown.push(artifact);
    }
  }
  return report;
}

const KIND_LABEL: Record<ScopeArtifactKind, string> = { prd: "PRD", ued: "UED" };

/**
 * Why the scope gate may not be approved yet: the product step owes a current
 * PRD and a current UED, both registered on the root requirement issue. Empty
 * when the gate is not the scope gate, or when both documents are in place.
 */
export function scopeApprovalProblems(
  config: FlowConfig,
  gateId: string,
  artifacts: readonly StepArtifact[],
): string[] {
  if (!isScopeGate(config, gateId)) return [];
  const report = scopeArtifacts(config, artifacts);
  const problems: string[] = [];
  const prdStep = prdStepOf(config);
  const at = prdStep ? `（挂在「${prdStep.title}」步骤下）` : "";

  for (const kind of SCOPE_ARTIFACT_KINDS) {
    if (report.current[kind]) continue;
    problems.push(`还没有在根需求项登记 ${KIND_LABEL[kind]} 产物${at}`);
  }
  return problems;
}

/**
 * The registration contract the product step hands its agent: one comment per
 * document, both on the root requirement issue. The instruction marker keeps
 * the example markers from being read as real registrations if the text is
 * ever pasted back into the root timeline.
 */
export function scopeArtifactInstruction(prdStepId: string): string {
  return [
    "产物登记（每个产物一条评论，原样评论到本根需求项，不要按特性各写一份）",
    "<!-- pipeline:instruction -->",
    `<!-- pipeline:artifact stage=${prdStepId} kind=prd -->`,
    "PRD：[<Doc 标题>](mention://doc/<doc id>)",
    `<!-- pipeline:artifact stage=${prdStepId} kind=ued -->`,
    "UED：[<Doc 标题>](mention://doc/<doc id>)",
    "PRD 与 UED 各一份，都挂在根需求项下；两者都登记后才能通过范围门禁。",
  ].join("\n");
}
