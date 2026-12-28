import type { ContractRecord } from "@multica/custom-omac/model";
import {
  requirementDeliveryEvidence,
} from "../model";
import {
  requirementLifecycleLabel,
  requirementLifecycleState,
  type WorkbenchRequirement,
} from "../workbench-model";
import {
  allKnowledgeEntries,
  isOpenQuestion,
  openQuestions,
  splitIdList,
  type DocsCatalog,
  type DocsKnowledgeEntry,
  type DocsStageDoc,
  type StageDocCategory,
} from "./model";
import { parsePrdSpec } from "./studio-model";
import { materialStatusConfirmed, materialStatusLabel } from "./material-model";

/**
 * MULT-104/MULT-106 pure model for the docs workshop (文档工坊): document
 * templates (P0 communication templates + P1 delivery/training templates),
 * parameter confirmation, bounded context assembly from the project
 * knowledge base and dev-workbench delivery facts, metadata header
 * rendering/parsing, pre-finalize self-check, local deterministic drafts
 * (used when the assistant is unavailable or for tests) and assistant prompt
 * construction.
 *
 * Everything persists through the existing doc API into `03 阶段文档`; the
 * workshop never touches G2–G5 gates or `pipeline:artifact` markers.
 */

export const WORKSHOP_STAGE_ID = "docs.workshop";

export const WORKSHOP_DOC_STATUSES = ["AI 草稿", "待审", "已定稿"] as const;
export type WorkshopDocStatus = (typeof WORKSHOP_DOC_STATUSES)[number];

export const WORKSHOP_SCOPES = ["内部", "对外"] as const;
export type WorkshopScope = (typeof WORKSHOP_SCOPES)[number];

export const WORKSHOP_LENGTHS = ["简短", "中等", "详细"] as const;
export type WorkshopLength = (typeof WORKSHOP_LENGTHS)[number];

export const WORKSHOP_TEMPLATE_KEYS = [
  "progress_report",
  "requirement_confirmation",
  "review_decision",
  "change_notice",
  "solution_report",
  "user_manual",
  "acceptance_checklist",
  "release_announcement",
  "retro_summary",
] as const;
export type WorkshopTemplateKey = (typeof WORKSHOP_TEMPLATE_KEYS)[number];

export const WORKSHOP_P1_TEMPLATE_KEYS = [
  "change_notice",
  "solution_report",
  "user_manual",
  "acceptance_checklist",
  "release_announcement",
] as const;
export type WorkshopP1TemplateKey = (typeof WORKSHOP_P1_TEMPLATE_KEYS)[number];

export function isP1WorkshopTemplate(key: WorkshopTemplateKey): key is WorkshopP1TemplateKey {
  return (WORKSHOP_P1_TEMPLATE_KEYS as readonly string[]).includes(key);
}

export interface WorkshopTemplate {
  key: WorkshopTemplateKey;
  label: string;
  shortLabel: string;
  category: StageDocCategory;
  description: string;
  defaultAudience: string;
  defaultPurpose: string;
  defaultScope: WorkshopScope;
  defaultLength: WorkshopLength;
  outline: readonly string[];
  stageCategories: readonly string[];
  /** Optional knowledge-ID prefixes this template may cite (empty = all). */
  knowledgePrefixes?: readonly string[];
}

export const WORKSHOP_TEMPLATES: readonly WorkshopTemplate[] = [
  {
    key: "progress_report",
    label: "阶段进展周报 / 里程碑汇报",
    shortLabel: "阶段进展周报",
    category: "阶段交流材料",
    description: "面向内部项目组、客户或管理层同步阶段进展、里程碑与风险待确认项。",
    defaultAudience: "内部项目组 / 管理层",
    defaultPurpose: "同步阶段进展与里程碑状态",
    defaultScope: "内部",
    defaultLength: "中等",
    outline: [
      "一、阶段概览",
      "二、里程碑进展",
      "三、关键交付物与依据",
      "四、风险与待确认事项",
      "五、下一步计划",
    ],
    stageCategories: ["阶段交流材料", "PRD", "UED", "契约与决策", "调研成稿", "会议纪要"],
  },
  {
    key: "requirement_confirmation",
    label: "需求确认单 / 范围与排除确认",
    shortLabel: "需求确认单",
    category: "业务沟通材料",
    description: "面向业务或客户确认范围、排除项、关键规则与待确认问题。",
    defaultAudience: "业务方 / 客户",
    defaultPurpose: "确认需求范围与排除项",
    defaultScope: "对外",
    defaultLength: "中等",
    outline: [
      "一、确认范围",
      "二、排除项",
      "三、关键规则与约束",
      "四、待确认问题",
      "五、确认结论",
    ],
    stageCategories: ["PRD", "UED", "契约与决策", "调研成稿", "会议纪要"],
  },
  {
    key: "review_decision",
    label: "评审结论 / 决策记录",
    shortLabel: "评审结论",
    category: "其他",
    description: "记录评审通过或退回、关键决策、待办与责任人以及遗留待确认项。",
    defaultAudience: "评审组 / 项目组",
    defaultPurpose: "记录评审结论与关键决策",
    defaultScope: "内部",
    defaultLength: "简短",
    outline: [
      "一、评审对象与依据",
      "二、评审结论",
      "三、关键决策",
      "四、待办与责任人",
      "五、遗留问题与待确认项",
    ],
    stageCategories: ["契约与决策", "PRD", "UED", "4A 架构", "其他"],
  },
  {
    key: "change_notice",
    label: "变更说明与影响告知",
    shortLabel: "变更说明",
    category: "业务沟通材料",
    description: "面向业务/客户说明新旧版本差异、影响范围、需重新确认事项与生效条件。",
    defaultAudience: "业务方 / 客户",
    defaultPurpose: "说明变更内容与影响范围",
    defaultScope: "对外",
    defaultLength: "中等",
    outline: [
      "一、变更摘要",
      "二、新旧版本差异",
      "三、影响范围",
      "四、需重新确认事项",
      "五、生效条件与时间",
    ],
    stageCategories: ["PRD", "UED", "4A 架构", "契约与决策", "交付与培训", "阶段交流材料", "调研成稿", "会议纪要"],
  },
  {
    key: "solution_report",
    label: "方案汇报材料",
    shortLabel: "方案汇报",
    category: "阶段交流材料",
    description: "面向管理层/客户汇报目标、范围、方案、关键决策与备选、风险与待确认及计划。",
    defaultAudience: "管理层 / 客户",
    defaultPurpose: "汇报方案与关键决策",
    defaultScope: "对外",
    defaultLength: "中等",
    outline: [
      "一、目标与背景",
      "二、方案范围",
      "三、推荐方案",
      "四、关键决策与备选",
      "五、风险与待确认",
      "六、计划与下一步",
    ],
    stageCategories: ["PRD", "UED", "4A 架构", "契约与决策", "阶段交流材料", "业务沟通材料", "其他", "调研成稿", "会议纪要"],
  },
  {
    key: "user_manual",
    label: "用户操作手册 / 培训材料 / FAQ",
    shortLabel: "用户手册 / 培训 FAQ",
    category: "交付与培训",
    description: "面向非技术受众生成操作步骤、角色权限、字段说明、常见问题与异常处理。",
    defaultAudience: "业务用户 / 门店人员",
    defaultPurpose: "指导操作与培训答疑",
    defaultScope: "对外",
    defaultLength: "详细",
    outline: [
      "一、适用角色与权限",
      "二、操作步骤",
      "三、字段与规则说明",
      "四、常见问题（FAQ）",
      "五、异常处理与支持",
    ],
    stageCategories: ["PRD", "UED", "交付与培训", "阶段交流材料", "业务沟通材料", "调研成稿", "会议纪要"],
    knowledgePrefixes: ["BR", "TM", "BP"],
  },
  {
    key: "acceptance_checklist",
    label: "验收清单 / 交付确认单",
    shortLabel: "验收清单 / 交付确认单",
    category: "交付与培训",
    description: "基于 PRD 验收标准矩阵与研发工作台交付证据/发布事实整理业务验收清单与签认项。",
    defaultAudience: "业务验收方 / 交付方",
    defaultPurpose: "组织业务验收与交付签认",
    defaultScope: "内部",
    defaultLength: "中等",
    outline: [
      "一、验收范围与依据",
      "二、需求验收标准清单",
      "三、交付证据与发布事实",
      "四、待确认与未覆盖项",
      "五、验收结论与签认",
    ],
    stageCategories: ["PRD", "UED", "4A 架构", "契约与决策", "交付与培训", "调研成稿", "会议纪要"],
  },
  {
    key: "release_announcement",
    label: "上线 / 交付公告",
    shortLabel: "上线 / 交付公告",
    category: "业务沟通材料",
    description: "基于交付说明、发布记录与需求状态生成对外/对内公告草稿（范围、时间、影响、支持渠道）。",
    defaultAudience: "业务用户 / 客户",
    defaultPurpose: "发布上线或交付公告",
    defaultScope: "对外",
    defaultLength: "简短",
    outline: [
      "一、上线/交付范围",
      "二、时间与生效条件",
      "三、影响说明",
      "四、支持与反馈渠道",
      "五、待确认事项",
    ],
    stageCategories: ["阶段交流材料", "业务沟通材料", "交付与培训", "PRD", "契约与决策", "调研成稿", "会议纪要"],
  },
  {
    key: "retro_summary",
    label: "对外项目总结 / 复盘摘要",
    shortLabel: "对外项目总结",
    category: "业务沟通材料",
    description:
      "基于 04 复盘归档（业务知识归档、工程实践归档）与需求交付结果生成面向客户/管理层的项目总结；只引用归档与交付证据链接/revision，不复制归档。",
    defaultAudience: "客户 / 管理层",
    defaultPurpose: "总结项目目标达成、交付范围、关键变更与遗留建议",
    defaultScope: "对外",
    defaultLength: "中等",
    outline: [
      "一、目标达成",
      "二、范围与交付",
      "三、关键变更",
      "四、遗留问题与建议",
    ],
    stageCategories: ["PRD", "UED", "4A 架构", "契约与决策", "阶段交流材料", "业务沟通材料", "交付与培训", "调研成稿", "会议纪要"],
  },
];

export function workshopTemplate(key: WorkshopTemplateKey): WorkshopTemplate {
  return WORKSHOP_TEMPLATES.find((entry) => entry.key === key) ?? WORKSHOP_TEMPLATES[0]!;
}

