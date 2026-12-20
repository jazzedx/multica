import type { Issue } from "@multica/core/types";
import type { StepArtifact } from "../collab/contract";
import {
  coverageReport,
  featureListProblems,
  parseAcceptanceCriteria,
  requirementListProblems,
} from "../model";

/**
 * The knowledge-archive document, built from what a finished requirement left
 * behind: its four-layer issue tree, the stage artifacts and gate approvals
 * recorded on its root issue, and the PRD body whose acceptance criteria the
 * coverage section reads.
 *
 * Everything here is pure data in and pure data out. It never reads a database
 * or the network, so the writer decides where the returned folder lands and
 * resolves it to a real doc folder id.
 */

/** Gate columns of the unified workflow, in reading order. Mirrors the seed. */
const GATE_COLUMNS: ReadonlyArray<{ key: string; name: string }> = [
  { key: "biz_audit", name: "业务审核" },
  { key: "released", name: "统一上线" },
];

/** Display names of the unified workflow's stage columns. */
const STAGE_LABELS: Readonly<Record<string, string>> = {
  backlog: "Backlog",
  design_spec: "Design / Spec",
  ready: "Ready",
  in_progress: "In Progress",
  code_review: "Code Review",
  biz_audit: "Biz Audit",
  ready_to_release: "Ready to Release",
  released: "Released",
  // Previous station_* keys stay mapped so archived artifacts written by older
  // runs keep their readable labels.
  station_1: "需求调研",
  station_2: "产品分析",
  station_3: "PRD 定稿",
  station_4: "UED 设计",
  station_5: "架构与契约",
  station_6: "需求拆分",
  station_7: "开发",
  station_8: "测试联调",
  station_9: "发布复盘",
};

/** The four layers under one root requirement issue. An incomplete tree is reported, not thrown. */
export interface ArchiveRequirementTree {
  /** The root requirement: the single status spine of the run. */
  root: Issue;
  /** First-level features: issues parented to the root. */
  features: readonly Issue[];
  /** Second-level requirements: issues parented to a feature. */
  requirements: readonly Issue[];
  /** Implementation tasks: issues parented to a requirement. */
  tasks: readonly Issue[];
}

/** Logical folder landing spot. The writer resolves the titles to a real folder id. */
export interface ArchiveFolderDestination {
  parentTitle: string;
  title: string;
}

/** Explicit dual-confirmation marker keys; G8/G9 and archive_confirm remain compatible signals. */
export const ARCHIVE_BUSINESS_CONFIRM_GATE = "archive_confirm_business";
export const ARCHIVE_ENGINEERING_CONFIRM_GATE = "archive_confirm_engineering";

export interface ArchiveConfirmations {
  business: boolean;
  engineering: boolean;
  complete: boolean;
}

/**
 * Dual confirmation: the business side accepts/releases the requirement
 * (explicit marker or G8/G9), and engineering confirms the archive
 * (explicit marker or the existing archive_confirm gate).
 */
export function archiveConfirmations(approvedGates: readonly string[]): ArchiveConfirmations {
  const approved = new Set(approvedGates);
  const business = approved.has(ARCHIVE_BUSINESS_CONFIRM_GATE)
    || approved.has("biz_audit")
    || approved.has("gate_8")
    || approved.has("gate_9");
  const engineering = approved.has(ARCHIVE_ENGINEERING_CONFIRM_GATE)
    || approved.has("released")
    || approved.has("archive_confirm");
  return { business, engineering, complete: business && engineering };
}

export type ArchiveConfirmationParty = "business" | "engineering";

/**
 * The root-issue comment that records one side of the dual archive
 * confirmation. It uses the same `pipeline:gate` marker the archive writer
 * reads and the `/note` prefix the collaboration workbench uses for notes.
 */
export function dualConfirmationComment(party: ArchiveConfirmationParty): string {
  const gate = party === "business"
    ? ARCHIVE_BUSINESS_CONFIRM_GATE
    : ARCHIVE_ENGINEERING_CONFIRM_GATE;
  const label = party === "business" ? "业务确认归档" : "工程确认归档";
  return `/note\n<!-- pipeline:gate gate=${gate} -->\n\n${label}已通过。`;
}

