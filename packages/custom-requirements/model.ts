import type {
  Issue,
  IssuePriority,
  IssueProperty,
  IssuePropertyValues,
  Label,
} from "@multica/core/types";

/**
 * The requirement model's vocabulary. The server seeds the same names into
 * every workspace (`server/internal/custom/requirementmgmt`), so a workspace
 * that was never seeded simply resolves nothing here and the wizard says so.
 */
export const REQUIREMENT_LABEL_NAME = "需求";
export const SOURCE_LABEL_PREFIX = "来源:";
export const POOL_FOLDER_TITLE = "需求池";
export const PRD_FOLDER_TITLE = "PRD";
export const RESEARCH_FOLDER_TITLE = "调研";
export const TYPE_PROPERTY_NAME = "类型";
export const SOURCE_PROPERTY_NAME = "来源";
export const TARGET_VERSION_PROPERTY_NAME = "目标版本";
export const REQUIREMENT_TYPE_OPTION_NAME = "需求";
/** A requirement waits in the backlog until it is planned. */
export const POOL_STATUS = "backlog";

/**
 * The nine-station workflow `server/internal/custom/stationflow` seeds
 * (`stationflow.WorkflowName`). It is the one flow a requirement runs: the
 * workbench resolves an issue's flow through its project's binding and falls
 * back to this name, and the start page files new requirements under a project
 * bound to it. Change both together.
 */
export const STATION_WORKFLOW_NAME = "人机协作研发流水线";

/**
 * The unified full-chain workflow `server/internal/custom/unifiedpipeline`
 * seeds (`unifiedpipeline.WorkflowName`). The four-block stage model finds it
 * by this name; the sidebar entry and the backfill command read the same
 * pipeline. Change both sides together.
 */
export const UNIFIED_WORKFLOW_NAME = "统一研发流水线";

export const REQUIREMENT_SOURCES = ["客户", "内部", "用户反馈", "工单", "其他"] as const;
export type RequirementSource = (typeof REQUIREMENT_SOURCES)[number];

export interface RequirementDraft {
  title: string;
  priority: IssuePriority;
  source: RequirementSource;
  /** Empty when the requirement has no version yet. */
  targetVersion: string;
  /** Empty when the requirement has no research doc yet. */
  researchTitle: string;
}

export function sourceLabelName(source: RequirementSource): string {
  return `${SOURCE_LABEL_PREFIX}${source}`;
}

export function prdDocTitle(draft: RequirementDraft): string {
  return `${draft.title} PRD`;
}

export function researchDocTitle(draft: RequirementDraft): string {
  return draft.researchTitle.trim() || `${draft.title} 调研`;
}

function docMention(title: string, docId: string): string {
  return `[${title}](mention://doc/${docId})`;
}

function issueMention(identifier: string): string {
  return `[${identifier}](mention://issue/${identifier})`;
}

/**
 * The research doc keeps the raw evidence and points at the PRD it supports.
 * The link slot stays empty until the PRD exists, so a requirement can start
 * from research alone.
 */
export function researchDocContent(
  draft: RequirementDraft,
  prdTitle: string,
  prdDocId: string | null,
): string {
  return `# ${researchDocTitle(draft)} 原始调研记录

- 来源：${draft.source}
- 时间：
- 样本或范围：
- 原始链接：
- 支撑的 PRD：${prdDocId ? docMention(prdTitle, prdDocId) : "待补充"}

## 原始摘录

## 关键发现

## 结论摘要

## 可信度与局限
`;
}

/**
 * The PRD is the requirement's narrative source of truth. It links back to the
 * research doc and forward to the requirement issue; status and priority stay
 * out of the body because the issue carries them.
 */
export function prdDocContent(
  draft: RequirementDraft,
  researchDocId: string | null,
  issueIdentifier: string | null,
): string {
  const issue = issueIdentifier ? issueMention(issueIdentifier) : "待创建";
  return `# ${draft.title} PRD

- 需求项：${issue}
- 依据（原始调研）：${researchDocId ? docMention(researchDocTitle(draft), researchDocId) : "暂无"}

## 背景与目标

## 用户场景

## 范围

- In scope：
- Out of scope：

## 验收标准

- [ ] 标准 1
- [ ] 标准 2

## 关联需求项

${issue}

## 决策记录

## 变更历史
`;
}

