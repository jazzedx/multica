import { RESEARCH_COPY } from "./copy";

export type ResearchDocsBoundKind = "spec-draft" | "gate" | "stage-doc";

export interface ResearchDocsRedirect {
  kind: ResearchDocsBoundKind;
  title: string;
  description: string;
  nextStepAction: string;
}

const DOC_ACTION =
  "生成|起草|撰写|编写|写|做|补全|完善|更新|修订|修改|优化|产出|出具|输出|整理|新建|新增|创建|定稿|评审|拉齐";

const SPEC_DRAFT_PATTERNS: readonly RegExp[] = [
  /(?:^|[^a-z0-9])(prd|ued|4a|接口契约|契约)(?:[^a-z0-9]|$)/,
  new RegExp(`(?:${DOC_ACTION}).{0,8}(prd|ued|4a|接口契约|契约|架构|规格)`),
  /(prd|ued|4a|接口契约|契约|架构基线|规格).{0,8}(生成|起草|撰写|编写|写|做|补全|完善|更新|修订|修改|优化|产出|出具|输出|新建|新增|创建|定稿|评审)/,
];

const GATE_PATTERN = /(门禁|范围确认|设计确认|契约确认|prd\s*确认)|(?:^|[^a-z0-9])g[2-5](?:[^a-z0-9]|$)/;

const STAGE_DOC_PATTERN =
  /(阶段文档|阶段交流|交流材料|沟通材料|交付文档|交付与培训|培训材料|验收文档|用户手册|发布说明|上线说明|交付材料)/;

/**
 * Detects research-workbench requests that belong to the docs workbench
 * (PRD / UED / contract / 4A drafting, G2–G5 gate sign-off and stage or
 * delivery docs). Matches are deterministic so the entry can hand off before
 * calling the assistant or writing anything.
 */
export function detectResearchDocsBoundIntent(text: string): ResearchDocsBoundKind | null {
  const value = text.trim().toLowerCase();
  if (!value) return null;
  if (GATE_PATTERN.test(value)) return "gate";
  if (SPEC_DRAFT_PATTERNS.some((pattern) => pattern.test(value))) return "spec-draft";
  if (STAGE_DOC_PATTERN.test(value)) return "stage-doc";
  return null;
}

export function researchDocsRedirect(kind: ResearchDocsBoundKind): ResearchDocsRedirect {
  return { kind, ...RESEARCH_COPY.docsBoundary[kind] };
}
