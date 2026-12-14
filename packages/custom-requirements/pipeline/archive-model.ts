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
  { key: "gate_1", name: "G1 材料确认" },
  { key: "gate_2", name: "G2 范围确认" },
  { key: "gate_3", name: "G3 PRD 确认" },
  { key: "gate_4", name: "G4 设计确认" },
  { key: "gate_5", name: "G5 契约确认" },
  { key: "gate_6", name: "G6 粒度确认" },
  { key: "gate_7", name: "G7 提测确认" },
  { key: "gate_8", name: "G8 验收确认" },
  { key: "gate_9", name: "G9 发布确认" },
  { key: "archive_confirm", name: "归档确认" },
];

/** Display names of the unified workflow's stage columns. */
const STAGE_LABELS: Readonly<Record<string, string>> = {
  station_1: "需求调研",
  station_2: "产品分析",
  station_3: "PRD 定稿",
  station_4: "UED 设计",
  station_5: "架构与契约",
  station_6: "需求拆分",
  station_7: "开发",
  station_8: "测试联调",
  station_9: "发布复盘",
  archive_summary: "产物汇总",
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

/** Everything the archive doc is built from. */
export interface ArchiveDocInput {
  tree: ArchiveRequirementTree;
  /** Stage artifacts read from the root issue's comments. */
  artifacts: readonly StepArtifact[];
  /** Approved gate ids read from the root issue's comments (`gate_1`..`gate_9`, `archive_confirm`). */
  approvedGates: readonly string[];
  /** PRD body; acceptance criteria are parsed from its 验收标准 (acceptance criteria) section. */
  prdContent?: string | null;
}

/** The pure result: a document and where to file it. */
export interface ArchiveDoc {
  title: string;
  content: string;
  /** The explicit, configurable folder landing spot. */
  folder: ArchiveFolderDestination;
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
