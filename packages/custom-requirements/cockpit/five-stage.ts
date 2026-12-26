import type { Requirement, RequirementGroupId } from "../delivery-control/model";

/**
 * The single stage vocabulary the cockpit draws across the three existing
 * taxonomies (the delivery console's four phases, the unified pipeline's four
 * column blocks and omac's five task stages): 调研 / 分析 / 研发 / 发布 / 复盘.
 */
export type FiveStageKey = "research" | "analysis" | "development" | "release" | "retro";

export interface FiveStageDefinition {
  key: FiveStageKey;
  label: string;
  detail: string;
}

export const FIVE_STAGES: readonly FiveStageDefinition[] = [
  { key: "research", label: "调研", detail: "材料与调研" },
  { key: "analysis", label: "分析", detail: "产品分析与规格" },
  { key: "development", label: "研发", detail: "契约、开发与测试" },
  { key: "release", label: "发布", detail: "验收与发布" },
  { key: "retro", label: "复盘", detail: "知识沉淀与复盘" },
];

/**
 * Workflow column keys mapped onto the five stages: the unified v1.1
 * eight-column keys plus the legacy 22-column keys kept for existing issues.
 */
export const FIVE_STAGE_BY_STATUS: Readonly<Record<string, FiveStageKey>> = {
  // Unified v1.1 eight-column pipeline.
  backlog: "research",
  design_spec: "analysis",
  ready: "analysis",
  in_progress: "development",
  code_review: "development",
  biz_audit: "release",
  ready_to_release: "release",
  released: "release",

  station_1: "research",
  gate_1: "research",

  station_2: "analysis",
  gate_2: "analysis",
  station_3: "analysis",
  gate_3: "analysis",
  station_4: "analysis",
  gate_4: "analysis",

  station_5: "development",
  gate_5: "development",
  station_6: "development",
  gate_6: "development",
  station_7: "development",
  gate_7: "development",
  station_8: "development",
  gate_8: "development",

  station_9: "release",
  gate_9: "release",

  archive_summary: "retro",
  archive_confirm: "retro",
  archived: "retro",

  // Linear R&D pipeline nodes (MULT-237).
  todo: "research",
  flow_design: "analysis",
  flow_design_review: "analysis",
  flow_dev: "development",
  flow_self_review: "development",
  flow_blocked: "development",
  stage_4: "development",
  flow_test: "development",
  flow_review: "release",
  flow_merge: "release",
  done: "release",
  cancelled: "retro",
};

/** A requirement row without a workflow status key falls back by group. */
const STAGE_BY_GROUP: Readonly<Record<RequirementGroupId, FiveStageKey>> = {
  human: "analysis",
  ai: "development",
  milestone: "release",
  abnormal: "development",
  terminal: "retro",
};

/** Status display names, for rows whose key is outside the seeded workflows. */
const STAGE_HINTS: ReadonlyArray<readonly [RegExp, FiveStageKey]> = [
  [/调研|材料/, "research"],
  [/PRD|产品分析|需求分析|UED|设计|基线|范围|澄清/, "analysis"],
  [/架构|契约|拆分|排期|开发|实现|研发|测试|联调|验证/, "development"],
  [/发布|上线|验收|交付|部署/, "release"],
  [/复盘|归档|沉淀|终止|取消/, "retro"],
];

export function fiveStageOfStatusKey(statusKey: string | null | undefined): FiveStageKey | null {
  const key = statusKey?.trim();
  if (!key) return null;
  return FIVE_STAGE_BY_STATUS[key] ?? null;
}

export function fiveStageOfRequirement(
  requirement: Pick<Requirement, "statusKey" | "status" | "group" | "specStatus">,
): FiveStageKey {
  const byKey = fiveStageOfStatusKey(requirement.statusKey);
  if (byKey) return byKey;
  const statusName = requirement.status.trim();
  for (const [pattern, stage] of STAGE_HINTS) {
    if (pattern.test(statusName)) return stage;
  }
  if (requirement.group === "human") {
    return requirement.specStatus === "missing" ? "research" : "analysis";
  }
  return STAGE_BY_GROUP[requirement.group];
}

export interface FiveStageTrackItem extends FiveStageDefinition {
  count: number;
  active: boolean;
}

/** Requirements counted into the five stages; active is the selected row's stage. */
export function buildFiveStageTrack(
  requirements: readonly Requirement[],
  activeRequirementId?: string | null,
): FiveStageTrackItem[] {
  const counts: Record<FiveStageKey, number> = {
    research: 0,
    analysis: 0,
    development: 0,
    release: 0,
    retro: 0,
  };
  let activeStage: FiveStageKey | null = null;
  for (const requirement of requirements) {
    const stage = fiveStageOfRequirement(requirement);
    counts[stage] += 1;
    if (activeRequirementId && requirement.id === activeRequirementId) activeStage = stage;
  }
  return FIVE_STAGES.map((stage) => ({
    ...stage,
    count: counts[stage.key],
    active: stage.key === activeStage,
  }));
}