/** Everything the archive doc is built from. */
export interface ArchiveDocInput {
  tree: ArchiveRequirementTree;
  /** Stage artifacts read from the root issue's comments. */
  artifacts: readonly StepArtifact[];
  /** Approved gate ids read from the root issue's comments (`gate_1`..`gate_9`, `archive_confirm`). */
  approvedGates: readonly string[];
  /** PRD body; acceptance criteria are parsed from its 验收标准 (acceptance criteria) section. */
  prdContent?: string | null;
  /** Business glossary/decision notes that belong only to the business archive. */
  businessNotes?: readonly string[];
  /** Engineering rules/skills that belong only to the engineering archive. */
  engineeringRules?: readonly string[];
}

/** The pure result: a document and where to file it. */
export interface ArchiveDoc {
  title: string;
  content: string;
  /** The explicit, configurable folder landing spot. */
  folder: ArchiveFolderDestination;
}

/** Dual-confirmation, dual-artifact archive: business doc plus engineering doc. */
export interface DualArchiveDocs {
  confirmations: ArchiveConfirmations;
  /** True only when both confirmations are signed; callers should not file while false. */
  ready: boolean;
  business: ArchiveDoc;
  engineering: ArchiveDoc;
}

function issueMention(identifier: string): string {
  return `[${identifier}](mention://issue/${identifier})`;
}

function artifactCell(artifact: StepArtifact): string {
  return artifact.docId
    ? `[${artifact.title}](mention://doc/${artifact.docId})`
    : artifact.title;
}

function artifactSection(artifacts: readonly StepArtifact[]): string[] {
  if (artifacts.length === 0) return ["暂无阶段产物。"];
  const rows = artifacts.map((artifact) => {
    const stage = STAGE_LABELS[artifact.step] ?? artifact.step;
    return `| ${stage} | ${artifactCell(artifact)} |`;
  });
  return ["| 阶段 | 产物 |", "| --- | --- |", ...rows];
}

function gateSection(approvedGates: readonly string[]): string[] {
  const approved = new Set(approvedGates);
  const rows = GATE_COLUMNS.map(
    (gate) => `| ${gate.name} | ${approved.has(gate.key) ? "已签" : "未签"} |`,
  );
  return ["| 门禁 | 签字 |", "| --- | --- |", ...rows];
}

function coverageSection(input: ArchiveDocInput): string[] {
  const { tree } = input;
  const criteria = parseAcceptanceCriteria(input.prdContent ?? "");
  const report = coverageReport(criteria, tree.requirements, tree.tasks);
  const covered = report.criteria.filter((criterion) => criterion.covered);
  const uncovered = report.criteria.filter((criterion) => !criterion.covered);
  // Both helpers report an empty feature list; only the first one speaks for the
  // whole tree, so the requirement check runs once features exist.
  const problems = [
    ...featureListProblems(tree.features, tree.root.id),
    ...(tree.features.length > 0
      ? requirementListProblems(tree.features, tree.requirements)
      : []),
  ];
  const lines = [
    `- 一级特性：${tree.features.length} 个`,
    `- 二级需求：${tree.requirements.length} 个`,
    `- 实现任务：${report.tasks.total} 个，已完成 ${report.tasks.done} 个`,
    `- 验收标准：共 ${report.criteria.length} 条，已覆盖 ${covered.length} 条，未覆盖 ${uncovered.length} 条`,
    problems.length > 0 ? "- 需求树结构：存在问题" : "- 需求树结构：完整",
    ...problems.map((problem) => `  - ${problem}`),
    "",
  ];
  if (uncovered.length === 0) {
    lines.push("未覆盖的验收标准：无");
  } else {
    lines.push("未覆盖的验收标准：", ...uncovered.map((criterion) => `- ${criterion.text}`));
  }
  return lines;
}

