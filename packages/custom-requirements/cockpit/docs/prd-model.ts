import { parseSpecItems } from "../../collab/analysis-brief";
import { prdApprovalProblems } from "../../lifecycle";
import type { AnalysisPackage } from "./analysis-model";
import {
  allKnowledgeEntries,
  buildStageDocContent,
  knowledgeLinkedToRequirement,
  type DocsCatalog,
} from "./model";
import {
  deriveAcceptance,
  extractAssetIds,
  generatePrdDraft,
  nextReqId,
  parsePrdSpec,
  renderPrdSpec,
  renderSpecRequirement,
  studioAssets,
  type PrdSpec,
  type SpecRequirement,
  type StudioAsset,
} from "./studio-model";

/**
 * MULT-100 pure model for the G3 PRD station: deterministic PRD draft
 * generation from the analysis package and project rule assets, G3 precheck
 * (acceptance coverage, confirmed BR-* rule coverage, unknown references and
 * pending/risk items), revision diffing and feedback-driven revisions.
 *
 * The generated draft is written to the project `03 阶段文档` PRD category
 * through the existing doc API and registered on the requirement timeline
 * with the existing `pipeline:artifact` marker; no new storage is added.
 */

export const PRD_GENERATION_METHOD = "AI 草稿";
export const PRD_DRAFT_SOURCE_TEMPLATE = "模板拼装";
export const PRD_DRAFT_SOURCE_AI = "AI 模型生成";

function uniqueStrings(values: readonly string[]): string[] {
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || result.includes(trimmed)) continue;
    result.push(trimmed);
  }
  return result;
}

function upperSet(values: readonly string[]): Set<string> {
  return new Set(values.map((value) => value.trim().toUpperCase()).filter(Boolean));
}

/** Every asset ID a PRD requirement mentions (explicit refs plus inline IDs). */
export function prdRequirementReferences(requirement: SpecRequirement): string[] {
  const refs = new Set<string>();
  for (const ref of requirement.ruleRefs) refs.add(ref.trim().toUpperCase());
  for (const field of requirement.fields) {
    for (const ref of field.ruleRefs) refs.add(ref.trim().toUpperCase());
  }
  const text = [
    requirement.title,
    requirement.description,
    ...requirement.interactions,
    ...requirement.acceptance,
  ].join(" ");
  for (const id of extractAssetIds(text)) refs.add(id);
  return [...refs];
}

export interface PrdDraftBundle {
  title: string;
  content: string;
  requirementId: string;
  requirements: readonly SpecRequirement[];
  sourceKnowledgeIds: readonly string[];
  upstreamRevision: string | null;
}

function scopeRelevantAssets(assets: readonly StudioAsset[], scopeText: string): StudioAsset[] {
  const text = scopeText.trim();
  if (!text) return [];
  return assets.filter(
    (asset) =>
      text.includes(asset.id) ||
      text.includes(asset.title) ||
      asset.title.includes(text) ||
      (asset.summary !== "" && text.includes(asset.summary)),
  );
}

function fallbackRequirement(id: string, scopeItem: string, ruleRefs: readonly string[]): SpecRequirement {
  return {
    id,
    title: scopeItem,
    priority: "P1",
    ruleRefs,
    description: `覆盖范围：${scopeItem}`,
    fields: [
      {
        name: "业务事项",
        control: "多行文本",
        validation: "必填",
        ruleRefs,
      },
    ],
    interactions: [],
    acceptance: [
      `「${scopeItem}」验收通过：满足 ${ruleRefs.length > 0 ? ruleRefs.join("、") : "范围与排除项"} 约束，提交后数据与状态正确`,
    ],
  };
}

function withVerifiableAcceptance(requirement: SpecRequirement): SpecRequirement {
  if (requirement.acceptance.length > 0) return requirement;
  const derived = deriveAcceptance(requirement);
  const acceptance =
    derived.length > 0
      ? derived
      : [
          `「${requirement.title}」验收通过：满足 ${
            requirement.ruleRefs.length > 0 ? requirement.ruleRefs.join("、") : "范围与排除项"
          } 约束`,
        ];
  return { ...requirement, acceptance };
}

