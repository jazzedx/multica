import {
  WORKBENCH_STAGES,
  stageOfStatusKey,
  workbenchStageDef,
  type WorkbenchStageDef,
  type WorkbenchStageId,
} from "./workflow-stages";

/**
 * MULT-148: pure aggregation of real platform artifacts into the fixed seven
 * workbench stage product areas. Inputs are sub-issues, `03 阶段文档` docs
 * (with their metadata header), comments (`analysis-package`, `/note`,
 * `pipeline:*`), attachments, linked MRs and return records. Nothing is
 * fabricated; an artifact whose stage cannot be resolved stays unassigned and
 * never creates an eighth stage.
 */

export interface StageDocHeader {
  project: string | null;
  relatedRequirements: string[];
  category: string | null;
  versionNote: string | null;
  sourceKnowledgeIds: string[];
  sourceRequirementIds: string[];
  upstreamRevision: string | null;
  generationMethod: string | null;
}

const LIST_SPLIT = /[、,，\s]+/;

function splitList(value: string): string[] {
  return value
    .split(LIST_SPLIT)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Reads the metadata header rendered by `buildStageDocContent`:
 * `- 项目：…`, `- 关联需求：…`, `- 文档类型：…`, `- 状态/版本说明：…`,
 * `- 来源知识条目：…`, optional `- 来源 REQ：…`, `- 上游 revision：…`
 * and `- 生成方式：…`.
 */
export function parseStageDocHeader(content: string | null | undefined): StageDocHeader {
  const header: StageDocHeader = {
    project: null,
    relatedRequirements: [],
    category: null,
    versionNote: null,
    sourceKnowledgeIds: [],
    sourceRequirementIds: [],
    upstreamRevision: null,
    generationMethod: null,
  };
  const normalized = (content ?? "").replace(/\r\n?/g, "\n");
  for (const rawLine of normalized.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#{1,6}\s/.test(line)) break;
    const match = /^[-*]\s*([^：:]+)[：:]\s*(.*)$/.exec(line);
    if (!match) break;
    const field = (match[1] ?? "").trim();
    const value = (match[2] ?? "").trim();
    switch (field) {
      case "项目":
        header.project = value || null;
        break;
      case "关联需求":
        header.relatedRequirements = splitList(value);
        break;
      case "文档类型":
        header.category = value || null;
        break;
      case "状态/版本说明":
      case "版本说明":
        header.versionNote = value || null;
        break;
      case "来源知识条目":
        header.sourceKnowledgeIds = splitList(value);
        break;
      case "来源 REQ":
        header.sourceRequirementIds = splitList(value);
        break;
      case "上游 revision":
        header.upstreamRevision = value || null;
        break;
      case "生成方式":
        header.generationMethod = value || null;
        break;
      default:
        break;
    }
  }
  return header;
}

/** Stage of a `03 阶段文档` category. */
export const STAGE_BY_DOC_CATEGORY: Readonly<Record<string, WorkbenchStageId>> = {
  PRD: "design",
  UED: "design",
  "4A 架构": "design",
  "契约与决策": "design",
  "交付与培训": "release",
  "阶段交流材料": "review",
  "业务沟通材料": "analysis",
  "其他": "review",
};

const STAGE_BY_ARTIFACT_KIND: Readonly<Record<string, WorkbenchStageId>> = {
  analysis: "analysis",
  requirement: "analysis",
  prd: "design",
  ued: "design",
  contract: "design",
  architecture: "design",
  adr: "design",
  data_model: "design",
  code: "develop",
  diff: "develop",
  test: "test",
  test_report: "test",
  qa: "test",
  release: "release",
  merge: "release",
  release_record: "release",
  retro: "retro",
  retrospective: "retro",
  knowledge: "retro",
};

function stageForCategory(category: string | null | undefined): WorkbenchStageId | null {
  const key = category?.trim() ?? "";
  if (!key) return null;
  return STAGE_BY_DOC_CATEGORY[key] ?? null;
}

function stageForArtifactKind(kind: string | null | undefined): WorkbenchStageId | null {
  const key = kind?.trim().toLowerCase() ?? "";
  if (!key) return null;
  return STAGE_BY_ARTIFACT_KIND[key] ?? null;
}

const TEXT_STAGE_HINTS: ReadonlyArray<readonly [RegExp, WorkbenchStageId]> = [
  [/需求分析|分析包|需求拆分|拆分任务|analysis-package/i, "analysis"],
  [/PRD|UED|开发方案|方案设计|架构|接口契约|数据模型|ADR|任务拆解|排期/i, "design"],
  [/代码|修改文件|diff|自测记录|developer/i, "develop"],
  [/业务测试|测试用例|测试执行|测试报告|缺陷|截图/i, "test"],
  [/人工审核|审核|验收/i, "review"],
  [/合并上线|上线|发布|打回记录|MR|Merge Request/i, "release"],
  [/复盘|知识沉淀|改进项/i, "retro"],
];

function inferStageFromText(text: string | null | undefined): WorkbenchStageId | null {
  const value = text?.trim() ?? "";
  if (!value) return null;
  for (const [pattern, stageId] of TEXT_STAGE_HINTS) {
    if (pattern.test(value)) return stageId;
  }
  return null;
}

function attributesOf(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of raw.matchAll(/([a-z_]+)=([^\s]+)/g)) {
    attrs[match[1]!] = match[2]!;
  }
  return attrs;
}

