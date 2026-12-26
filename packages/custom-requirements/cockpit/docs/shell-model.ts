import type { DocsCatalogSummary, StageCategoryCount } from "./model";
import { DOCS_COPY } from "./copy";
import type { ResearchWorkbenchTarget } from "../workbench-model";

/**
 * Stage 1 shell model for the v2「对话即工作台」docs workbench: the fixed
 * category sidebar, intent routing skeleton and "continue last" projection.
 * Everything here is derived from real catalog/queue data; nothing invents
 * counts, artifacts or assistant replies.
 */

export const DOCS_CATEGORY_IDS = [
  "all",
  "pending",
  "prd",
  "ued",
  "contract",
  "stage-docs",
  "knowledge",
] as const;
export type DocsCategoryId = (typeof DOCS_CATEGORY_IDS)[number];

export const DOCS_CATEGORY_LABELS: Readonly<Record<DocsCategoryId, string>> = {
  all: "全部产物",
  pending: "待我拍板",
  prd: "PRD",
  ued: "UED",
  contract: "接口契约",
  "stage-docs": "阶段文档",
  knowledge: "业务知识",
};

export const DOCS_CATEGORY_ENTRIES: readonly {
  id: DocsCategoryId;
  label: string;
}[] = DOCS_CATEGORY_IDS.map((id) => ({ id, label: DOCS_CATEGORY_LABELS[id] }));

export interface DocsCategoryCounts {
  all: number;
  pending: number;
  prd: number;
  ued: number;
  contract: number;
  "stage-docs": number;
  knowledge: number;
}

function stageCount(counts: readonly StageCategoryCount[], category: string): number {
  return counts.find((entry) => entry.category === category)?.count ?? 0;
}

export function buildDocsCategoryCounts(input: {
  summary: DocsCatalogSummary;
  categoryCounts: readonly StageCategoryCount[];
  gateTodoCount: number;
  pendingKnowledgeCount: number;
  unresolvedQuestionCount: number;
}): DocsCategoryCounts {
  const { summary, categoryCounts } = input;
  return {
    all: summary.stageDocs + summary.knowledgeEntries,
    pending:
      input.gateTodoCount + input.pendingKnowledgeCount + input.unresolvedQuestionCount,
    prd: stageCount(categoryCounts, "PRD"),
    ued: stageCount(categoryCounts, "UED"),
    contract: stageCount(categoryCounts, "契约与决策"),
    "stage-docs": summary.stageDocs,
    knowledge: summary.knowledgeEntries,
  };
}

export type DocsIntent = "requirement" | "workshop" | "library";
export type DocsIntentTarget = "studio" | "workshop" | "library" | "research";
export type DocsRouteIntent = DocsIntent | "research";

export interface DocsIntentRoute {
  intent: DocsRouteIntent;
  stageId?: "docs.spec" | "docs.workshop";
  target: DocsIntentTarget;
  title: string;
  description: string;
  nextStepAction: string;
  /** Research workbench deep-link target when the intent is handed off. */
  researchTarget?: ResearchWorkbenchTarget;
}

/**
 * Routes a free-form entry message into one of the three legacy capabilities.
 * The rules are intentionally small and deterministic: Stage 1 only needs a
 * skeleton that keeps the entry AI-first without calling a new backend model.
 */
export function classifyDocsIntent(text: string): DocsIntent {
  const value = text.trim().toLowerCase();
  if (!value) return "requirement";
  if (
    /(查阅|查找|搜索|浏览|打开|列出|查看.*(文档|产物|知识)|新建.*(文档|知识)|文档库|阶段文档|业务知识|知识库)/.test(
      value,
    )
  ) {
    return "library";
  }
  if (/(非需求|周报|月报|汇报|会议纪要|发布说明|培训|沟通纪要)/.test(value)) {
    return "workshop";
  }
  if (
    /(prd|ued|接口契约|契约|需求|门禁|范围确认|设计确认|prd\s*确认|g[2-5]|验收标准|业务规则|规则|oq|spec)/.test(value)
  ) {
    return "requirement";
  }
  if (/(说明|模板|客户|素材|材料)/.test(value)) {
    return "workshop";
  }
  return "requirement";
}