/**
 * Deterministically generates the first PRD draft for a requirement from the
 * assembled analysis package and the project's knowledge/rule assets. The
 * offline path always produces a parseable PRD covering the G2 scope and the
 * confirmed BR-* rules; AI conversation is used to supplement or revise it.
 */
export function generatePrdDraftForRequirement(input: {
  requirementId: string;
  requirementTitle: string;
  projectName: string;
  catalog: DocsCatalog | null;
  pkg: AnalysisPackage;
  /** Parent L0 identifier when this PRD belongs to an L1 split item. */
  parentRequirement?: string | null;
}): PrdDraftBundle {
  const assets = studioAssets(input.catalog);
  const entries = allKnowledgeEntries(input.catalog);
  const confirmedRules = entries.filter(
    (entry) => entry.id.toUpperCase().startsWith("BR-") && entry.status.trim() === "已确认",
  );
  const pkgKnowledgeIds = new Set(
    input.pkg.knowledge.filter((ref) => ref.found).map((ref) => ref.id.toUpperCase()),
  );
  const linkedIds = upperSet(
    knowledgeLinkedToRequirement(input.catalog, input.requirementId).map((entry) => entry.id),
  );
  const selectedAssets = assets.filter(
    (asset) =>
      pkgKnowledgeIds.has(asset.id.toUpperCase()) ||
      linkedIds.has(asset.id.toUpperCase()) ||
      (asset.domain === "rule" && asset.status === "已确认"),
  );
  const confirmedIds = upperSet(confirmedRules.map((entry) => entry.id));

  const scopeItems =
    input.pkg.scope.scope.length > 0
      ? [...input.pkg.scope.scope]
      : [input.requirementTitle.trim() || input.requirementId];

  let spec: PrdSpec = { preamble: "", requirements: [] };
  scopeItems.forEach((scopeItem, index) => {
    let relevant = scopeRelevantAssets(selectedAssets, scopeItem);
    if (relevant.length === 0 && index === 0) relevant = selectedAssets;
    const draft = relevant.length > 0 ? generatePrdDraft(spec, relevant) : null;
    if (draft?.requirement) {
      const ruleRefs = uniqueStrings(draft.requirement.ruleRefs);
      const requirement = withVerifiableAcceptance({
        ...draft.requirement,
        title: scopeItem,
        ruleRefs,
        description: `覆盖范围：${scopeItem}${
          ruleRefs.length > 0 ? `；依据 ${ruleRefs.join("、")}` : ""
        }`,
      });
      spec = { ...spec, requirements: [...spec.requirements, requirement] };
      return;
    }
    const fallbackRefs =
      index === 0 ? [...confirmedIds] : extractAssetIds(scopeItem).filter((id) => confirmedIds.has(id));
    const requirement = fallbackRequirement(nextReqId(spec), scopeItem, uniqueStrings(fallbackRefs));
    spec = { ...spec, requirements: [...spec.requirements, requirement] };
  });

  if (spec.requirements.length > 0) {
    const referenced = new Set<string>();
    for (const requirement of spec.requirements) {
      for (const ref of prdRequirementReferences(requirement)) referenced.add(ref);
    }
    const uncovered = [...confirmedIds].filter((id) => !referenced.has(id)).sort();
    if (uncovered.length > 0) {
      const first = spec.requirements[0]!;
      const ruleRefs = uniqueStrings([...first.ruleRefs, ...uncovered]);
      spec = {
        ...spec,
        requirements: [
          {
            ...first,
            ruleRefs,
            description: `${first.description ? `${first.description}；` : ""}覆盖已确认规则：${uncovered.join("、")}`,
          },
          ...spec.requirements.slice(1),
        ],
      };
    }
  }

  const title = `PRD - ${input.requirementId} ${input.requirementTitle}`.trim();
  const sourceKnowledgeIds = uniqueStrings([
    ...input.pkg.knowledge.filter((ref) => ref.found).map((ref) => ref.id),
    ...confirmedRules.map((entry) => entry.id),
  ]);
  const upstreamDocs = input.pkg.stageDocs
    .filter((doc) => doc.category.trim() !== "PRD")
    .map((doc) => `${doc.docId}@${doc.revision ?? "?"}`);
  const upstreamRevision = upstreamDocs.length > 0 ? upstreamDocs.join("；") : null;
  const parentRequirement = input.parentRequirement?.trim() || null;
  const content = buildStageDocContent({
    title,
    project: input.projectName,
    relatedRequirements: [input.requirementId],
    ...(parentRequirement
      ? { parentRequirement, splitItem: input.requirementId }
      : {}),
    category: "PRD",
    versionNote: PRD_GENERATION_METHOD,
    sourceKnowledgeIds,
    body: renderPrdSpec(spec),
    generationMethod: PRD_GENERATION_METHOD,
    draftSource: PRD_DRAFT_SOURCE_TEMPLATE,
    ...(upstreamRevision ? { upstreamRevision } : {}),
  });
  return {
    title,
    content,
    requirementId: input.requirementId,
    requirements: spec.requirements,
    sourceKnowledgeIds,
    upstreamRevision,
  };
}