function markerAttributes(content: string, name: string): Record<string, string> | null {
  const pattern = new RegExp(`<!--\\s*${name}\\s+([^>]*?)-->`);
  const match = pattern.exec(content);
  return match ? attributesOf(match[1] ?? "") : null;
}

function hasMarker(content: string, name: string): boolean {
  return new RegExp(`<!--\\s*${name}\\b`).test(content);
}

export interface CommentClassification {
  stageId: WorkbenchStageId | null;
  kind: "analysis" | "comment";
  meta: string | null;
}

/** Which fixed stage a real comment belongs to, read from its own markers. */
export function classifyComment(content: string | null | undefined): CommentClassification {
  const text = content ?? "";
  if (!text.trim()) return { stageId: null, kind: "comment", meta: null };

  if (/```\s*analysis-package\b/.test(text) || hasMarker(text, "analysis:session") || hasMarker(text, "analysis:decision")) {
    return { stageId: "analysis", kind: "analysis", meta: "需求分析包" };
  }
  if (hasMarker(text, "analysis:impact") || hasMarker(text, "analysis:handoff")) {
    return { stageId: "design", kind: "comment", meta: "分析通过交接" };
  }

  const artifact = markerAttributes(text, "pipeline:artifact");
  if (artifact) {
    const stageId =
      stageOfStatusKey(artifact.stage) ?? stageForArtifactKind(artifact.kind) ?? inferStageFromText(text);
    return {
      stageId,
      kind: "comment",
      meta: `产物登记${artifact.kind ? `：${artifact.kind}` : ""}`,
    };
  }

  const gate = markerAttributes(text, "pipeline:gate");
  if (gate) {
    const stageId = stageOfStatusKey(gate.gate) ?? "review";
    return { stageId, kind: "comment", meta: `门禁记录：${gate.gate ?? "gate"}` };
  }

  if (hasMarker(text, "collab:handoff")) {
    return { stageId: "analysis", kind: "comment", meta: "分析包交接" };
  }
  if (hasMarker(text, "collab:return")) {
    return { stageId: "release", kind: "comment", meta: "打回记录" };
  }
  const dispatch = markerAttributes(text, "collab:dispatch");
  if (dispatch) {
    return {
      stageId: stageOfStatusKey(dispatch.step) ?? inferStageFromText(text),
      kind: "comment",
      meta: "派发记录",
    };
  }

  const plain = text.replace(/<!--[\s\S]*?-->/g, "").replace(/^\/note\b/, "").trim();
  const inferred = inferStageFromText(plain);
  if (inferred) return { stageId: inferred, kind: "comment", meta: null };
  return { stageId: null, kind: "comment", meta: null };
}

export type ArtifactKind =
  | "sub_issue"
  | "doc"
  | "comment"
  | "attachment"
  | "mr"
  | "return"
  | "analysis";

export interface StageSubIssueInput {
  id: string;
  identifier: string;
  title: string;
  statusKey: string;
  href?: string | null;
}

export interface StageDocInput {
  id: string;
  title: string;
  content?: string | null;
  category?: string | null;
  /** Optional step token from a `pipeline:artifact` record, e.g. `station_3`. */
  step?: string | null;
  href?: string | null;
}

export interface StageCommentInput {
  id: string;
  content?: string | null;
  createdAt?: string | null;
  taskId?: string | null;
  taskLabel?: string | null;
}

export interface StageAttachmentInput {
  id: string;
  filename: string;
  createdAt?: string | null;
  href?: string | null;
  taskId?: string | null;
  taskLabel?: string | null;
  /** Optional workflow status key (e.g. `station_8`) when the caller knows it. */
  stageKey?: string | null;
}

export interface StagePullRequestInput {
  id: string;
  number: number;
  title: string;
  state: "open" | "closed" | "merged" | "draft";
  href?: string | null;
  mergedAt?: string | null;
  taskId?: string | null;
  taskLabel?: string | null;
}

export interface StageReturnInput {
  fromStep: string;
  toStep: string;
  open?: boolean;
}

export interface StageArtifact {
  id: string;
  stageId: WorkbenchStageId | null;
  kind: ArtifactKind;
  title: string;
  taskId: string | null;
  taskLabel: string | null;
  versionOrTime: string | null;
  href: string | null;
  statusKey: string | null;
  meta: string | null;
  snippet: string | null;
}

export interface StageArtifactInput {
  subIssues?: readonly StageSubIssueInput[];
  stageDocs?: readonly StageDocInput[];
  comments?: readonly StageCommentInput[];
  attachments?: readonly StageAttachmentInput[];
  linkedMRs?: readonly StagePullRequestInput[];
  returns?: readonly StageReturnInput[];
  /** Optional task id → stage lookup for task-scoped records without markers. */
  taskStageByIssueId?: Readonly<Record<string, WorkbenchStageId>>;
}

export interface StageArtifactGroup {
  stage: WorkbenchStageDef;
  artifacts: StageArtifact[];
  /** True when the stage currently has no real products (shows 待产出). */
  isEmpty: boolean;
  expected: readonly string[];
}

export interface StageArtifactSummary {
  /** Always the fixed seven stages, in MULT-144 order. */
  stages: StageArtifactGroup[];
  /** Real products whose stage could not be resolved; never a stage of their own. */
  unassigned: StageArtifact[];
}

function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

function cut(text: string, limit = 120): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function commentTitle(content: string): string {
  const visible = content.replace(/<!--[\s\S]*?-->/g, "").replace(/^\/note\b/, "").trim();
  const line = firstLine(visible);
  return cut(line || "评论记录");
}

function attachmentStage(attachment: StageAttachmentInput): WorkbenchStageId | null {
  const explicit = stageOfStatusKey(attachment.stageKey);
  if (explicit) return explicit;
  return inferStageFromText(attachment.filename);
}

function docStage(doc: StageDocInput, header: StageDocHeader): WorkbenchStageId | null {
  return (
    stageOfStatusKey(doc.step) ??
    stageForCategory(doc.category) ??
    stageForCategory(header.category) ??
    inferStageFromText(doc.title)
  );
}

function prStateLabel(state: StagePullRequestInput["state"]): string {
  switch (state) {
    case "merged":
      return "已合并";
    case "closed":
      return "已关闭";
    case "draft":
      return "草稿";
    default:
      return "打开";
  }
}

function clockOf(iso: string | null | undefined): string | null {
  const value = iso?.trim() ?? "";
  if (!value) return null;
  return value.length >= 16 ? `${value.slice(0, 10)} ${value.slice(11, 16)}` : value;
}

export function aggregateStageArtifacts(input: StageArtifactInput): StageArtifactSummary {
  const groups = new Map<WorkbenchStageId, StageArtifact[]>(
    WORKBENCH_STAGES.map((stage) => [stage.id, []]),
  );
  const unassigned: StageArtifact[] = [];
  const put = (artifact: StageArtifact) => {
    if (artifact.stageId) groups.get(artifact.stageId)!.push(artifact);
    else unassigned.push(artifact);
  };
  const taskStage = input.taskStageByIssueId ?? {};

  for (const issue of input.subIssues ?? []) {
    put({
      id: `issue:${issue.id}`,
      stageId: stageOfStatusKey(issue.statusKey),
      kind: "sub_issue",
      title: `${issue.identifier} ${issue.title}`.trim(),
      taskId: issue.id,
      taskLabel: `${issue.identifier} ${issue.title}`.trim(),
      versionOrTime: null,
      href: issue.href ?? null,
      statusKey: issue.statusKey,
      meta: `状态：${issue.statusKey}`,
      snippet: null,
    });
  }

  for (const doc of input.stageDocs ?? []) {
    const header = parseStageDocHeader(doc.content);
    const category = doc.category?.trim() || header.category;
    put({
      id: `doc:${doc.id}`,
      stageId: docStage(doc, header),
      kind: "doc",
      title: doc.title,
      taskId: null,
      taskLabel: null,
      versionOrTime: header.versionNote,
      href: doc.href ?? null,
      statusKey: doc.step ?? null,
      meta: [category, header.generationMethod].filter(Boolean).join(" · ") || null,
      snippet: header.sourceRequirementIds.length
        ? `来源 REQ：${header.sourceRequirementIds.join("、")}`
        : header.upstreamRevision
          ? `上游 revision：${header.upstreamRevision}`
          : null,
    });
  }

  for (const attachment of input.attachments ?? []) {
    const taskId = attachment.taskId ?? null;
    const stageId = attachmentStage(attachment) ?? (taskId ? (taskStage[taskId] ?? null) : null);
    put({
      id: `attachment:${attachment.id}`,
      stageId,
      kind: "attachment",
      title: attachment.filename,
      taskId,
      taskLabel: attachment.taskLabel ?? null,
      versionOrTime: clockOf(attachment.createdAt),
      href: attachment.href ?? null,
      statusKey: attachment.stageKey ?? null,
      meta: "附件",
      snippet: null,
    });
  }

  for (const comment of input.comments ?? []) {
    const classified = classifyComment(comment.content);
    const taskId = comment.taskId ?? null;
    const stageId = classified.stageId ?? (taskId ? (taskStage[taskId] ?? null) : null);
    const text = (comment.content ?? "").replace(/<!--[\s\S]*?-->/g, "").replace(/^\/note\b/, "").trim();
    put({
      id: `comment:${comment.id}`,
      stageId,
      kind: classified.kind,
      title: commentTitle(comment.content ?? ""),
      taskId,
      taskLabel: comment.taskLabel ?? null,
      versionOrTime: clockOf(comment.createdAt),
      href: null,
      statusKey: null,
      meta: classified.meta,
      snippet: text ? cut(firstLine(text)) : null,
    });
  }

  for (const [index, entry] of (input.returns ?? []).entries()) {
    const fromStage = stageOfStatusKey(entry.fromStep);
    const toStage = stageOfStatusKey(entry.toStep);
    const fromTitle = fromStage ? workbenchStageDef(fromStage).title : entry.fromStep;
    const toTitle = toStage ? workbenchStageDef(toStage).title : entry.toStep;
    put({
      id: `return:${index}:${entry.fromStep}:${entry.toStep}`,
      stageId: "release",
      kind: "return",
      title: `打回记录：${fromTitle} → ${toTitle}`,
      taskId: null,
      taskLabel: null,
      versionOrTime: null,
      href: null,
      statusKey: entry.toStep,
      meta: entry.open ? "修改中" : "已完成",
      snippet: null,
    });
  }

  for (const pr of input.linkedMRs ?? []) {
    const taskId = pr.taskId ?? null;
    put({
      id: `mr:${pr.id}`,
      stageId: "release",
      kind: "mr",
      title: `!${pr.number} ${pr.title}`.trim(),
      taskId,
      taskLabel: pr.taskLabel ?? null,
      versionOrTime: clockOf(pr.mergedAt),
      href: pr.href ?? null,
      statusKey: null,
      meta: prStateLabel(pr.state),
      snippet: null,
    });
  }

  const stages: StageArtifactGroup[] = WORKBENCH_STAGES.map((stage) => {
    const artifacts = groups.get(stage.id)!;
    return {
      stage,
      artifacts,
      isEmpty: artifacts.length === 0,
      expected: stage.expected,
    };
  });

  return { stages, unassigned };
}

/** Artifacts of one fixed stage, e.g. for a stage product panel. */
export function artifactsOfStage(
  summary: StageArtifactSummary,
  stageId: WorkbenchStageId,
): StageArtifact[] {
  return summary.stages.find((group) => group.stage.id === stageId)?.artifacts ?? [];
}
