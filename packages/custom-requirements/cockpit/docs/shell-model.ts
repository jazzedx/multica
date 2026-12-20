import type { DocsCatalogSummary, StageCategoryCount } from "./model";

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
export type DocsIntentTarget = "studio" | "workshop" | "library";

export interface DocsIntentRoute {
  intent: DocsIntent;
  stageId: "docs.spec" | "docs.workshop";
  target: DocsIntentTarget;
  title: string;
  description: string;
  nextStepAction: string;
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
    /(prd|ued|接口契约|契约|需求|门禁|g[2-5]|验收标准|业务规则|规则|oq|spec)/.test(value)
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
        title: "按意图分流入规格流程",
        description: "按标准需求走 G2–G5 规格分析、产物登记与门禁签认。",
        nextStepAction: "进入规格流程",
      };
  }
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
