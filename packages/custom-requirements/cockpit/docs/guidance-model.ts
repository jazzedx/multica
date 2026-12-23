/**
 * MULT-226 使用引导的派生数据层。
 *
 * 全部结论都由调用方传入的真实状态计算；本模块不持有状态、不造计数，
 * 接口不可用时由调用方回退到明确的空态。文案统一来自 DOCS_COPY.guidance。
 */
import { ANALYSIS_GATE_TITLES, type AnalysisGateId } from "../../lifecycle";
import { DOCS_COPY } from "./copy";

export type GuidanceStepId = "scope" | "prd" | "ued" | "contract" | "delivery";
export type GuidanceStepState = "done" | "current" | "upcoming";
export type GuidanceEmptyKind = "no-requirement" | "no-artifacts" | "no-pending" | "none";
export type GuidanceActionId =
  | "select-requirement"
  | "continue-session"
  | "generate-prd"
  | "review-artifact"
  | "sign-gate"
  | "write-other-doc"
  | "go-research"
  | "none";

export interface GuidanceStep {
  id: GuidanceStepId;
  order: number;
  title: string;
  hint: string;
  gate: AnalysisGateId | null;
  state: GuidanceStepState;
}

export interface GuidanceAction {
  id: GuidanceActionId;
  label: string;
  enabled: boolean;
  prerequisite: string | null;
}

export interface GuidanceState {
  steps: readonly GuidanceStep[];
  currentStep: number;
  nextAction: GuidanceAction;
  empty: GuidanceEmptyKind;
  checklist: ReadonlyArray<{ id: GuidanceStepId; title: string; done: boolean }>;
}

/** 5 个可读步骤；G2–G5 映射到前四步，全部通过后的汇总交付为第五步。 */
export const GUIDANCE_STEPS: ReadonlyArray<{
  id: GuidanceStepId;
  order: number;
  gate: AnalysisGateId | null;
}> = [
  { id: "scope", order: 1, gate: "gate_2" },
  { id: "prd", order: 2, gate: "gate_3" },
  { id: "ued", order: 3, gate: "gate_4" },
  { id: "contract", order: 4, gate: "gate_5" },
  { id: "delivery", order: 5, gate: null },
];

const copy = DOCS_COPY.guidance;

function stepCopy(order: number): { title: string; hint: string } {
  const index = Math.min(Math.max(order, 1), copy.stepTitles.length) - 1;
  return { title: copy.stepTitles[index]!, hint: copy.stepHints[index]! };
}

/** 把内部规则代号「规则 R-08」转成可读的「规则 8」。 */
export function humanizeRuleLabel(label: string): string {
  return label.replace(/(?:规则\s*)?\b[Rr]-?0*(\d+)\b/g, (whole, digits: string) => {
    const value = Number(digits);
    return Number.isFinite(value) ? `规则 ${value}` : whole;
  });
}

export function stepIndexForGate(gate: AnalysisGateId | null): number {
  if (gate === null) return GUIDANCE_STEPS.length;
  const found = GUIDANCE_STEPS.find((step) => step.gate === gate);
  return found?.order ?? 1;
}

/** 空态按原因区分，不把示例伪装成真实内容。 */
export function classifyEmptyState(input: {
  hasRequirement: boolean;
  hasArtifacts: boolean;
  hasPending: boolean;
}): GuidanceEmptyKind {
  if (!input.hasRequirement) return "no-requirement";
  if (!input.hasArtifacts) return "no-artifacts";
  if (!input.hasPending) return "no-pending";
  return "none";
}

export function emptyStateCopy(
  kind: Exclude<GuidanceEmptyKind, "none">,
): { title: string; body: string; action: string } {
  return copy.empty[kind];
}

/**
 * 由真实门禁状态派生 5 步进度：已签认的步为 done，当前待签认的步为 current，
 * 其余为 upcoming。传入 null 表示全部通过。
 */
export function deriveGuidanceState(input: {
  currentGate: AnalysisGateId | null;
  approvedGates: readonly AnalysisGateId[];
  empty: GuidanceEmptyKind;
}): GuidanceState {
  const approved = new Set<string>(input.approvedGates);
  const currentStep = stepIndexForGate(input.currentGate);
  const steps: GuidanceStep[] = GUIDANCE_STEPS.map((definition) => {
    const text = stepCopy(definition.order);
    let state: GuidanceStepState = "upcoming";
    if (definition.gate === null) {
      state = input.currentGate === null ? "current" : "upcoming";
    } else if (approved.has(definition.gate)) {
      state = "done";
    } else if (definition.order === currentStep) {
      state = "current";
    }
    return { ...definition, ...text, state };
  });

  return {
    steps,
    currentStep,
    nextAction: deriveNextAction({ empty: input.empty, currentGate: input.currentGate }),
    empty: input.empty,
    checklist: steps.map((step) => ({
      id: step.id,
      title: step.title,
      done: step.gate === null ? input.currentGate === null : approved.has(step.gate),
    })),
  };
}