export interface G3Precheck {
  reqCount: number;
  acceptanceCovered: number;
  ruleTotal: number;
  ruleCovered: number;
  rulePercent: number;
  uncoveredRules: { id: string; title: string }[];
  unknownRefs: { reqId: string; ref: string }[];
  problems: string[];
  risks: string[];
}

function dispositionRecorded(pkg: AnalysisPackage, id: string): boolean {
  const disposition = pkg.scope.dispositions[id.trim().toUpperCase()];
  return Boolean(disposition && disposition.decision.trim());
}

/**
 * G3 precheck: blocking problems mirror the server gate (REQ blocks with a
 * verifiable acceptance criterion, confirmed BR-* rules covered, no unknown
 * asset references); pending knowledge / unresolved OQ are listed as risks.
 */
export function g3Precheck(input: {
  content: string;
  catalog: DocsCatalog | null;
  pkg?: AnalysisPackage | null;
}): G3Precheck {
  const content = input.content ?? "";
  const items = parseSpecItems(content);
  const spec = parsePrdSpec(content);
  const entries = allKnowledgeEntries(input.catalog);
  const entryById = new Map(entries.map((entry) => [entry.id.trim().toUpperCase(), entry]));
  const knownIds = new Set<string>(entryById.keys());
  for (const material of input.catalog?.materials ?? []) {
    const materialId = material.materialId.trim().toUpperCase();
    if (materialId) knownIds.add(materialId);
  }

  const problems: string[] = [];
  const risks: string[] = [];
  for (const problem of prdApprovalProblems(content)) problems.push(problem);

  const referenced = new Set<string>();
  const unknownRefs: { reqId: string; ref: string }[] = [];
  const seenUnknown = new Set<string>();
  for (const requirement of spec.requirements) {
    const refs = prdRequirementReferences(requirement);
    for (const ref of refs) {
      const upper = ref.toUpperCase();
      if (knownIds.has(upper)) {
        referenced.add(upper);
        continue;
      }
      const key = `${requirement.id}:${upper}`;
      if (seenUnknown.has(key)) continue;
      seenUnknown.add(key);
      unknownRefs.push({ reqId: requirement.id, ref: upper });
      problems.push(`PRD 确认预检：${requirement.id} 引用了不存在的资产 ${upper}`);
    }
  }

  const confirmedRules = entries.filter(
    (entry) => entry.id.trim().toUpperCase().startsWith("BR-") && entry.status.trim() === "已确认",
  );
  const uncoveredItems = confirmedRules.filter(
    (entry) => !referenced.has(entry.id.trim().toUpperCase()),
  );
  for (const rule of uncoveredItems) {
    problems.push(`PRD 确认预检：已确认规则 ${rule.id} 未被 PRD 覆盖`);
  }

  const pkg = input.pkg ?? null;
  if (pkg) {
    const riskIds = new Set<string>();
    for (const ref of pkg.knowledge) {
      if (!ref.found) continue;
      if (ref.status === "已确认" || ref.status === "已废弃") continue;
      if (dispositionRecorded(pkg, ref.id)) continue;
      riskIds.add(ref.id.toUpperCase());
      risks.push(`待确认知识 ${ref.id}「${ref.title}」尚未确认（当前状态：${ref.status || "待确认"}）`);
    }
    for (const ref of pkg.openQuestions) {
      if (dispositionRecorded(pkg, ref.id)) continue;
      if (riskIds.has(ref.id.toUpperCase())) continue;
      riskIds.add(ref.id.toUpperCase());
      risks.push(`未决问题 ${ref.id}「${ref.title}」尚未有处理结论`);
    }
    for (const entry of knowledgeLinkedToRequirement(input.catalog, pkg.requirementId)) {
      if (!entry.id.toUpperCase().startsWith("BR-")) continue;
      if (entry.status === "已确认" || entry.status === "已废弃") continue;
      if (dispositionRecorded(pkg, entry.id)) continue;
      if (riskIds.has(entry.id.toUpperCase())) continue;
      riskIds.add(entry.id.toUpperCase());
      risks.push(`规则 ${entry.id}「${entry.title}」状态为「${entry.status || "待确认"}」，未纳入已确认规则覆盖`);
    }
  }

  const ruleTotal = confirmedRules.length;
  const ruleCovered = ruleTotal - uncoveredItems.length;
  return {
    reqCount: items.length,
    acceptanceCovered: items.filter((item) => item.acceptanceCriteria.length > 0).length,
    ruleTotal,
    ruleCovered,
    rulePercent: ruleTotal > 0 ? Math.round((ruleCovered / ruleTotal) * 100) : 100,
    uncoveredRules: uncoveredItems.map((entry) => ({ id: entry.id, title: entry.title })),
    unknownRefs,
    problems,
    risks,
  };
}