/** Recognizes the template implied by a free-form instruction, if any. */
export function inferWorkshopTemplate(instruction: string): WorkshopTemplateKey | null {
  const text = instruction.trim();
  if (!text) return null;
  if (/变更说明|变更告知|影响告知|变更通知|变更影响|版本差异/.test(text)) return "change_notice";
  if (/方案汇报|汇报材料|汇报大纲/.test(text)) return "solution_report";
  if (/用户手册|操作手册|培训材料|培训 FAQ|培训|FAQ|常见问题|使用手册|手册/.test(text)) {
    return "user_manual";
  }
  if (/验收清单|验收确认|交付确认|交付清单|签认|验收/.test(text)) return "acceptance_checklist";
  if (/上线公告|交付公告|上线通知|发布公告|公告/.test(text)) return "release_announcement";
  if (/对外项目总结|复盘摘要|复盘总结|项目总结|对外总结/.test(text)) return "retro_summary";
  if (/周报|进展|里程碑|阶段汇报/.test(text)) return "progress_report";
  if (/确认单|范围|排除项|范围确认/.test(text)) return "requirement_confirmation";
  if (/评审|决策|结论|退回|通过/.test(text)) return "review_decision";
  return null;
}

export interface WorkshopParams {
  audience: string;
  purpose: string;
  scope: WorkshopScope;
  length: WorkshopLength;
  relatedRequirements: string[];
  instruction: string;
  /** Optional scope lines supplied for change notices / solution reports. */
  scopeItems?: string[];
  /** Optional exclusion lines supplied for change notices / solution reports. */
  exclusionItems?: string[];
  /**
   * Explicit material scope for this draft. Empty/undefined keeps the
   * template's default material selection; a non-empty list only uses those
   * project materials (the workshop sends the same ids to the assistant).
   */
  materialIds?: string[];
}

export interface WorkshopMaterialOption {
  id: string;
  title: string;
  status: string;
  confirmed: boolean;
  docId: string | null;
  materialType: string;
  source: string;
  relatedRequirements: readonly string[];
}

export function buildWorkshopMaterialOptions(catalog: DocsCatalog | null): WorkshopMaterialOption[] {
  const options: WorkshopMaterialOption[] = [];
  for (const material of catalog?.materials ?? []) {
    const id = material.materialId.trim();
    if (!id) continue;
    const status = materialStatusLabel(material.status);
    options.push({
      id,
      title: material.name || material.docTitle || id,
      status,
      confirmed: materialStatusConfirmed(status),
      docId: material.docId,
      materialType: material.materialType ?? "",
      source: material.source ?? "",
      relatedRequirements: material.relatedRequirements ?? [],
    });
  }
  return options;
}

export type WorkshopMaterialSelectionMode = "default_all" | "manual";

export interface WorkshopMaterialSelection {
  options: WorkshopMaterialOption[];
  selectedIds: string[];
  /** Compatibility flag: mode === "manual". */
  explicit: boolean;
  mode: WorkshopMaterialSelectionMode;
}

/** Effective selected material ids + option list for the workshop checkbox UI. */
export function resolveWorkshopMaterialSelection(
  catalog: DocsCatalog | null,
  materialIds?: readonly string[],
): WorkshopMaterialSelection {
  const options = buildWorkshopMaterialOptions(catalog);
  const wanted = new Set(
    (materialIds ?? []).map((id) => id.trim().toUpperCase()).filter(Boolean),
  );
  if (wanted.size === 0) {
    return {
      options,
      selectedIds: options.map((option) => option.id),
      explicit: false,
      mode: "default_all",
    };
  }
  const selectedIds = options
    .filter((option) => wanted.has(option.id.toUpperCase()))
    .map((option) => option.id);
  return { options, selectedIds, explicit: true, mode: "manual" };
}

export function defaultWorkshopParams(
  key: WorkshopTemplateKey,
  overrides: Partial<WorkshopParams> = {},
): WorkshopParams {
  const template = workshopTemplate(key);
  return {
    audience: template.defaultAudience,
    purpose: template.defaultPurpose,
    scope: template.defaultScope,
    length: template.defaultLength,
    relatedRequirements: [],
    instruction: "",
    scopeItems: [],
    exclusionItems: [],
    materialIds: [],
    ...overrides,
  };
}

export function validateWorkshopParams(params: WorkshopParams): string[] {
  const problems: string[] = [];
  if (!params.audience.trim()) problems.push("请填写受众。");
  if (!params.purpose.trim()) problems.push("请填写用途。");
  if (!WORKSHOP_SCOPES.includes(params.scope)) problems.push("可见范围需为内部或对外。");
  if (!WORKSHOP_LENGTHS.includes(params.length)) problems.push("篇幅需为简短、中等或详细。");
  return problems;
}

export type WorkshopSourceKind =
  | "knowledge"
  | "open_question"
  | "requirement"
  | "stage_doc"
  | "material"
  | "archive_doc";

export interface WorkshopSource {
  kind: WorkshopSourceKind;
  id: string;
  title: string;
  status: string;
  confirmed: boolean;
  /** Citation token recorded in the metadata header/body (`ID` or `docId@revision`). */
  ref: string;
  docId?: string | null;
  revision?: number | null;
  body?: string;
  /** Structured business-knowledge fields kept for manual/FAQ generation. */
  condition?: string;
  action?: string;
  exception?: string;
  flowSteps?: string;
  flowException?: string;
  /** Material 处理状态 label; pending materials stay 待确认. */
  materialStatus?: string;
}

/** Current and optional previous revision content of a stage doc. */
export interface WorkshopDocSnapshot {
  docId: string;
  title: string;
  category: string;
  revision: number | null;
  content: string;
  previousRevision?: number | null;
  previousContent?: string;
}

export interface WorkshopDocChange {
  docId: string;
  title: string;
  category: string;
  fromRevision: number | null;
  toRevision: number | null;
  addedLines: readonly string[];
  removedLines: readonly string[];
}

export interface WorkshopPrdField {
  name: string;
  control: string;
  validation: string;
  ruleRefs: readonly string[];
}

export interface WorkshopPrdRequirement {
  reqId: string;
  title: string;
  description: string;
  ruleRefs: readonly string[];
  fields: readonly WorkshopPrdField[];
  interactions: readonly string[];
  acceptance: readonly string[];
  sourceRef: string;
}

export interface WorkshopDeliveryEvidence {
  requirementId: string;
  requirementTitle: string;
  contractId: string;
  contractVersion: number;
  taskId: string;
  taskTitle: string;
  criterion: string;
  criterionStatus: string;
  evidenceKind: string;
  evidenceUrl: string;
  evidenceLabel: string;
  ref: string;
}

export interface WorkshopReleaseFact {
  requirementId: string;
  title: string;
  status: string;
  statusKey: string;
  lifecycle: string;
  lifecycleLabel: string;
  released: boolean;
}

export interface WorkshopContext {
  projectName: string;
  template: WorkshopTemplate;
  params: WorkshopParams;
  requirements: WorkshopSource[];
  knowledge: WorkshopSource[];
  openQuestions: WorkshopSource[];
  stageDocs: WorkshopSource[];
  materials: WorkshopSource[];
  /** Archive docs in `04 复盘归档` (cited only; never copied). */
  archiveDocs: WorkshopSource[];
  gaps: string[];
  scopeItems: string[];
  exclusionItems: string[];
  changeDiffs: WorkshopDocChange[];
  prdRequirements: WorkshopPrdRequirement[];
  deliveryEvidence: WorkshopDeliveryEvidence[];
  releaseFacts: WorkshopReleaseFact[];
}

function upperSet(values: readonly string[]): Set<string> {
  return new Set(
    values
      .map((value) => value.trim().toUpperCase())
      .filter((value) => value !== "" && value !== "无"),
  );
}

function matchesRelated(related: readonly string[], wanted: Set<string>): boolean {
  if (wanted.size === 0) return true;
  return related.some((entry) => wanted.has(entry.trim().toUpperCase()));
}

function knowledgeRelevant(entry: DocsKnowledgeEntry, wanted: Set<string>): boolean {
  if (wanted.size === 0) return true;
  if (matchesRelated(entry.relatedRequirements, wanted)) return true;
  const source = entry.source.toUpperCase();
  for (const id of wanted) {
    if (source.includes(id)) return true;
  }
  return false;
}

function stageDocRelevant(doc: DocsStageDoc, wanted: Set<string>): boolean {
  if (wanted.size === 0) return true;
  if (matchesRelated(doc.relatedRequirements, wanted)) return true;
  const title = doc.docTitle.toUpperCase();
  for (const id of wanted) {
    if (title.includes(id)) return true;
  }
  return false;
}

function sourceFromKnowledge(entry: DocsKnowledgeEntry, kind: "knowledge" | "open_question"): WorkshopSource {
  return {
    kind,
    id: entry.id,
    title: entry.title,
    status: entry.status || "待确认",
    confirmed: entry.status === "已确认",
    ref: entry.id,
    body: entry.content,
    ...(entry.condition ? { condition: entry.condition } : {}),
    ...(entry.action ? { action: entry.action } : {}),
    ...(entry.exception ? { exception: entry.exception } : {}),
    ...(entry.flowSteps ? { flowSteps: entry.flowSteps } : {}),
    ...(entry.flowException ? { flowException: entry.flowException } : {}),
  };
}

function cleanTextList(values: readonly string[] | undefined): string[] {
  const result: string[] = [];
  for (const raw of values ?? []) {
    for (const part of raw.split(/\r?\n/)) {
      const value = part.trim().replace(/^[-*+\d.、]\s*/, "");
      if (!value || value === "无" || result.includes(value)) continue;
      result.push(value);
    }
  }
  return result;
}

function knowledgePrefixOf(entry: DocsKnowledgeEntry): string {
  const raw = entry.id.split("-")[0] ?? "";
  return raw.trim().toUpperCase();
}