export function routeForIntent(intent: DocsIntent): DocsIntentRoute {
  switch (intent) {
    case "workshop":
      return {
        intent,
        stageId: "docs.workshop",
        target: "workshop",
        title: "按意图分流入文档工坊",
        description: "这类内容不绑定标准需求，使用模板与依据来源起草、审阅并定稿。",
        nextStepAction: "进入文档工坊",
      };
    case "library":
      return {
        intent,
        stageId: "docs.spec",
        target: "library",
        title: "按意图分流入文档库",
        description: "查阅或新建阶段文档、业务知识与知识条目。",
        nextStepAction: "打开文档库",
      };
    default:
      return {
        intent: "requirement",
        stageId: "docs.spec",
        target: "studio",
        title: "已按你的描述找到入口：规格流程",
        description: "按标准需求走范围、PRD、设计与契约分析、产物登记与签认。",
        nextStepAction: "进入规格流程",
      };
  }
}

export type DocsBoundaryIntent = "material" | "knowledge" | "oq" | "candidate";

const BOUNDARY_PATTERNS: readonly [DocsBoundaryIntent, RegExp][] = [
  [
    "candidate",
    /(新建|创建|新增|添加|登记|补充).{0,6}(候选需求|候选|需求)|(候选需求|候选).{0,4}(新建|创建|新增|添加|登记)/,
  ],
  [
    "material",
    /(上传|登记|新增|导入|录入|投递|收集).{0,8}(素材|材料|附件)|(素材|材料|附件).{0,8}(上传|登记|导入|录入|投递)/,
  ],
  [
    "knowledge",
    /(提炼|提取|整理|生成|新增|新建|编辑|修改|确认|修订|驳回|写入|入库|沉淀|补充|录入|更新).{0,8}(知识|业务规则|规则条目)|(知识|规则).{0,6}(草稿|入库|写回|新增|新建|编辑|修订|驳回|确认)/,
  ],
  [
    "oq",
    /(回答|回写|写回|处理|确认|新建|新增|生成|关闭|拍板|归档|补充|记录).{0,6}(oq|待确认问题|未决问题)|(oq|待确认问题|未决问题).{0,6}(回答|回写|写回|处理|确认|新建|新增|生成|关闭|拍板|归档)/,
  ],
];

/**
 * Detects docs-workbench requests that belong to the research workbench
 * (material intake, knowledge/OQ governance, candidate creation). Matches are
 * deterministic so the entry can hand off before calling any API.
 */
export function detectDocsBoundaryIntent(text: string): DocsBoundaryIntent | null {
  const value = text.trim().toLowerCase();
  if (!value) return null;
  for (const [kind, pattern] of BOUNDARY_PATTERNS) {
    if (pattern.test(value)) return kind;
  }
  return null;
}

const RESEARCH_TARGETS: Readonly<Record<DocsBoundaryIntent, ResearchWorkbenchTarget>> = {
  material: { zone: "materials", intake: "material" },
  knowledge: { zone: "knowledge" },
  oq: { categoryKey: "open_question" },
  candidate: { zone: "output" },
};

export function docsBoundaryRoute(kind: DocsBoundaryIntent): DocsIntentRoute {
  const copy = DOCS_COPY.shell.researchBoundary[kind];
  return {
    intent: "research",
    target: "research",
    title: copy.title,
    description: copy.description,
    nextStepAction: copy.nextStepAction,
    researchTarget: RESEARCH_TARGETS[kind],
  };
}

export type LastSession =
  | { kind: "studio"; requirementId: string }
  | { kind: "workshop" }
  | { kind: "library" };

export interface ContinueArtifactRow {
  title: string;
  meta: string;
  category: string;
}

export interface ContinueSummary {
  title: string;
  subtitle: string;
  artifact: ContinueArtifactRow | null;
}

/** Summarizes the previous conversation using only real server data. */
export function continueSummary(
  session: LastSession,
  data: {
    requirementTitle: string | null;
    artifacts: readonly ContinueArtifactRow[];
  },
): ContinueSummary {
  switch (session.kind) {
    case "studio":
      return {
        title: data.requirementTitle
          ? `${session.requirementId} ${data.requirementTitle}`
          : session.requirementId,
        subtitle: "继续标准需求对话",
        artifact: data.artifacts[0] ?? null,
      };
    case "workshop":
      return {
        title: "文档工坊",
        subtitle: "继续非需求文档起草",
        artifact: data.artifacts[0] ?? null,
      };
    default:
      return {
        title: "文档库",
        subtitle: "继续查阅阶段文档与业务知识",
        artifact: data.artifacts[0] ?? null,
      };
  }
}