export interface PrdDiffSummary {
  previousAvailable: boolean;
  added: string[];
  removed: string[];
  changed: string[];
  summary: string;
}

/** Diff summary between two PRD document contents by REQ identifier. */
export function diffPrdDocuments(
  previous: string | null | undefined,
  current: string,
): PrdDiffSummary {
  if (previous === null || previous === undefined) {
    return {
      previousAvailable: false,
      added: [],
      removed: [],
      changed: [],
      summary: "首个版本，无上一版差异",
    };
  }
  const previousSpec = parsePrdSpec(previous);
  const currentSpec = parsePrdSpec(current);
  const previousById = new Map(
    previousSpec.requirements.map((requirement) => [requirement.id, requirement]),
  );
  const currentById = new Map(
    currentSpec.requirements.map((requirement) => [requirement.id, requirement]),
  );
  const added = currentSpec.requirements
    .filter((requirement) => !previousById.has(requirement.id))
    .map((requirement) => requirement.id);
  const removed = previousSpec.requirements
    .filter((requirement) => !currentById.has(requirement.id))
    .map((requirement) => requirement.id);
  const changed = currentSpec.requirements
    .filter((requirement) => {
      const before = previousById.get(requirement.id);
      if (!before) return false;
      return (
        renderSpecRequirement(before).trim() !== renderSpecRequirement(requirement).trim() ||
        before.title !== requirement.title
      );
    })
    .map((requirement) => requirement.id);
  const parts: string[] = [];
  if (added.length > 0) parts.push(`新增 ${added.join("、")}`);
  if (changed.length > 0) parts.push(`修改 ${changed.join("、")}`);
  if (removed.length > 0) parts.push(`删除 ${removed.join("、")}`);
  return {
    previousAvailable: true,
    added,
    removed,
    changed,
    summary: parts.length > 0 ? parts.join("；") : "与上一版一致",
  };
}

/**
 * Produces a revised PRD draft from conversational feedback without touching
 * existing REQ blocks (human edits are preserved): the feedback becomes a new
 * requirement block with a verifiable acceptance criterion, and referenced
 * asset IDs are linked.
 */