function snapshotPrdRequirements(
  snapshots: readonly WorkshopDocSnapshot[],
): WorkshopPrdRequirement[] {
  const result: WorkshopPrdRequirement[] = [];
  const seen = new Set<string>();
  for (const snapshot of snapshots) {
    if (snapshot.category !== "PRD" && !/PRD/i.test(snapshot.title)) continue;
    let spec;
    try {
      spec = parsePrdSpec(snapshot.content);
    } catch {
      continue;
    }
    const sourceRef = `${snapshot.docId}@${snapshot.revision ?? 0}`;
    for (const requirement of spec.requirements) {
      const key = `${sourceRef}|${requirement.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({
        reqId: requirement.id,
        title: requirement.title,
        description: requirement.description,
        ruleRefs: [...requirement.ruleRefs],
        fields: requirement.fields.map((field) => ({
          name: field.name,
          control: field.control,
          validation: field.validation,
          ruleRefs: [...field.ruleRefs],
        })),
        interactions: [...requirement.interactions],
        acceptance: [...requirement.acceptance],
        sourceRef,
      });
    }
  }
  return result;
}

function changeDiffsFromSnapshots(
  stageDocs: readonly WorkshopSource[],
  snapshots: readonly WorkshopDocSnapshot[],
): WorkshopDocChange[] {
  const byId = new Map(snapshots.map((snapshot) => [snapshot.docId, snapshot]));
  const result: WorkshopDocChange[] = [];
  for (const source of stageDocs) {
    if (!source.docId) continue;
    const snapshot = byId.get(source.docId);
    if (!snapshot || snapshot.previousContent === undefined) continue;
    if (snapshot.previousRevision !== undefined && snapshot.previousRevision === null) continue;
    const diff = workshopDiffLines(snapshot.previousContent, snapshot.content);
    const addedLines = diff
      .filter((line) => line.kind === "add")
      .map((line) => line.text.trim())
      .filter(Boolean)
      .slice(0, 8);
    const removedLines = diff
      .filter((line) => line.kind === "remove")
      .map((line) => line.text.trim())
      .filter(Boolean)
      .slice(0, 8);
    if (addedLines.length === 0 && removedLines.length === 0) continue;
    result.push({
      docId: source.docId,
      title: snapshot.title || source.title,
      category: source.status || snapshot.category || "其他",
      fromRevision: snapshot.previousRevision ?? null,
      toRevision: snapshot.revision ?? source.revision ?? null,
      addedLines,
      removedLines,
    });
  }
  return result;
}

function deliveryEvidenceFor(
  rows: readonly WorkbenchRequirement[],
  contracts: readonly ContractRecord[],
): WorkshopDeliveryEvidence[] {
  if (contracts.length === 0) return [];
  const result: WorkshopDeliveryEvidence[] = [];
  for (const row of rows) {
    const evidence = requirementDeliveryEvidence(row, contracts);
    for (const item of evidence.items) {
      const contract = contracts.find((entry) => entry.id === item.contractId);
      const task = contract?.tasks.find((entry) => entry.id === item.taskId);
      const criterion = task?.acceptance.find((entry) => entry.text === item.criterion);
      result.push({
        requirementId: row.id,
        requirementTitle: row.title,
        contractId: item.contractId,
        contractVersion: item.contractVersion,
        taskId: item.taskId,
        taskTitle: item.taskTitle,
        criterion: item.criterion,
        criterionStatus: criterion?.status ?? "",
        evidenceKind: item.link.kind,
        evidenceUrl: item.link.url,
        evidenceLabel: item.link.label || item.link.url,
        ref: `${item.contractId}@v${item.contractVersion}`,
      });
      if (result.length >= 40) return result;
    }
  }
  return result;
}

function releaseFactsFor(rows: readonly WorkbenchRequirement[]): WorkshopReleaseFact[] {
  return rows.map((row) => {
    const state = requirementLifecycleState(row);
    const status = row.status || row.statusKey || "未知";
    const released =
      state === "released" || state === "retro_done" || /已发布/.test(status);
    return {
      requirementId: row.id,
      title: row.title,
      status,
      statusKey: row.statusKey ?? "",
      lifecycle: state,
      lifecycleLabel: requirementLifecycleLabel(row),
      released,
    };
  });
}

/**
 * Assembles a bounded context from the project knowledge base and
 * requirement pool for one workshop document. Only template-relevant
 * categories/entries are included; unconfirmed knowledge and open OQs stay
 * flagged as unconfirmed so the body must mark them 待确认.
 */
export function assembleWorkshopContext(input: {
  projectName: string;
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  templateKey: WorkshopTemplateKey;
  params: WorkshopParams;
  /** Dev-workbench contracts used to cite delivery evidence/release facts. */
  contracts?: readonly ContractRecord[];
  /** Current/previous revision contents of stage docs used for diffs/AC. */
  docSnapshots?: readonly WorkshopDocSnapshot[];
  /** Stage docs excluded from the basis (for example the document being updated). */
  excludeStageDocIds?: readonly string[];
}): WorkshopContext {
  const template = workshopTemplate(input.templateKey);
  const wanted = upperSet(input.params.relatedRequirements);
  const gaps: string[] = [];
  const scopeItems = cleanTextList(input.params.scopeItems);
  const exclusionItems = cleanTextList(input.params.exclusionItems);

  const requirementSources: WorkshopSource[] = [];
  const includedRows: WorkbenchRequirement[] = [];
  for (const row of input.requirements) {
    if (wanted.size > 0 && !wanted.has(row.id.toUpperCase())) continue;
    includedRows.push(row);
    requirementSources.push({
      kind: "requirement",
      id: row.id,
      title: row.title,
      status: row.status || row.statusKey || "未知",
      confirmed: true,
      ref: row.id,
    });
    if (requirementSources.length >= 8) break;
  }
  if (wanted.size > 0 && requirementSources.length === 0) {
    gaps.push(`关联需求未找到：${input.params.relatedRequirements.join("、")}`);
  }
  if (requirementSources.length === 0) {
    gaps.push("项目暂无关联需求状态可引用");
  }

  const entries = allKnowledgeEntries(input.catalog).filter((entry) => entry.status !== "已废弃");
  const prefixes = template.knowledgePrefixes;
  const nonOq = entries
    .filter(
      (entry) =>
        !isOpenQuestion(entry) &&
        knowledgeRelevant(entry, wanted) &&
        (!prefixes || prefixes.includes(knowledgePrefixOf(entry))),
    )
    .sort((left, right) => {
      const leftConfirmed = left.status === "已确认" ? 0 : 1;
      const rightConfirmed = right.status === "已确认" ? 0 : 1;
      if (leftConfirmed !== rightConfirmed) return leftConfirmed - rightConfirmed;
      return left.id.localeCompare(right.id);
    })
    .slice(0, 12);
  const knowledge = nonOq.map((entry) => sourceFromKnowledge(entry, "knowledge"));

  const oqEntries = openQuestions(input.catalog)
    .filter((entry) => knowledgeRelevant(entry, wanted))
    .slice(0, 8);
  const oqSources = oqEntries.map((entry) => sourceFromKnowledge(entry, "open_question"));

  const stageDocs = input.catalog
    ? [...input.catalog.stageDocs]
        .filter((doc) => template.stageCategories.includes(doc.category))
        .filter((doc) => stageDocRelevant(doc, wanted))
        .filter(
          (doc) =>
            !doc.docId ||
            !(input.excludeStageDocIds ?? []).includes(doc.docId),
        )
        .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0))
        .slice(0, 10)
        .map<WorkshopSource>((doc) => ({
          kind: "stage_doc",
          id: doc.docId ?? doc.docTitle,
          title: doc.docTitle,
          status: doc.category || "其他",
          confirmed: true,
          ref: doc.docId ? `${doc.docId}@${doc.revision ?? 0}` : doc.docTitle,
          docId: doc.docId,
          revision: doc.revision,
        }))
    : [];

  const materialIds = new Set<string>();
  for (const entry of [...nonOq, ...oqEntries]) {
    for (const id of entry.sourceMaterialIds) materialIds.add(id.trim().toUpperCase());
  }
  const selectedMaterialIds = new Set(
    (input.params.materialIds ?? []).map((id) => id.trim().toUpperCase()).filter(Boolean),
  );
  const materials: WorkshopSource[] = (input.catalog?.materials ?? [])
    .filter((material) => {
      if (selectedMaterialIds.size > 0) {
        return selectedMaterialIds.has(material.materialId.trim().toUpperCase());
      }
      return (
        wanted.size === 0 ||
        materialIds.size === 0 ||
        materialIds.has(material.materialId.trim().toUpperCase())
      );
    })
    .slice(0, selectedMaterialIds.size > 6 ? selectedMaterialIds.size : 6)
    .map((material) => {
      const status = materialStatusLabel(material.status);
      const confirmed = materialStatusConfirmed(status);
      return {
        kind: "material" as const,
        id: material.materialId || material.docId || material.name,
        title: material.name || material.docTitle,
        status: material.docTitle || "原始素材",
        confirmed,
        materialStatus: status,
        ref: material.materialId || material.docId || material.name,
      };
    });

  const snapshots = input.docSnapshots ?? [];
  const includedDocIds = new Set(stageDocs.map((source) => source.docId).filter(Boolean));
  const relevantSnapshots = snapshots.filter(
    (snapshot) => includedDocIds.size === 0 || includedDocIds.has(snapshot.docId),
  );
  const changeDiffs =
    template.key === "change_notice"
      ? changeDiffsFromSnapshots(stageDocs, relevantSnapshots)
      : [];
  const prdRequirements = templateRequiresPrdDetails(template.key)
    ? snapshotPrdRequirements(relevantSnapshots)
    : [];
  const deliveryEvidence =
    template.key === "acceptance_checklist"
      ? deliveryEvidenceFor(includedRows, input.contracts ?? [])
      : [];
  const releaseFacts =
    template.key === "change_notice" ||
    template.key === "acceptance_checklist" ||
    template.key === "release_announcement" ||
    template.key === "retro_summary"
      ? releaseFactsFor(includedRows)
      : [];
  const archiveDocs: WorkshopSource[] =
    template.key === "retro_summary"
      ? (input.catalog?.archiveDocs ?? []).slice(0, 4).map<WorkshopSource>((doc) => ({
          kind: "archive_doc",
          id: doc.id,
          title: doc.title,
          status: "04 复盘归档",
          confirmed: true,
          ref: `${doc.id}@${doc.revision ?? 0}`,
          docId: doc.id,
          revision: doc.revision,
        }))
      : [];

  if (knowledge.length === 0 && oqSources.length === 0) {
    gaps.push("项目知识库缺少可引用的知识条目与 OQ");
  }
  if (stageDocs.length === 0) {
    gaps.push("未找到相关阶段文档（PRD/UED/契约等）");
  }
  if (template.key === "change_notice") {
    if (stageDocs.length > 0 && changeDiffs.length === 0) {
      gaps.push("未获取到新旧 revision 差异（缺少历史版本内容），请人工补充差异并标注待确认");
    }
    if (scopeItems.length === 0) gaps.push("未填写变更范围（待补充）");
    if (exclusionItems.length === 0) gaps.push("未填写排除项（待补充）");
  }
  if (template.key === "user_manual") {
    if (prdRequirements.length === 0) {
      gaps.push("缺少 PRD 文档内容，无法按 REQ/规则逐条追溯操作步骤");
    }
    if (knowledge.length === 0) gaps.push("缺少可引用的 BR/TM/BP 业务知识条目");
  }
  if (template.key === "acceptance_checklist") {
    if (prdRequirements.length === 0) {
      gaps.push("缺少 PRD 验收标准矩阵（需读取 PRD 文档内容）");
    }
    if (deliveryEvidence.length === 0) {
      gaps.push("研发工作台暂无可引用的交付证据（不编造证据）");
    }
    if (releaseFacts.length === 0) gaps.push("未找到关联需求状态与发布事实");
  }
  if (template.key === "release_announcement") {
    if (!releaseFacts.some((fact) => fact.released)) {
      gaps.push("尚未检测到已发布需求事实（上线时间与范围待确认）");
    }
  }
  if (template.key === "retro_summary") {
    if (archiveDocs.length === 0) {
      gaps.push("04 复盘归档 中暂无归档文档可引用（只引用不复制归档，请先完成研发工作台归档）");
    }
    if (releaseFacts.length === 0) gaps.push("未找到关联需求交付/发布结果可引用");
  }

  return {
    projectName: input.projectName,
    template,
    params: input.params,
    requirements: requirementSources,
    knowledge,
    openQuestions: oqSources,
    stageDocs,
    materials,
    archiveDocs,
    gaps,
    scopeItems,
    exclusionItems,
    changeDiffs,
    prdRequirements,
    deliveryEvidence,
    releaseFacts,
  };
}

export function workshopContextSources(context: WorkshopContext): WorkshopSource[] {
  return [
    ...context.knowledge,
    ...context.openQuestions,
    ...context.requirements,
    ...context.stageDocs,
    ...context.materials,
    ...context.archiveDocs,
  ];
}

export function workshopPendingSources(context: WorkshopContext): WorkshopSource[] {
  return [...context.knowledge, ...context.openQuestions].filter((source) => !source.confirmed);
}

function splitRefList(value: string): string[] {
  return splitIdList(value).filter((entry) => entry !== "无");
}

/** Status snapshots contain spaces (`REQ-1=PRD 定稿`), so only split on list separators. */
function splitSnapshotList(value: string): string[] {
  return value
    .split(/[、；;]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "" && entry !== "无");
}

function joinRefList(values: readonly string[]): string {
  const cleaned = values.map((value) => value.trim()).filter(Boolean);
  return cleaned.length > 0 ? [...new Set(cleaned)].join("、") : "无";
}

export interface WorkshopDocMeta {
  project: string;
  relatedRequirements: string[];
  category: string;
  versionNote: string;
  sourceKnowledgeIds: string[];
  template: string;
  audience: string;
  purpose: string;
  scope: string;
  status: WorkshopDocStatus;
  basisMaterials: string[];
  basisStageDocs: string[];
  basisArchiveDocs?: string[];
  requirementStatuses?: string[];
  variantLabel?: string;
  sourceMaster?: string;
  redactionAck?: boolean;
  draftRhythm?: string;
  generationMethod: string;
  body: string;
}

function parseHeaderFields(header: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const rawLine of header.replace(/\r\n?/g, "\n").split("\n")) {
    const match = /^\s*-\s*([^：:]+?)\s*[：:]\s*(.*)$/.exec(rawLine);
    if (!match) continue;
    const key = match[1]!.trim();
    const value = match[2]!.trim();
    if (key && fields[key] === undefined) fields[key] = value;
  }
  return fields;
}

function fieldOf(fields: Record<string, string>, ...names: string[]): string {
  for (const name of names) {
    const value = fields[name];
    if (value !== undefined && value.trim() !== "") return value.trim();
  }
  return "";
}

function normalizeStatus(value: string): WorkshopDocStatus | null {
  for (const status of WORKSHOP_DOC_STATUSES) {
    if (value === status || value.startsWith(`${status} `) || value.startsWith(`${status}·`)) {
      return status;
    }
  }
  return null;
}

export function workshopDocBody(content: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^##\s+正文\s*$/m.exec(normalized);
  if (!match || match.index === undefined) return normalized.trim();
  return normalized.slice(match.index + match[0].length).trim();
}

export function parseWorkshopDocMeta(content: string): WorkshopDocMeta {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^##\s+正文\s*$/m.exec(normalized);
  const header = match && match.index !== undefined ? normalized.slice(0, match.index) : normalized;
  const fields = parseHeaderFields(header);
  const versionNote = fieldOf(fields, "状态/版本说明", "版本", "版本说明");
  const explicitStatus = normalizeStatus(fieldOf(fields, "文档状态"));
  const status = explicitStatus ?? normalizeStatus(versionNote) ?? "AI 草稿";
  const scopeRaw = fieldOf(fields, "可见范围", "范围");
  const scope = scopeRaw.includes("对外") ? "对外" : scopeRaw || "内部";
  return {
    project: fieldOf(fields, "项目"),
    relatedRequirements: splitRefList(fieldOf(fields, "关联需求")),
    category: fieldOf(fields, "文档类型") || "其他",
    versionNote,
    sourceKnowledgeIds: splitRefList(fieldOf(fields, "来源知识条目")),
    template: fieldOf(fields, "文档模板"),
    audience: fieldOf(fields, "受众"),
    purpose: fieldOf(fields, "用途"),
    scope,
    status,
    basisMaterials: splitRefList(fieldOf(fields, "依据素材")),
    basisStageDocs: splitRefList(fieldOf(fields, "依据阶段文档")),
    basisArchiveDocs: splitRefList(fieldOf(fields, "依据归档")),
    requirementStatuses: splitSnapshotList(fieldOf(fields, "需求状态快照")),
    variantLabel: fieldOf(fields, "变体类型"),
    sourceMaster: fieldOf(fields, "来源母版"),
    redactionAck: fieldOf(fields, "脱敏确认").includes("已确认"),
    draftRhythm: fieldOf(fields, "起草节奏"),
    generationMethod: fieldOf(fields, "生成方式"),
    body: workshopDocBody(normalized),
  };
}

export function buildWorkshopDocContent(input: {
  projectName: string;
  template: WorkshopTemplate;
  params: WorkshopParams;
  context: WorkshopContext;
  body: string;
  status: WorkshopDocStatus;
  /** Multi-version metadata (MULT-107): variant label and source master ref. */
  variantLabel?: string;
  sourceMaster?: string;
  redactionAck?: boolean;
  /** Overrides the default generation method text (auto-draft/variant). */
  generationMethod?: string;
  /** Rhythm note for auto-drafted documents. */
  draftRhythm?: string;
}): string {
  const related =
    input.params.relatedRequirements.length > 0
      ? input.params.relatedRequirements
      : input.context.requirements.map((source) => source.id);
  const sourceKnowledgeIds = [
    ...input.context.knowledge.map((source) => source.id),
    ...input.context.openQuestions.map((source) => source.id),
  ];
  const basisMaterials = input.context.materials.map((source) => source.id);
  const basisStageDocs = input.context.stageDocs.map((source) => source.ref);
  const basisArchiveDocs = input.context.archiveDocs.map((source) => source.ref);
  const requirementStatuses = input.context.requirements.map(
    (source) => `${source.id}=${source.status}`,
  );
  const lines = [
    `- 项目：${input.projectName.trim()}`,
    `- 关联需求：${joinRefList(related)}`,
    `- 文档类型：${input.template.category}`,
    `- 状态/版本说明：${input.status} · v1`,
    `- 来源知识条目：${joinRefList(sourceKnowledgeIds)}`,
    `- 文档模板：${input.template.label}`,
    `- 受众：${input.params.audience.trim()}`,
    `- 用途：${input.params.purpose.trim()}`,
    `- 可见范围：${input.params.scope}`,
    `- 文档状态：${input.status}`,
    `- 依据素材：${joinRefList(basisMaterials)}`,
    `- 依据阶段文档：${joinRefList(basisStageDocs)}`,
    ...(basisArchiveDocs.length > 0
      ? [`- 依据归档：${joinRefList(basisArchiveDocs)}`]
      : []),
    ...(requirementStatuses.length > 0
      ? [`- 需求状态快照：${joinRefList(requirementStatuses)}`]
      : []),
    ...(input.context.changeDiffs.length > 0
      ? [
          `- 变更差异：${input.context.changeDiffs
            .map(
              (diff) =>
                `${diff.docId}@${diff.fromRevision ?? 0}→${diff.toRevision ?? 0}`,
            )
            .join("、")}`,
        ]
      : []),
    ...(input.variantLabel
      ? [
          `- 变体类型：${input.variantLabel}`,
          `- 来源母版：${input.sourceMaster || "无"}`,
          `- 脱敏确认：${input.redactionAck ? "已确认" : "未确认"}`,
        ]
      : []),
    ...(input.draftRhythm ? [`- 起草节奏：${input.draftRhythm}`] : []),
    `- 生成方式：${input.generationMethod ?? "AI 对话生成"}`,
    "",
    "## 正文",
    "",
    input.body.trim() || "<!-- 填写文档正文 -->",
    "",
  ];
  return lines.join("\n");
}

function replaceHeaderField(content: string, field: string, value: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const prefix = new RegExp(`^\\s*-\\s*${field}\\s*[：:]`);
  const index = lines.findIndex((line) => prefix.test(line));
  const nextLine = `- ${field}：${value}`;
  if (index >= 0) {
    lines[index] = nextLine;
    return lines.join("\n");
  }
  return `${nextLine}\n${normalized}`;
}

/** Moves a workshop document's status while keeping the body and other fields intact. */
export function setWorkshopDocStatus(content: string, status: WorkshopDocStatus): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const meta = parseWorkshopDocMeta(normalized);
  const rest = meta.versionNote.replace(/^(AI 草稿|待审|已定稿)\s*(?:·\s*)?/, "").trim();
  const nextVersion = rest ? `${status} · ${rest}` : `${status} · v1`;
  let next = replaceHeaderField(normalized, "状态/版本说明", nextVersion);
  next = replaceHeaderField(next, "文档状态", status);
  return next;
}

/** Replaces only the body under `## 正文`, preserving the metadata header. */
export function replaceWorkshopDocBody(content: string, body: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^##\s+正文\s*$/m.exec(normalized);
  const trimmed = body.trim() || "<!-- 填写文档正文 -->";
  if (!match || match.index === undefined) {
    return `${normalized.trimEnd()}\n\n## 正文\n\n${trimmed}\n`;
  }
  const header = normalized.slice(0, match.index + match[0].length).trimEnd();
  return `${header}\n\n${trimmed}\n`;
}

export function workshopDocTitle(template: WorkshopTemplate, projectName: string): string {
  return `${template.shortLabel} - ${projectName.trim() || "项目"}`;
}

export interface WorkshopDiffLine {
  kind: "same" | "add" | "remove";
  text: string;
}

/** Line-level LCS diff between two document contents. */
export function workshopDiffLines(previous: string, next: string): WorkshopDiffLine[] {
  const left = previous.replace(/\r\n?/g, "\n").split("\n");
  const right = next.replace(/\r\n?/g, "\n").split("\n");
  const rows = left.length;
  const cols = right.length;
  const table: number[][] = Array.from({ length: rows + 1 }, () => new Array<number>(cols + 1).fill(0));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      table[i]![j] =
        left[i] === right[j]
          ? table[i + 1]![j + 1]! + 1
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const result: WorkshopDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (left[i] === right[j]) {
      result.push({ kind: "same", text: left[i]! });
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      result.push({ kind: "remove", text: left[i]! });
      i += 1;
    } else {
      result.push({ kind: "add", text: right[j]! });
      j += 1;
    }
  }
  while (i < rows) {
    result.push({ kind: "remove", text: left[i]! });
    i += 1;
  }
  while (j < cols) {
    result.push({ kind: "add", text: right[j]! });
    j += 1;
  }
  return result;
}

function sourceBullet(source: WorkshopSource): string {
  const suffix = source.confirmed ? "" : "，待确认";
  return `- ${source.id} ${source.title}${source.body ? `：${source.body}` : ""}（来源：${source.ref}${suffix}）`;
}

function citeSource(source: WorkshopSource): string {
  return source.confirmed ? `（来源：${source.ref}）` : `（来源：${source.ref}，待确认）`;
}

function firstCitation(context: WorkshopContext): string {
  const candidate =
    context.knowledge[0] ??
    context.openQuestions[0] ??
    context.requirements[0] ??
    context.stageDocs[0] ??
    context.materials[0] ??
    null;
  if (!candidate) return "（待补充：请补充可引用依据）";
  return citeSource(candidate);
}

export function buildLocalWorkshopOutline(context: WorkshopContext): string {
  const template = context.template;
  const lines = [
    `# ${template.label}`,
    `- 受众：${context.params.audience}`,
    `- 用途：${context.params.purpose}`,
    `- 可见范围：${context.params.scope}`,
    `- 篇幅：${context.params.length}`,
    "",
  ];
  template.outline.forEach((heading, index) => {
    lines.push(`${index + 1}. ${heading}`);
  });
  return lines.join("\n");
}

interface P1BodyParts {
  knowledgeLines: string[];
  pendingLines: string[];
  requirementLines: string[];
  stageDocLines: string[];
  materialLines: string[];
  fallbackCite: string;
}

function manualKnowledgeLine(source: WorkshopSource): string {
  const details = [
    source.body,
    source.condition ? `条件：${source.condition}` : "",
    source.action ? `动作：${source.action}` : "",
    source.exception ? `例外：${source.exception}` : "",
    source.flowSteps ? `步骤：${source.flowSteps}` : "",
    source.flowException ? `异常分支：${source.flowException}` : "",
  ]
    .filter(Boolean)
    .join("；");
  const suffix = source.confirmed ? "" : "，待确认";
  return `- ${source.id} ${source.title}：${details || "待补充"}（来源：${source.ref}${suffix}）`;
}

function p1SectionLines(
  templateKey: WorkshopTemplateKey,
  heading: string,
  context: WorkshopContext,
  parts: P1BodyParts,
): string[] | null {
  const confirmedKnowledge = context.knowledge.filter((source) => source.confirmed);
  const manualKnowledgeLines = context.knowledge.map(manualKnowledgeLine);

  if (templateKey === "change_notice") {
    if (heading.includes("变更摘要")) {
      const lines = [
        `- 项目：${context.projectName}`,
        `- 范围：${context.scopeItems.length > 0 ? context.scopeItems.join("；") : "待补充"}`,
        `- 排除项：${context.exclusionItems.length > 0 ? context.exclusionItems.join("；") : "待补充"}`,
        `- 变更文档：${
          context.changeDiffs.length > 0
            ? context.changeDiffs
                .map((diff) => `${diff.docId}@${diff.fromRevision ?? "?"} → ${diff.toRevision ?? "?"}`)
                .join("、")
            : "待补充（未获取到新旧 revision 差异）"
        }`,
        ...parts.requirementLines,
        ...parts.stageDocLines,
      ];
      if (lines.length <= 5) lines.push(`- 依据：${parts.fallbackCite}`);
      return lines;
    }
    if (heading.includes("新旧版本差异") || heading.includes("版本差异")) {
      if (context.changeDiffs.length === 0) {
        return [
          "- （待补充：缺少历史版本内容，无法比较新旧 revision 差异；请人工核对并标注待确认）",
          `- 依据：${parts.fallbackCite}`,
        ];
      }
      const lines: string[] = [];
      for (const diff of context.changeDiffs) {
        lines.push(
          `- ${diff.title}（${diff.docId}：revision ${diff.fromRevision ?? "?"} → ${diff.toRevision ?? "?"}）（依据：${diff.docId}@${diff.toRevision ?? 0}）`,
        );
        for (const added of diff.addedLines.slice(0, 4)) {
          lines.push(`  - 新增：${added}（依据：${diff.docId}@${diff.toRevision ?? 0}）`);
        }
        for (const removed of diff.removedLines.slice(0, 4)) {
          lines.push(`  - 移除：${removed}（依据：${diff.docId}@${diff.fromRevision ?? 0}）`);
        }
      }
      return lines;
    }
    if (heading.includes("影响范围")) {
      const lines = [...parts.knowledgeLines, ...parts.requirementLines];
      if (lines.length === 0) lines.push("- （待补充：受影响知识/规则与需求范围）");
      lines.push(`- 依据：${parts.fallbackCite}`);
      return lines;
    }
    if (heading.includes("需重新确认") || heading.includes("重新确认")) {
      const lines = [...parts.pendingLines];
      for (const diff of context.changeDiffs) {
        lines.push(
          `- 需复核：${diff.title}（依据：${diff.docId}@${diff.toRevision ?? 0}，待确认）`,
        );
      }
      if (lines.length === 0) lines.push("- 暂无待确认项");
      return lines;
    }
    if (heading.includes("生效条件")) {
      const lines = [
        "- 生效条件：（待补充：以发布确认与需求状态为准）",
        "- 生效时间：（待补充：缺少发布记录，不编造日期）",
      ];
      for (const fact of context.releaseFacts) {
        lines.push(
          `- ${fact.requirementId} ${fact.title}：${fact.status}${fact.released ? "（已发布）" : "（未发布）"}（来源：${fact.requirementId}）`,
        );
      }
      return lines;
    }
  }

  if (templateKey === "solution_report") {
    const external = context.params.scope === "对外";
    const reportKnowledgeLines = external
      ? confirmedKnowledge.map(sourceBullet)
      : parts.knowledgeLines;
    if (heading.includes("目标与背景")) {
      const lines = [
        `- 项目：${context.projectName}`,
        `- 目标：${context.params.purpose}`,
        ...parts.requirementLines,
        ...reportKnowledgeLines,
      ];
      if (lines.length <= 2) lines.push(`- 依据：${parts.fallbackCite}`);
      return lines;
    }
    if (heading.includes("方案范围")) {
      return [
        `- 范围：${context.scopeItems.length > 0 ? context.scopeItems.join("；") : "待补充"}`,
        `- 排除项：${context.exclusionItems.length > 0 ? context.exclusionItems.join("；") : "待补充"}`,
        ...parts.requirementLines,
        ...parts.stageDocLines,
      ];
    }
    if (heading.includes("推荐方案")) {
      const lines = [...parts.stageDocLines, ...reportKnowledgeLines];
      for (const requirement of context.prdRequirements.slice(0, 6)) {
        lines.push(
          `- 方案要点：${requirement.reqId} ${requirement.title}：${requirement.description || "待补充"}（需求：${requirement.reqId}；来源：${requirement.sourceRef}）`,
        );
      }
      if (lines.length === 0) lines.push(`- （待补充：推荐方案与依据）${parts.fallbackCite}`);
      return lines;
    }
    if (heading.includes("关键决策")) {
      const decisionDocs = context.stageDocs.filter(
        (source) => source.status === "契约与决策" || source.status === "4A 架构",
      );
      const lines = decisionDocs.map(
        (source) => `- 决策/架构依据：${source.title}（依据：${source.ref}）`,
      );
      lines.push("- 备选方案：（待补充：需业务/研发确认，不编造）");
      if (lines.length === 1) lines.push(`- 依据：${parts.fallbackCite}`);
      return lines;
    }
    if (heading.includes("风险") || heading.includes("待确认")) {
      if (external) {
        return [
          `- 对外版提示：不展开内部未决项与内部追踪号；待确认事项 ${parts.pendingLines.length} 项需内部确认后再披露（待确认）`,
          "- 风险影响与应对：（待确认：由项目组内部确认后补充）",
        ];
      }
      const lines = [...parts.pendingLines];
      if (lines.length === 0) lines.push("- 暂无待确认项");
      lines.push("- （待补充：风险影响、应对措施与责任人）");
      return lines;
    }
    if (heading.includes("计划")) {
      return ["- （待补充：里程碑计划、负责人与时间点；不编造日期）"];
    }
  }

  if (templateKey === "user_manual") {
    if (heading.includes("适用角色") || heading.includes("角色与权限")) {
      const lines = [...manualKnowledgeLines];
      if (lines.length === 0) {
        lines.push("- （待补充：角色、权限与术语说明；缺少 BR/TM/BP 知识条目）");
      }
      lines.push(`- 依据：${parts.fallbackCite}`);
      return lines;
    }
    if (heading.includes("操作步骤")) {
      const lines: string[] = [];
      if (context.prdRequirements.length === 0) {
        lines.push("- （待补充：PRD 尚未定义 REQ/操作步骤，不得编造未定义行为）");
        lines.push(...parts.requirementLines);
      }
      for (const requirement of context.prdRequirements.slice(0, 8)) {
        lines.push(
          `- 步骤：${requirement.title}（需求：${requirement.reqId}；来源：${requirement.sourceRef}）`,
        );
        if (requirement.description.trim()) {
          lines.push(
            `  - 说明：${requirement.description.trim()}（需求：${requirement.reqId}；来源：${requirement.sourceRef}）`,
          );
        }
        for (const field of requirement.fields.slice(0, 6)) {
          const rules = field.ruleRefs.length > 0 ? `；规则：${field.ruleRefs.join("、")}` : "";
          lines.push(
            `  - 字段「${field.name || "待补充"}」：${field.control || "待补充"}，校验：${field.validation || "待补充"}${rules}（需求：${requirement.reqId}；来源：${requirement.sourceRef}）`,
          );
        }
        for (const interaction of requirement.interactions.slice(0, 4)) {
          lines.push(
            `  - 交互：${interaction}（需求：${requirement.reqId}；来源：${requirement.sourceRef}）`,
          );
        }
      }
      const uedDocs = context.stageDocs.filter((source) => source.status === "UED");
      lines.push(
        uedDocs.length > 0
          ? `- UED 交互依据：${uedDocs.map((source) => `${source.title}（依据：${source.ref}）`).join("；")}`
          : "- UED 交互依据：（待补充：未找到 UED 交互稿）",
      );
      if (lines.length <= 1) lines.push(`- 依据：${parts.fallbackCite}`);
      return lines;
    }
    if (heading.includes("字段") || heading.includes("规则说明")) {
      const lines = [...manualKnowledgeLines];
      for (const requirement of context.prdRequirements.slice(0, 6)) {
        for (const field of requirement.fields.slice(0, 4)) {
          const rules = field.ruleRefs.length > 0 ? `；规则：${field.ruleRefs.join("、")}` : "";
          lines.push(
            `- ${requirement.reqId} 字段「${field.name || "待补充"}」：${field.validation || "待补充"}${rules}（需求：${requirement.reqId}；来源：${requirement.sourceRef}）`,
          );
        }
      }
      if (lines.length === 0) lines.push(`- （待补充：字段与规则说明）${parts.fallbackCite}`);
      return lines;
    }
    if (heading.includes("FAQ") || heading.includes("常见问题")) {
      const lines = [...parts.pendingLines];
      if (lines.length === 0) lines.push("- 暂无待确认 FAQ；未定义行为请标注待确认。");
      lines.push("- （待补充：常见操作问题与标准答复，不得编造未定义行为）");
      return lines;
    }
    if (heading.includes("异常处理") || heading.includes("异常") || heading.includes("支持")) {
      const lines: string[] = [];
      for (const source of context.knowledge) {
        const exception = [source.exception, source.flowException].filter(Boolean).join("；");
        if (!exception) continue;
        lines.push(
          `- ${source.id} ${source.title}：${exception}（来源：${source.ref}${source.confirmed ? "" : "，待确认"}）`,
        );
      }
      if (lines.length === 0) {
        lines.push("- （待补充：异常处理分支与支持渠道；PRD/UED 未定义行为不得编造）");
      }
      lines.push("- 支持渠道：（待补充）");
      return lines;
    }
  }

  if (templateKey === "acceptance_checklist") {
    if (heading.includes("验收范围") || heading.includes("验收依据")) {
      const lines = [
        ...parts.requirementLines,
        ...parts.stageDocLines,
      ];
      if (lines.length === 0) lines.push(`- （待补充：验收范围与依据）${parts.fallbackCite}`);
      return lines;
    }
    if (heading.includes("验收标准清单") || heading.includes("需求验收标准")) {
      const lines: string[] = [];
      if (context.prdRequirements.length === 0) {
        lines.push("- （待补充：缺少 PRD 验收标准矩阵，无法生成逐条验收清单）");
      }
      for (const requirement of context.prdRequirements.slice(0, 8)) {
        lines.push(
          `- ${requirement.reqId} ${requirement.title}（来源：${requirement.sourceRef}）`,
        );
        if (requirement.acceptance.length === 0) {
          lines.push(
            `  - 验收标准：（待补充：PRD 未定义可验证验收标准；待确认）（需求：${requirement.reqId}；来源：${requirement.sourceRef}）`,
          );
        }
        for (const criterion of requirement.acceptance.slice(0, 6)) {
          lines.push(
            `  - 验收标准：${criterion}（需求：${requirement.reqId}；来源：${requirement.sourceRef}）`,
          );
        }
      }
      if (lines.length === 0) lines.push(`- 依据：${parts.fallbackCite}`);
      return lines;
    }
    if (heading.includes("交付证据") || heading.includes("发布事实")) {
      const lines: string[] = [];
      for (const evidence of context.deliveryEvidence.slice(0, 20)) {
        lines.push(
          `- ${evidence.requirementId} ${evidence.criterion}：${evidence.evidenceLabel}（${evidence.evidenceKind}）${evidence.evidenceUrl}（依据：${evidence.ref}；需求：${evidence.requirementId}）`,
        );
      }
      if (context.deliveryEvidence.length === 0) {
        lines.push("- 暂无交付证据记录（研发工作台未提供或尚未关联蓝图），不得编造证据。");
      }
      for (const fact of context.releaseFacts) {
        lines.push(
          `- ${fact.requirementId} ${fact.title}：状态 ${fact.status}（${fact.lifecycleLabel}）${fact.released ? "，已发布" : "，未发布"}（来源：${fact.requirementId}）`,
        );
      }
      if (context.releaseFacts.length === 0) {
        lines.push("- 发布事实：（待补充：缺少需求状态与发布记录）");
      }
      return lines;
    }
    if (heading.includes("待确认") || heading.includes("未覆盖")) {
      const lines = [...parts.pendingLines];
      if (lines.length === 0) lines.push("- 暂无待确认项");
      lines.push(
        "- 未覆盖/待核对：验收标准与交付证据的逐条对应需人工核对（待确认）；未提供证据的验收项不得视为通过。",
      );
      return lines;
    }
    if (heading.includes("验收结论") || heading.includes("签认")) {
      return [
        "- 验收结论：（待确认：由业务验收人填写）",
        "- 验收人 / 日期：（待确认）",
        "- 交付签认：（待确认）",
      ];
    }
  }

  if (templateKey === "release_announcement") {
    const external = context.params.scope === "对外";
    if (heading.includes("上线") || heading.includes("交付范围") || heading.includes("范围")) {
      const lines = [...parts.requirementLines, ...parts.stageDocLines];
      for (const fact of context.releaseFacts) {
        lines.push(
          `- ${fact.requirementId} ${fact.title}：${fact.status}${fact.released ? "（已发布）" : "（未发布）"}（来源：${fact.requirementId}）`,
        );
      }
      if (lines.length === 0) lines.push(`- （待补充：上线/交付范围）${parts.fallbackCite}`);
      return lines;
    }
    if (heading.includes("时间") || heading.includes("生效条件")) {
      const lines = [
        "- 上线/交付时间：（待补充：缺少发布记录，不编造日期）",
        "- 生效条件：（待确认）",
      ];
      for (const fact of context.releaseFacts.filter((item) => item.released)) {
        lines.push(`- 已发布事实：${fact.requirementId} ${fact.title}（来源：${fact.requirementId}）`);
      }
      return lines;
    }
    if (heading.includes("影响说明") || heading.includes("影响")) {
      if (external) {
        const lines = [
          ...confirmedKnowledge.map(sourceBullet),
          `- 待确认影响：${context.openQuestions.length} 项未决 OQ 与未确认知识不对外展开（待确认）`,
        ];
        if (lines.length === 1) lines.push(`- 依据：${parts.fallbackCite}`);
        return lines;
      }
      const lines = [...parts.knowledgeLines, ...parts.pendingLines];
      if (lines.length === 0) lines.push(`- 影响说明：（待补充）${parts.fallbackCite}`);
      return lines;
    }
    if (heading.includes("支持") || heading.includes("反馈渠道")) {
      return ["- 支持渠道：（待补充：联系人/工单入口/帮助中心）"];
    }
    if (heading.includes("待确认")) {
      const lines = external ? [] : [...parts.pendingLines];
      if (external && parts.pendingLines.length > 0) {
        lines.push(`- 待确认事项：${parts.pendingLines.length} 项内部未决项不对外展开（待确认）`);
      }
      lines.push("- 待确认：公告发布时间、影响范围与支持渠道。");
      return lines;
    }
  }

  if (templateKey === "retro_summary") {
    const archiveLines = context.archiveDocs.map(
      (source) => `- ${source.title}（依据：${source.ref}）`,
    );
    const archiveCite =
      context.archiveDocs.length > 0
        ? `- 复盘归档依据：${context.archiveDocs.map((source) => source.ref).join("、")}`
        : "- 复盘归档依据：（待补充：04 复盘归档 中暂无归档文档可引用）";
    if (heading.includes("目标达成") || heading.includes("目标")) {
      const lines = [
        `- 项目：${context.projectName}`,
        `- 目标：${context.params.purpose}`,
        ...parts.requirementLines,
      ];
      for (const fact of context.releaseFacts) {
        lines.push(
          `- ${fact.requirementId} ${fact.title}：${fact.status}${fact.released ? "（已发布）" : "（未发布）"}（来源：${fact.requirementId}）`,
        );
      }
      if (lines.length <= 2) lines.push(`- 目标达成情况：（待补充）${parts.fallbackCite}`);
      lines.push(archiveCite);
      return lines;
    }
    if (heading.includes("范围与交付") || heading.includes("交付")) {
      const lines = [...parts.requirementLines, ...parts.stageDocLines];
      for (const fact of context.releaseFacts.filter((item) => item.released)) {
        lines.push(`- 已交付/已发布：${fact.requirementId} ${fact.title}（来源：${fact.requirementId}）`);
      }
      for (const evidence of context.deliveryEvidence.slice(0, 8)) {
        lines.push(
          `- 交付证据：${evidence.requirementId} ${evidence.criterion} → ${evidence.evidenceLabel}（依据：${evidence.ref}；需求：${evidence.requirementId}）`,
        );
      }
      if (context.deliveryEvidence.length === 0) {
        lines.push("- 交付证据：（待补充：研发工作台未提供可引用的交付证据，不编造证据）");
      }
      lines.push(archiveCite);
      return lines;
    }
    if (heading.includes("关键变更") || heading.includes("变更")) {
      const lines = [...archiveLines];
      if (context.changeDiffs.length > 0) {
        for (const diff of context.changeDiffs) {
          lines.push(
            `- 变更：${diff.title}（${diff.docId}：revision ${diff.fromRevision ?? "?"} → ${diff.toRevision ?? "?"}）（依据：${diff.docId}@${diff.toRevision ?? 0}）`,
          );
        }
      } else if (lines.length === 0) {
        lines.push("- 关键变更：（待补充：04 复盘归档 中暂无归档文档，且未提供版本差异）");
      } else {
        lines.push("- 关键变更说明：（待补充：结合归档文档与需求变更记录由项目组确认）");
      }
      return lines;
    }
    if (heading.includes("遗留") || heading.includes("建议")) {
      const lines = [...parts.pendingLines];
      if (lines.length === 0) lines.push("- 遗留待确认项：暂无");
      for (const source of context.archiveDocs) {
        lines.push(`- 建议参考归档：${source.title}（依据：${source.ref}）`);
      }
      if (context.archiveDocs.length === 0) {
        lines.push("- 遗留与建议：（待补充：缺少 04 复盘归档 引用）");
      }
      return lines;
    }
  }

  return null;
}

/**
 * Deterministic offline body draft built from the assembled context. It never
 * invents metrics: missing facts stay as explicit 待补充 prompts, and
 * unconfirmed knowledge/OQs are marked 待确认.
 */
export function buildLocalWorkshopBody(context: WorkshopContext, outline?: string): string {
  const template = context.template;
  const headings = (outline ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .map((line) => line.replace(/^#{1,3}\s+/, "").replace(/^\d+[.、]\s*/, "").trim())
    .filter((line) => line && !line.startsWith("- ") && line !== template.label);
  const sections = headings.length > 0 ? headings : [...template.outline];
  const pending = workshopPendingSources(context);

  const knowledgeLines = context.knowledge.map(sourceBullet);
  const pendingLines = pending.map(
    (source) => `- ${source.id} ${source.title}（待确认，来源：${source.ref}）`,
  );
  const requirementLines = context.requirements.map(
    (source) => `- ${source.id} ${source.title}：状态 ${source.status}（来源：${source.ref}）`,
  );
  const stageDocLines = context.stageDocs.map(
    (source) => `- ${source.title}（依据：${source.ref}）`,
  );
  const materialLines = context.materials.map((source) => `- ${source.title}（依据：${source.ref}）`);
  const fallbackCite = firstCitation(context);

  const sectionBody = (heading: string): string[] => {
    const p1 = p1SectionLines(template.key, heading, context, {
      knowledgeLines,
      pendingLines,
      requirementLines,
      stageDocLines,
      materialLines,
      fallbackCite,
    });
    if (p1) return p1;
    if (heading.includes("阶段概览") || heading.includes("确认范围") || heading.includes("评审对象")) {
      const lines = [
        `- 项目：${context.projectName}`,
        `- 模板：${template.label}`,
        `- 受众：${context.params.audience}；用途：${context.params.purpose}；可见范围：${context.params.scope}`,
      ];
      if (requirementLines.length > 0) lines.push(...requirementLines);
      if (stageDocLines.length > 0) lines.push(...stageDocLines);
      if (knowledgeLines.length > 0) lines.push(...knowledgeLines);
      if (lines.length <= 3) lines.push(`- 依据：${fallbackCite}`);
      return lines;
    }
    if (heading.includes("里程碑")) {
      return [
        ...(requirementLines.length > 0 ? requirementLines : [`- 关联需求状态：${fallbackCite}`]),
        "- （待补充：里程碑计划与实际完成时间；缺少数据时不填写估计值）",
      ];
    }
    if (heading.includes("关键交付物") || heading.includes("关键规则")) {
      const lines = [...stageDocLines, ...knowledgeLines];
      return lines.length > 0 ? lines : [`- （待补充：关键交付物或规则依据）${fallbackCite}`];
    }
    if (heading.includes("排除项")) {
      return [
        "- （待补充：明确不纳入本次范围的事项；请业务/客户确认）",
        `- 依据：${fallbackCite}`,
      ];
    }
    if (heading.includes("风险") || heading.includes("待确认问题") || heading.includes("遗留问题")) {
      const lines = [...pendingLines];
      if (lines.length === 0) lines.push("- 暂无待确认项");
      lines.push("- （待补充：风险影响、应对措施与责任人）");
      return lines;
    }
    if (heading.includes("评审结论")) {
      return ["- （待补充：通过 / 退回结论由评审人确认）", `- 依据：${fallbackCite}`];
    }
    if (heading.includes("关键决策")) {
      return ["- （待补充：决策内容、备选方案与依据）", `- 依据：${fallbackCite}`];
    }
    if (heading.includes("待办与责任人")) {
      return ["- （待补充：待办事项、责任人与截止时间）"];
    }
    if (heading.includes("确认结论")) {
      return [
        "- 业务/客户确认意见：（待补充）",
        "- 确认人 / 日期：（待补充）",
        `- 依据：${fallbackCite}`,
      ];
    }
    if (heading.includes("下一步计划")) {
      return ["- （待补充：下一阶段计划、负责人与时间点）"];
    }
    if (materialLines.length > 0) return [...materialLines, `- 依据：${fallbackCite}`];
    return [`- （待补充：${heading}）${fallbackCite}`];
  };

  const parts: string[] = [];
  for (const heading of sections) {
    parts.push(`## ${heading}`, "", ...sectionBody(heading), "");
  }
  return parts.join("\n").trim();
}

export type WorkshopCheckIssueKind =
  | "missing_sources"
  | "unknown_source"
  | "unconfirmed_item"
  | "sensitive_info";

export interface WorkshopCheckIssue {
  kind: WorkshopCheckIssueKind;
  severity: "warning" | "info";
  message: string;
}

export interface WorkshopCheckResult {
  ok: boolean;
  issues: WorkshopCheckIssue[];
  citedSources: string[];
}

const CITATION_PATTERN = /(?:来源|依据)[：:]\s*([^）)\n；;]+)/g;
const ID_LIKE_PATTERN = /^[A-Z]{2,4}-\d+(?:@\d+)?$/i;

/** Extracts explicit `（来源：X）`/`（依据：Y）` citations from a document body. */
export function extractWorkshopCitations(body: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(CITATION_PATTERN)) {
    const raw = match[1] ?? "";
    for (const token of raw.split(/[、,，\s]+/)) {
      const trimmed = token.replace(/[，,。.；;]+$/g, "").trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
}

/**
 * Pre-finalize self-check: missing/unknown citations, unconfirmed knowledge or
 * OQs presented without 待确认, and internal identifiers/risks in an external
 * version. Warnings do not block a human from finalizing, but are always shown.
 */
export function checkWorkshopDocument(input: {
  meta: WorkshopDocMeta;
  content?: string;
  catalog?: DocsCatalog | null;
  context?: WorkshopContext | null;
}): WorkshopCheckResult {
  const { meta } = input;
  const body = workshopDocBody(input.content ?? meta.body);
  const issues: WorkshopCheckIssue[] = [];
  const citedSources = extractWorkshopCitations(body);

  const known = new Set<string>();
  for (const id of [
    ...meta.sourceKnowledgeIds,
    ...meta.relatedRequirements,
    ...meta.basisStageDocs,
    ...meta.basisMaterials,
    ...(meta.basisArchiveDocs ?? []),
  ]) {
    if (id.trim()) known.add(id.trim().toUpperCase());
  }
  if (input.context) {
    for (const source of workshopContextSources(input.context)) {
      known.add(source.id.toUpperCase());
      known.add(source.ref.toUpperCase());
    }
    for (const requirement of input.context.prdRequirements) {
      known.add(requirement.reqId.toUpperCase());
      known.add(requirement.sourceRef.toUpperCase());
      for (const ref of requirement.ruleRefs) known.add(ref.toUpperCase());
    }
    for (const diff of input.context.changeDiffs) {
      known.add(diff.docId.toUpperCase());
      known.add(`${diff.docId}@${diff.toRevision ?? 0}`.toUpperCase());
    }
    for (const evidence of input.context.deliveryEvidence) {
      known.add(evidence.ref.toUpperCase());
      known.add(evidence.contractId.toUpperCase());
    }
    for (const fact of input.context.releaseFacts) {
      known.add(fact.requirementId.toUpperCase());
    }
  }
  if (input.catalog) {
    for (const entry of allKnowledgeEntries(input.catalog)) known.add(entry.id.toUpperCase());
    for (const doc of input.catalog.stageDocs) {
      if (doc.docId) known.add(`${doc.docId}@${doc.revision ?? 0}`.toUpperCase());
    }
    for (const doc of input.catalog.archiveDocs ?? []) {
      known.add(doc.id.toUpperCase());
      known.add(`${doc.id}@${doc.revision ?? 0}`.toUpperCase());
    }
    for (const material of input.catalog.materials) known.add(material.materialId.toUpperCase());
  }

  const hasContextSources =
    meta.sourceKnowledgeIds.length > 0 ||
    meta.basisStageDocs.length > 0 ||
    meta.relatedRequirements.length > 0 ||
    Boolean(
      input.context &&
        (workshopContextSources(input.context).length > 0 ||
          input.context.prdRequirements.length > 0 ||
          input.context.deliveryEvidence.length > 0 ||
          input.context.releaseFacts.length > 0),
    );
  if (hasContextSources && citedSources.length === 0) {
    issues.push({
      kind: "missing_sources",
      severity: "warning",
      message: "正文缺少来源引用，请为关键事实补充（来源：知识条目 ID / docId@revision / 需求标识）。",
    });
  }

  for (const cited of citedSources) {
    if (!ID_LIKE_PATTERN.test(cited)) continue;
    if (!known.has(cited.toUpperCase())) {
      issues.push({
        kind: "unknown_source",
        severity: "warning",
        message: `引用了未知来源：${cited}`,
      });
    }
  }

  const pendingIds = new Set<string>();
  if (input.context) {
    for (const source of workshopPendingSources(input.context)) pendingIds.add(source.id.toUpperCase());
  }
  if (input.catalog) {
    for (const entry of allKnowledgeEntries(input.catalog)) {
      const wanted = meta.sourceKnowledgeIds.some((id) => id.toUpperCase() === entry.id.toUpperCase());
      if (!wanted) continue;
      if (entry.status !== "已确认" && entry.status !== "已废弃") pendingIds.add(entry.id.toUpperCase());
    }
  }
  if (pendingIds.size > 0 && !body.includes("待确认")) {
    issues.push({
      kind: "unconfirmed_item",
      severity: "warning",
      message: "存在未确认知识或未决 OQ，正文未标注「待确认」，不得写成结论。",
    });
  }
  for (const id of pendingIds) {
    const lines = body.split("\n").filter((line) => line.toUpperCase().includes(id));
    if (lines.length > 0 && !lines.some((line) => line.includes("待确认"))) {
      issues.push({
        kind: "unconfirmed_item",
        severity: "warning",
        message: `${id} 引用未标注「待确认」。`,
      });
    }
  }

  const sensitiveHits = new Set<string>();
  for (const match of body.matchAll(/\bMULT-\d+\b/gi)) sensitiveHits.add(match[0]);
  for (const keyword of ["内部风险", "内部评论", "内部人员"]) {
    if (body.includes(keyword)) sensitiveHits.add(keyword);
  }
  if (sensitiveHits.size > 0) {
    const list = [...sensitiveHits].join("、");
    if (meta.scope === "对外") {
      issues.push({
        kind: "sensitive_info",
        severity: "warning",
        message: `对外版本疑似包含内部敏感信息：${list}，定稿前请脱敏或确认。`,
      });
    } else {
      issues.push({
        kind: "sensitive_info",
        severity: "info",
        message: `内部版保留内部信息：${list}；对外版需脱敏并标注提示。`,
      });
    }
  }

  return {
    ok: issues.every((issue) => issue.severity !== "warning"),
    issues,
    citedSources,
  };
}

const PRD_DETAIL_TEMPLATE_KEYS: readonly WorkshopTemplateKey[] = [
  "change_notice",
  "solution_report",
  "user_manual",
  "acceptance_checklist",
];

function templateRequiresPrdDetails(key: WorkshopTemplateKey): boolean {
  return PRD_DETAIL_TEMPLATE_KEYS.includes(key);
}

/** Builds the project-scoped assistant message for outline/body/revision generation. */
export function buildWorkshopAssistantMessage(input: {
  mode: "outline" | "body" | "revise";
  context: WorkshopContext;
  outline?: string;
  body?: string;
  instruction?: string;
}): string {
  const { context } = input;
  const lines: string[] = [
    `【任务】使用文档工坊为项目「${context.projectName}」生成「${context.template.label}」。`,
    `【参数】受众：${context.params.audience}；用途：${context.params.purpose}；可见范围：${context.params.scope}；篇幅：${context.params.length}。`,
  ];
  if (context.params.instruction.trim()) {
    lines.push(`【补充指令】${context.params.instruction.trim()}`);
  }
  lines.push("", "【依据来源】");
  if (context.knowledge.length > 0) {
    lines.push("知识条目：");
    for (const source of context.knowledge) lines.push(sourceBullet(source));
  }
  if (context.openQuestions.length > 0) {
    lines.push("未决 OQ：");
    for (const source of context.openQuestions) {
      lines.push(
        `- ${source.id} ${source.title}（${source.confirmed ? source.status : "待确认"}，来源：${source.ref}）`,
      );
    }
  }
  if (context.requirements.length > 0) {
    lines.push("关联需求：");
    for (const source of context.requirements) {
      lines.push(`- ${source.id} ${source.title}：状态 ${source.status}（来源：${source.ref}）`);
    }
  }
  if (context.stageDocs.length > 0) {
    lines.push("阶段文档：");
    for (const source of context.stageDocs) lines.push(`- ${source.title}（依据：${source.ref}）`);
  }
  if (context.materials.length > 0) {
    lines.push("原始素材：");
    for (const source of context.materials) {
      const status = source.materialStatus || "待处理";
      const pending = source.confirmed ? "" : "；待确认素材，引用时须标注「待确认」，不得写成已确认依据";
      lines.push(`- ${source.title}（依据：${source.ref}；处理状态：${status}${pending}）`);
    }
  }
  if (context.archiveDocs.length > 0) {
    lines.push("04 复盘归档（只读引用，不复制归档正文）：");
    for (const source of context.archiveDocs) {
      lines.push(`- ${source.title}（依据：${source.ref}）`);
    }
  } else if (context.template.key === "retro_summary") {
    lines.push("04 复盘归档：暂无归档文档可引用（缺失处写「待补充」，不得编造归档内容）。");
  }
  if (isP1WorkshopTemplate(context.template.key)) {
    if (context.template.key === "change_notice" || context.template.key === "solution_report") {
      lines.push(
        "",
        "【范围与排除项】",
        `变更/方案范围：${context.scopeItems.length > 0 ? context.scopeItems.join("；") : "待补充"}`,
        `排除项：${context.exclusionItems.length > 0 ? context.exclusionItems.join("；") : "待补充"}`,
      );
    }
    if (context.changeDiffs.length > 0) {
      lines.push("", "【新旧版本差异】");
      for (const diff of context.changeDiffs) {
        lines.push(
          `- ${diff.title}（${diff.docId}：revision ${diff.fromRevision ?? "?"} → ${diff.toRevision ?? "?"}）（依据：${diff.docId}@${diff.toRevision ?? 0}）`,
        );
        for (const added of diff.addedLines.slice(0, 6)) {
          lines.push(`  - 新增：${added}`);
        }
        for (const removed of diff.removedLines.slice(0, 6)) {
          lines.push(`  - 移除：${removed}`);
        }
      }
    } else if (context.template.key === "change_notice") {
      lines.push(
        "",
        "【新旧版本差异】未提供可比较的历史版本内容；缺失差异写「待补充」，不得编造。",
      );
    }
    if (
      templateRequiresPrdDetails(context.template.key) &&
      context.prdRequirements.length > 0
    ) {
      lines.push("", "【PRD REQ 与验收标准】");
      for (const requirement of context.prdRequirements.slice(0, 12)) {
        lines.push(
          `- ${requirement.reqId} ${requirement.title}：${requirement.description || "说明待补充"}${
            requirement.ruleRefs.length > 0 ? `；规则：${requirement.ruleRefs.join("、")}` : ""
          }（需求：${requirement.reqId}；来源：${requirement.sourceRef}）`,
        );
        for (const field of requirement.fields.slice(0, 4)) {
          lines.push(
            `  - 字段「${field.name || "待补充"}」：${field.control || "待补充"}，${field.validation || "待补充"}${
              field.ruleRefs.length > 0 ? `；规则：${field.ruleRefs.join("、")}` : ""
            }`,
          );
        }
        for (const interaction of requirement.interactions.slice(0, 3)) {
          lines.push(`  - 交互：${interaction}`);
        }
        for (const acceptance of requirement.acceptance.slice(0, 4)) {
          lines.push(`  - 验收标准：${acceptance}`);
        }
      }
    }
    if (
      context.template.key === "acceptance_checklist" ||
      context.template.key === "release_announcement"
    ) {
      lines.push("", "【交付证据与发布事实（研发工作台，只读引用）】");
      for (const evidence of context.deliveryEvidence.slice(0, 20)) {
        lines.push(
          `- ${evidence.requirementId} ${evidence.criterion}：${evidence.evidenceLabel}（${evidence.evidenceKind}）${evidence.evidenceUrl}（依据：${evidence.ref}；需求：${evidence.requirementId}）`,
        );
      }
      if (context.deliveryEvidence.length === 0) {
        lines.push("- 研发工作台未提供交付证据；不得编造证据或验收通过结论。");
      }
      for (const fact of context.releaseFacts) {
        lines.push(
          `- ${fact.requirementId} ${fact.title}：状态 ${fact.status}（${fact.lifecycleLabel}）${fact.released ? "，已发布" : "，未发布"}（来源：${fact.requirementId}）`,
        );
      }
      if (context.releaseFacts.length === 0) {
        lines.push("- 未提供发布事实；时间、范围与渠道缺失处写「待补充」或「待确认」。");
      }
    }
  }
  if (context.template.key === "retro_summary") {
    lines.push("", "【交付证据与发布事实（研发工作台，只读引用）】");
    for (const evidence of context.deliveryEvidence.slice(0, 20)) {
      lines.push(
        `- ${evidence.requirementId} ${evidence.criterion}：${evidence.evidenceLabel}（${evidence.evidenceKind}）${evidence.evidenceUrl}（依据：${evidence.ref}；需求：${evidence.requirementId}）`,
      );
    }
    if (context.deliveryEvidence.length === 0) {
      lines.push("- 研发工作台未提供交付证据；不得编造证据或验收通过结论。");
    }
    for (const fact of context.releaseFacts) {
      lines.push(
        `- ${fact.requirementId} ${fact.title}：状态 ${fact.status}（${fact.lifecycleLabel}）${fact.released ? "，已发布" : "，未发布"}（来源：${fact.requirementId}）`,
      );
    }
    if (context.releaseFacts.length === 0) {
      lines.push("- 未提供发布事实；缺失处写「待补充」或「待确认」。");
    }
  }
  if (context.gaps.length > 0) {
    lines.push("", `【已知缺口】${context.gaps.join("；")}`);
  }
  const templateConstraints: Partial<Record<WorkshopTemplateKey, readonly string[]>> = {
    change_notice: [
      "- 变更说明必须基于给出的新旧 revision 差异、范围与排除项、受影响知识/规则；逐项标注来源 revision；缺失差异写「待补充」，不得编造。",
    ],
    solution_report: [
      "- 面向管理层/客户输出目标、范围、方案、关键决策与备选、风险与待确认、计划；对外版不得泄露内部未决项或内部追踪号，未确认项仅以脱敏后的待确认占位呈现。",
    ],
    user_manual: [
      "- 面向非技术受众输出操作步骤、角色权限、字段说明、FAQ 与异常处理；每一步标注对应 REQ 或规则 ID，PRD/UED 未定义的行为写「待确认」，不得编造。",
    ],
    acceptance_checklist: [
      "- 仅引用给出的交付证据与发布事实（合同/任务/需求/文档链接与 revision），不得复制或编造证据；未覆盖或缺少证据的验收项标注「待确认」或「待补充」。",
    ],
    release_announcement: [
      "- 只写范围、时间、影响与支持渠道；缺少发布记录、时间或渠道时留空并写「待补充」，不得编造日期或渠道。",
    ],
    retro_summary: [
      "- 面向客户/管理层输出目标达成、范围与交付、关键变更、遗留与建议；只引用 04 复盘归档（业务知识归档、工程实践归档）与需求交付结果的标题、链接与 revision，不得复制归档正文或替代归档。",
      "- 不得修改或声称写入 04 复盘归档；归档引用写成（依据：archiveDocId@revision）；缺少归档或交付事实时写「待补充」或「待确认」，不得编造。",
    ],
  };
  lines.push(
    "",
    "【约束】",
    "- 只使用以上依据，不编造数据、指标、人名或结论；缺少数据时写「（待补充：需要确认的具体数据）」。",
    "- 未确认知识或未决 OQ 必须标注「待确认」，不得写成已确认结论。",
    "- 关键事实后标注来源，例如（来源：BR-001）或（依据：docId@revision）。",
    "- 不输出 HTML 注释或流程标记。",
    ...(templateConstraints[context.template.key] ?? []),
    "",
  );
  if (input.mode === "outline") {
    lines.push("【输出】请先输出文档大纲（Markdown 标题与要点），只输出大纲正文。");
  } else if (input.mode === "body") {
    lines.push(
      "【已确认大纲】",
      input.outline?.trim() || context.template.outline.join("\n"),
      "",
      "【输出】请按已确认大纲生成正文 Markdown，只输出正文。",
    );
  } else {
    lines.push(
      "【当前正文】",
      input.body?.trim() || "",
      "",
      `【修改意见】${input.instruction?.trim() || "请根据依据修订正文"}`,
      "",
      "【输出】请输出修订后的完整正文 Markdown，只输出正文，不要覆盖人工已确认的事实。",
    );
  }
  return lines.join("\n");
}

/** Stage docs that belong to the workshop's communication/delivery categories. */
export function workshopDocsFromCatalog(catalog: DocsCatalog | null): DocsStageDoc[] {
  if (!catalog) return [];
  const categories = new Set(WORKSHOP_TEMPLATES.map((template) => template.category));
  return catalog.stageDocs
    .filter((doc) => categories.has(doc.category as StageDocCategory))
    .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0));
}