export function requirementDescription(
  draft: RequirementDraft,
  prdTitle: string,
  prdDocId: string,
): string {
  const lines = [`PRD：${docMention(prdTitle, prdDocId)}`, `来源：${draft.source}`];
  if (draft.targetVersion.trim()) lines.push(`目标版本：${draft.targetVersion.trim()}`);
  return lines.join("\n");
}

export interface RequirementLabelIds {
  requirement?: string;
  source?: string;
}

/** Ids of the labels a requirement item carries; undefined when not seeded. */
export function resolveRequirementLabels(
  labels: readonly Label[],
  source: RequirementSource,
): RequirementLabelIds {
  const wanted = sourceLabelName(source);
  return {
    requirement: labels.find((l) => l.name === REQUIREMENT_LABEL_NAME)?.id,
    source: labels.find((l) => l.name === wanted)?.id,
  };
}

export interface RequirementPropertyIds {
  typePropertyId?: string;
  typeOptionId?: string;
  sourcePropertyId?: string;
  sourceOptionId?: string;
  targetVersionPropertyId?: string;
}

function optionIdOf(definition: IssueProperty | undefined, optionName: string): string | undefined {
  return definition?.config?.options?.find((option) => option.name === optionName)?.id;
}

/** Ids of the seeded property definitions and the options a requirement uses. */
export function resolveRequirementProperties(
  definitions: readonly IssueProperty[],
  source: RequirementSource,
): RequirementPropertyIds {
  const type = definitions.find((d) => d.name === TYPE_PROPERTY_NAME);
  const sourceDefinition = definitions.find((d) => d.name === SOURCE_PROPERTY_NAME);
  const version = definitions.find((d) => d.name === TARGET_VERSION_PROPERTY_NAME);
  return {
    typePropertyId: type?.id,
    typeOptionId: optionIdOf(type, REQUIREMENT_TYPE_OPTION_NAME),
    sourcePropertyId: sourceDefinition?.id,
    sourceOptionId: optionIdOf(sourceDefinition, source),
    targetVersionPropertyId: version?.id,
  };
}

/** Property values for the issue create, omitting what the workspace lacks. */
export function requirementPropertyValues(
  ids: RequirementPropertyIds,
  targetVersion: string,
): IssuePropertyValues {
  const values: IssuePropertyValues = {};
  if (ids.typePropertyId && ids.typeOptionId) values[ids.typePropertyId] = ids.typeOptionId;
  if (ids.sourcePropertyId && ids.sourceOptionId) values[ids.sourcePropertyId] = ids.sourceOptionId;
  if (ids.targetVersionPropertyId && targetVersion.trim()) {
    values[ids.targetVersionPropertyId] = targetVersion.trim();
  }
  return values;
}

export interface SubIssueCoverage {
  total: number;
  done: number;
  ratio: number;
}

function isDone(issue: Pick<Issue, "status" | "status_category">): boolean {
  // The server's category wins: a custom status key means nothing on its own.
  if (issue.status_category) return issue.status_category === "done";
  return issue.status === "done";
}

/**
 * 完成度 = 已完成 / 全部。覆盖率校验不再用它判定覆盖，只用它表示实现任务的
 * 完成进度（MULT-47）。
 */
export function subIssueCoverage(children: readonly Issue[]): SubIssueCoverage {
  const done = children.filter(isDone).length;
  return {
    total: children.length,
    done,
    ratio: children.length === 0 ? 0 : done / children.length,
  };
}

export interface AcceptanceCriterion {
  text: string;
  checked: boolean;
  /** Issue ids or identifiers the criterion mentions. */
  refs: string[];
}