export function revisePrdFromFeedback(
  content: string,
  feedback: string,
): { content: string; changed: boolean; requirement: SpecRequirement | null } {
  const text = feedback.trim();
  if (!text) return { content, changed: false, requirement: null };
  const spec = parsePrdSpec(content);
  const firstLine = text.replace(/\r\n?/g, "\n").split("\n")[0]?.trim() ?? "";
  const shortTitle = firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine;
  const ruleRefs = extractAssetIds(text);
  const requirement: SpecRequirement = {
    id: nextReqId(spec),
    title: `修订：${shortTitle || "需求补充"}`,
    priority: "P1",
    ruleRefs,
    description: text,
    fields: [
      {
        name: "业务事项",
        control: "多行文本",
        validation: "必填",
        ruleRefs,
      },
    ],
    interactions: [],
    acceptance: [
      `完成「${shortTitle || "修订内容"}」后，由业务/产品按修订说明验收通过${
        ruleRefs.length > 0 ? `，并满足 ${ruleRefs.join("、")} 约束` : ""
      }`,
    ],
  };
  const next = renderPrdSpec({ ...spec, requirements: [...spec.requirements, requirement] });
  return { content: next, changed: next !== content, requirement };
}

/**
 * Deterministic one-round repair of blocking G3 precheck problems: fills in
 * missing acceptance criteria and links uncovered confirmed BR-* rules. Unknown
 * references are left untouched for a human to resolve.
 */
export function repairPrdContent(input: {
  content: string;
  catalog: DocsCatalog | null;
  pkg?: AnalysisPackage | null;
}): { content: string; changed: boolean; remainingProblems: string[] } {
  const precheck = g3Precheck(input);
  if (precheck.problems.length === 0) {
    return { content: input.content, changed: false, remainingProblems: [] };
  }
  const spec = parsePrdSpec(input.content);
  const entries = allKnowledgeEntries(input.catalog);
  const confirmedRules = entries.filter(
    (entry) => entry.id.trim().toUpperCase().startsWith("BR-") && entry.status.trim() === "已确认",
  );
  let requirements = spec.requirements.map((requirement) => {
    if (requirement.acceptance.length > 0) return requirement;
    return withVerifiableAcceptance(requirement);
  });
  if (requirements.length === 0) {
    const scope = input.pkg?.scope.scope ?? [];
    const title = input.pkg?.requirementTitle?.trim() || "需求范围";
    const acceptance =
      scope.length > 0
        ? scope.map((item) => `「${item}」验收通过：满足范围与排除项约束`)
        : [`「${title}」验收通过`];
    requirements = [
      {
        id: nextReqId(spec),
        title,
        priority: "P1",
        ruleRefs: confirmedRules.map((entry) => entry.id),
        description: scope.length > 0 ? `覆盖范围：${scope.join("、")}` : "需求范围",
        fields: [
          {
            name: "业务事项",
            control: "多行文本",
            validation: "必填",
            ruleRefs: confirmedRules.map((entry) => entry.id),
          },
        ],
        interactions: [],
        acceptance,
      },
    ];
  }
  if (requirements.length > 0 && precheck.uncoveredRules.length > 0) {
    const missing = precheck.uncoveredRules.map((rule) => rule.id);
    const first = requirements[0]!;
    const ruleRefs = uniqueStrings([...first.ruleRefs, ...missing]);
    requirements = [
      {
        ...first,
        ruleRefs,
        description: `${first.description ? `${first.description}；` : ""}覆盖已确认规则：${missing.join("、")}`,
      },
      ...requirements.slice(1),
    ];
  }
  const nextContent = renderPrdSpec({ ...spec, requirements });
  const changed = nextContent !== input.content;
  const remaining = g3Precheck({
    content: nextContent,
    catalog: input.catalog,
    pkg: input.pkg,
  }).problems;
  return { content: nextContent, changed, remainingProblems: remaining };
}

/** Reads one `- 字段：值` line from a stage doc metadata header. */
export function stageDocHeaderField(content: string | null | undefined, field: string): string | null {
  const text = (content ?? "").replace(/\r\n?/g, "\n");
  const pattern = new RegExp(`^\\s*-\\s*${field}\\s*[：:]\\s*(.*)$`, "m");
  const match = pattern.exec(text);
  if (!match) return null;
  const value = (match[1] ?? "").trim();
  return value || null;
}