/**
 * 主操作只保留一个最清晰的下一步；前置条件不满足时就地说明原因。
 * 门禁签认是真实主路径：只要存在当前门禁，就不能被空态动作覆盖。
 */
export function deriveNextAction(input: {
  empty: GuidanceEmptyKind;
  currentGate: AnalysisGateId | null;
}): GuidanceAction {
  if (input.empty === "no-requirement") {
    return {
      id: "select-requirement",
      label: emptyStateCopy("no-requirement").action,
      enabled: true,
      prerequisite: null,
    };
  }

  if (input.currentGate !== null) {
    return {
      id: "sign-gate",
      label: `去签认${ANALYSIS_GATE_TITLES[input.currentGate]}`,
      enabled: true,
      prerequisite:
        input.empty === "no-artifacts" ? "对应产物尚未生成，签认前请先在「待我拍板」核对门禁说明" : null,
    };
  }

  if (input.empty === "no-artifacts") {
    return {
      id: "generate-prd",
      label: emptyStateCopy("no-artifacts").action,
      enabled: true,
      prerequisite: null,
    };
  }

  return { id: "review-artifact", label: "查看交付产物", enabled: true, prerequisite: null };
}

/**
 * 起手式卡片：只展示当前真实可用的路径；不可用的路径直接不出现，而不是留一张点不了的卡片。
 * 没有标准需求时，主页唯一主按钮已经负责「去调研工作台新建候选需求」，这里不再重复。
 */
export function starterCards(input: {
  hasLastSession: boolean;
  hasRequirement?: boolean;
}): ReadonlyArray<{ id: "continue" | "newRequirement" | "otherDoc"; title: string; hint: string; enabled: boolean }> {
  const cards: Array<{
    id: "continue" | "newRequirement" | "otherDoc";
    title: string;
    hint: string;
    enabled: boolean;
  }> = [];
  if (input.hasLastSession) {
    cards.push({
      id: "continue",
      title: copy.starter.continue.title,
      hint: copy.starter.continue.hint,
      enabled: true,
    });
  }
  if (input.hasRequirement) {
    cards.push({
      id: "newRequirement",
      title: copy.starter.newRequirement.title,
      hint: copy.starter.newRequirement.hint,
      enabled: true,
    });
  }
  cards.push({
    id: "otherDoc",
    title: copy.starter.otherDoc.title,
    hint: copy.starter.otherDoc.hint,
    enabled: true,
  });
  return cards;
}

/**
 * 首屏唯一主按钮：完全由真实数据推导，只有一个动作。
 * 有可续接会话时优先续接；无需求时新建候选需求；其余聚焦输入框自行描述。
 */
export type PrimaryActionId = "continue" | "newRequirement" | "describe";

export function derivePrimaryAction(input: {
  hasLastSession: boolean;
  hasRequirement: boolean;
}): { id: PrimaryActionId; label: string } {
  const shell = DOCS_COPY.shell;
  if (input.hasLastSession) {
    return { id: "continue", label: shell.continueOpen };
  }
  if (!input.hasRequirement) {
    return { id: "newRequirement", label: shell.homePrimaryNewCandidate };
  }
  return { id: "describe", label: shell.primaryDescribe };
}

/** 可点击的示例指令：点击只填入输入框，不冒充已发送的历史记录。 */
export function contextualExamples(requirement: string | null): string[] {
  const name = requirement && requirement.trim() ? requirement.trim() : "这个需求";
  return copy.composerExamples.map((template) => template.replace("{requirement}", name));
}

export const TOUR_STORAGE_KEY = "multica.docs.guidance.tour.v1";

export const TOUR_STEPS = copy.tourSteps;

export interface TourStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function safeStorage(storage: TourStorage | null | undefined): TourStorage | null {
  if (!storage) return null;
  try {
    storage.getItem(TOUR_STORAGE_KEY);
    return storage;
  } catch {
    return null;
  }
}

export function readTourSeen(storage: TourStorage | null | undefined): boolean {
  const safe = safeStorage(storage);
  if (!safe) return false;
  try {
    return safe.getItem(TOUR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeTourSeen(storage: TourStorage | null | undefined): void {
  const safe = safeStorage(storage);
  if (!safe) return;
  try {
    safe.setItem(TOUR_STORAGE_KEY, "1");
  } catch {
    // 隐私模式或额度不足时静默降级，不阻断操作。
  }
}

/** 术语就地解释的键；主界面只显示可读名称，不直接抛内部代号。 */
export const TERM_KEYS = ["gate", "oq", "fourA", "contract", "focusReview", "pending", "rule"] as const;
export type TermKey = (typeof TERM_KEYS)[number];

export function termCopy(key: TermKey): { title: string; body: string } {
  return copy.terms[key];
}