const ACCEPTANCE_HEADING = /^#{1,6}\s*验收标准\s*$/;
const HEADING = /^#{1,6}\s/;
const CHECKLIST_ITEM = /^\s*[-*]\s*\[( |x|X)\]\s*(.*)$/;
const ISSUE_MENTION = /mention:\/\/issue\/([^)\s]+)/g;

function refsIn(text: string): string[] {
  const refs: string[] = [];
  for (const match of text.matchAll(ISSUE_MENTION)) {
    if (match[1]) refs.push(match[1]);
  }
  return refs;
}

/**
 * The checklist under the PRD's 验收标准 heading, with the issues each
 * criterion mentions. A criterion without a mention is not covered, which is
 * what the coverage panel reports.
 */
export function parseAcceptanceCriteria(prdContent: string): AcceptanceCriterion[] {
  const criteria: AcceptanceCriterion[] = [];
  let inSection = false;
  for (const line of prdContent.split(/\r?\n/)) {
    if (ACCEPTANCE_HEADING.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection && HEADING.test(line)) break;
    if (!inSection) continue;
    const item = CHECKLIST_ITEM.exec(line);
    if (!item) continue;
    const body = item[2] ?? "";
    criteria.push({
      text: body.replace(ISSUE_MENTION, "").replace(/\[[^\]]*\]\(\s*\)/g, "").trim(),
      checked: (item[1] ?? " ").toLowerCase() === "x",
      refs: refsIn(body),
    });
  }
  return criteria;
}

export interface AcceptanceCoverageItem extends AcceptanceCriterion {
  /** The second-level requirement items this criterion mentions. */
  requirements: Issue[];
  /** At least one mentioned requirement item exists under this requirement. */
  covered: boolean;
  /** Every mentioned requirement item is done. */
  done: boolean;
}

function matchesRef(issue: Issue, ref: string): boolean {
  return issue.id === ref || issue.identifier.toLowerCase() === ref.toLowerCase();
}

/**
 * 验收标准的覆盖判定只认二级产品需求 item（特性的子 Issue）：每条标准至少要被
 * 一个二级需求 mention 才算覆盖，实现任务不参与判定（MULT-47）。
 */
export function acceptanceCoverage(
  criteria: readonly AcceptanceCriterion[],
  requirements: readonly Issue[],
): AcceptanceCoverageItem[] {
  return criteria.map((criterion) => {
    const matched = criterion.refs
      .map((ref) => requirements.find((requirement) => matchesRef(requirement, ref)))
      .filter((requirement): requirement is Issue => !!requirement);
    return {
      ...criterion,
      requirements: matched,
      covered: matched.length > 0,
      done: matched.length > 0 && matched.every(isDone),
    };
  });
}

export interface RequirementCoverageItem {
  /** A second-level product requirement under the requirement being viewed. */
  issue: Issue;
  /** Acceptance criteria that mention this requirement item. */
  criteria: string[];
  /** At least one acceptance criterion mentions this requirement item. */
  covered: boolean;
}

/**
 * 从需求 item 一侧看覆盖：每个二级需求是否被某条验收标准 mention。未被任何
 * 标准覆盖的 item 会在面板里单独列出，并链接回该 item，便于定位补齐（MULT-47）。
 */
export function requirementCoverage(
  criteria: readonly AcceptanceCriterion[],
  requirements: readonly Issue[],
): RequirementCoverageItem[] {
  return requirements.map((issue) => {
    const matched = criteria
      .filter((criterion) => criterion.refs.some((ref) => matchesRef(issue, ref)))
      .map((criterion) => criterion.text);
    return { issue, criteria: matched, covered: matched.length > 0 };
  });
}

export interface CoverageReport {
  /** Coverage of each acceptance criterion by requirement items. */
  criteria: AcceptanceCoverageItem[];
  /** Coverage of each requirement item by acceptance criteria. */
  requirements: RequirementCoverageItem[];
  /** Task completion; tasks never decide coverage (MULT-47). */
  tasks: SubIssueCoverage;
}