/**
 * Builds the archive doc for one finished requirement. The caller passes the
 * folder it wants the doc filed under; nothing about the landing spot is fixed
 * here, so a workspace can point archives at its own doc tree.
 */
export function buildArchiveDoc(
  input: ArchiveDocInput,
  folder: ArchiveFolderDestination,
): ArchiveDoc {
  const title = `${input.tree.root.title} 知识沉淀归档`;
  const content = [
    `# ${title}`,
    "",
    `- 需求项：${issueMention(input.tree.root.identifier)}`,
    "",
    "## 一、阶段产物",
    "",
    ...artifactSection(input.artifacts),
    "",
    "## 二、门禁签字记录",
    "",
    ...gateSection(input.approvedGates),
    "",
    "## 三、需求覆盖情况",
    "",
    ...coverageSection(input),
    "",
  ].join("\n");
  return { title, content, folder };
}

function confirmationSection(confirmations: ArchiveConfirmations): string[] {
  return [
    `- 业务确认：${confirmations.business ? "已签" : "未签"}`,
    `- 工程确认：${confirmations.engineering ? "已签" : "未签"}`,
    `- 双确认状态：${confirmations.complete ? "已完成" : "未完成"}`,
  ];
}

function issueStatusLabel(issue: Issue): string {
  const category = (issue as { status_category?: string | null }).status_category;
  if (category === "done" || issue.status === "done") return "已完成";
  return issue.status || "未完成";
}

function taskSection(tasks: readonly Issue[]): string[] {
  if (tasks.length === 0) return ["暂无实现任务。"];
  return [
    "| 任务 | 状态 |",
    "| --- | --- |",
    ...tasks.map((task) => `| ${issueMention(task.identifier)} ${task.title} | ${issueStatusLabel(task)} |`),
  ];
}

function listSection(items: readonly string[] | undefined, empty: string): string[] {
  if (!items || items.length === 0) return [empty];
  return items.map((item) => `- ${item}`);
}

/**
 * Builds the dual-artifact archive: a business knowledge doc (requirement
 * coverage, business notes, artifacts) and an engineering practice doc
 * (implementation tasks, engineering rules, gate signatures). Both docs carry
 * the dual-confirmation state; `ready` stays false until both sides confirm.
 */
export function buildDualArchiveDocs(
  input: ArchiveDocInput,
  folder: ArchiveFolderDestination,
): DualArchiveDocs {
  const confirmations = archiveConfirmations(input.approvedGates);
  const root = input.tree.root;
  const businessTitle = `${root.title} 业务知识归档`;
  const engineeringTitle = `${root.title} 工程实践归档`;
  const business: ArchiveDoc = {
    title: businessTitle,
    folder,
    content: [
      `# ${businessTitle}`,
      "",
      `- 需求项：${issueMention(root.identifier)}`,
      "",
      "## 一、双确认",
      "",
      ...confirmationSection(confirmations),
      "",
      "## 二、业务说明",
      "",
      ...listSection(input.businessNotes, "暂无业务说明。"),
      "",
      "## 三、需求覆盖情况",
      "",
      ...coverageSection(input),
      "",
      "## 四、阶段产物",
      "",
      ...artifactSection(input.artifacts),
      "",
    ].join("\n"),
  };
  const engineering: ArchiveDoc = {
    title: engineeringTitle,
    folder,
    content: [
      `# ${engineeringTitle}`,
      "",
      `- 需求项：${issueMention(root.identifier)}`,
      "",
      "## 一、双确认",
      "",
      ...confirmationSection(confirmations),
      "",
      "## 二、实现任务清单",
      "",
      ...taskSection(input.tree.tasks),
      "",
      "## 三、工程规则与实践",
      "",
      ...listSection(input.engineeringRules, "暂无工程规则。"),
      "",
      "## 四、门禁签字记录",
      "",
      ...gateSection(input.approvedGates),
      "",
      "## 五、阶段产物",
      "",
      ...artifactSection(input.artifacts),
      "",
    ].join("\n"),
  };
  return {
    confirmations,
    ready: confirmations.complete,
    business,
    engineering,
  };
}