export function coverageReport(
  criteria: readonly AcceptanceCriterion[],
  requirements: readonly Issue[],
  tasks: readonly Issue[],
): CoverageReport {
  return {
    criteria: acceptanceCoverage(criteria, requirements),
    requirements: requirementCoverage(criteria, requirements),
    tasks: subIssueCoverage(tasks),
  };
}

const DOC_MENTION = /mention:\/\/doc\/([^)\s]+)/;

/** The PRD doc an issue description links to, or null when it links none. */
export function prdDocIdOf(text: string | null | undefined): string | null {
  if (!text) return null;
  return DOC_MENTION.exec(text)?.[1] ?? null;
}

const DOC_MENTION_LINK = /\[([^\]]*)\]\(mention:\/\/doc\/([^)\s]+)\)/;

export interface DocRef {
  id: string;
  title: string;
}

/** The first doc a text links to, or null when it links none. */
export function firstDocMention(text: string | null | undefined): DocRef | null {
  if (!text) return null;
  const match = DOC_MENTION_LINK.exec(text);
  return match ? { id: match[2]!, title: match[1]! } : null;
}

/** A first-level product feature, as the requirement tree reads it. */
export interface FeatureListItem {
  id: string;
  identifier: string;
  title: string;
  parent_issue_id: string | null;
}

/**
 * What keeps a feature list from being usable: it must exist and be exactly
 * one level under the requirement. Second-level requirements and tasks belong
 * to the later split, not under a feature here.
 */
export function featureListProblems(
  children: readonly FeatureListItem[],
  rootIssueId: string,
): string[] {
  if (children.length === 0) return ["特性清单为空：请先创建一级特性子 Issue"];
  const problems: string[] = [];
  const ids = new Set(children.map((child) => child.id));
  for (const child of children) {
    const parent = child.parent_issue_id;
    if (parent && ids.has(parent)) {
      problems.push(`${child.identifier} 挂在另一特性下：特性清单只能有一级`);
    } else if (parent && parent !== rootIssueId) {
      problems.push(`${child.identifier} 未挂在根需求项下`);
    }
  }
  return problems;
}

/** A second-level product requirement, as the split reads it. */
export interface RequirementListItem {
  id: string;
  identifier: string;
  title: string;
  parent_issue_id: string | null;
}

/**
 * What keeps the requirement split from being usable: every second-level
 * product requirement must hang under a first-level feature, and every feature
 * must have at least one. A requirement parented to the root or to another
 * requirement is at the wrong level and would break the coverage check that
 * reads this level.
 */
export function requirementListProblems(
  features: readonly FeatureListItem[],
  requirements: readonly RequirementListItem[],
): string[] {
  if (features.length === 0) return ["特性清单为空：请先确认一级特性"];
  if (requirements.length === 0) return ["需求清单为空：请先把特性拆成二级需求"];
  const featureIds = new Set(features.map((feature) => feature.id));
  const requirementIds = new Set(requirements.map((requirement) => requirement.id));
  const problems: string[] = [];
  const featuresWithRequirements = new Set<string>();
  for (const requirement of requirements) {
    const parent = requirement.parent_issue_id;
    if (!parent) {
      problems.push(`${requirement.identifier} 没有父特性：二级需求必须挂在一级特性下`);
    } else if (requirementIds.has(parent)) {
      problems.push(`${requirement.identifier} 挂在另一需求下：二级需求只能挂在一级特性下`);
    } else if (!featureIds.has(parent)) {
      problems.push(`${requirement.identifier} 未挂在一级特性下`);
    } else {
      featuresWithRequirements.add(parent);
    }
  }
  for (const feature of features) {
    if (!featuresWithRequirements.has(feature.id)) {
      problems.push(`${feature.identifier} 还没有二级需求`);
    }
  }
  return problems;
}

/** A requirement item is an issue carrying the seeded 需求 label. */
export function isRequirementIssue(labels: readonly Label[] | undefined): boolean {
  return !!labels?.some((label) => label.name === REQUIREMENT_LABEL_NAME);
}
