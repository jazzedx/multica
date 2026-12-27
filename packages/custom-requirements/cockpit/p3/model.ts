/**
 * MULT-150 P3: pure client model for the AI-first entry, channel router and
 * gate DoR precheck. The server owns all decisions; this file only validates
 * response shapes, lists pending fields for clarification and decides what
 * the sign-off card may show (exception items only, never on degraded state).
 */

export interface AIStatusView {
  available: boolean;
  degraded: boolean;
  reason: string;
  retryable: boolean;
}

export const PENDING_MARK = "待确认";

export interface ChannelSignalsView {
  impactScope?: string;
  affectedRoles?: string[];
  affectedModules?: string[];
  affectsDataModelOrContract?: boolean | null;
  needsUED?: boolean | null;
  riskLevel?: string;
}

export interface RouteDecisionView {
  channel: "" | "standard" | "lightweight";
  confidence: string;
  reasons: string[];
  suggestedChannel: "" | "standard" | "lightweight";
  suggestionReasons: string[];
  uncertain: boolean;
  available: boolean;
  degraded: boolean;
  reason: string;
  retryable: boolean;
  overridden: boolean;
  originalChannel: string;
  overriddenBy: string;
}

export interface DraftFieldView {
  value: string;
  pending: boolean;
}

export interface NFRDraftView {
  name: string;
  value: string;
  pending: boolean;
}

export interface GWTDraftView {
  id: string;
  reqId: string;
  given: DraftFieldView;
  when: DraftFieldView;
  then: DraftFieldView;
}

export interface KeyStateDraftView {
  name: string;
  value: string;
  pending: boolean;
}

export interface IntakeDraftView {
  available: boolean;
  degraded: boolean;
  reason: string;
  retryable: boolean;
  channel: string;
  channelDecision: RouteDecisionView;
  projectId: string;
  projectTitle: string;
  projectPending: boolean;
  labels: string[];
  source: string;
  l0: {
    level: string;
    title: DraftFieldView;
    goal: DraftFieldView;
    scope: DraftFieldView;
    exclusions: DraftFieldView;
    nfrs: NFRDraftView[];
    successMetrics: DraftFieldView;
    provenance: DraftFieldView;
  };
  story: {
    level: string;
    title: DraftFieldView;
    acceptance: GWTDraftView[];
    keyStates: KeyStateDraftView[];
  };
  pending: string[];
}

export interface PendingDraftField {
  field: string;
  label: string;
}

export type PrecheckStatus = "pass" | "missing" | "risk" | "disputed";

export interface GateEvidenceLinkView {
  label: string;
  link: string;
}

export interface GatePrecheckOptionView {
  id: string;
  label: string;
}

export interface GatePrecheckItemView {
  id: string;
  key: string;
  checklist: string;
  category: string;
  status: PrecheckStatus;
  detail: string;
  evidence: GateEvidenceLinkView[];
  requiresConfirmation: boolean;
  question: string;
  options: GatePrecheckOptionView[];
  selectedOptionId: string;
  selectedOptionLabel: string;
}

export interface GatePrecheckReportView {
  available: boolean;
  degraded: boolean;
  reason: string;
  retryable: boolean;
  gateId: string;
  gateTitle: string;
  requirementType: string;
  conclusion: "" | "pass" | "blocked" | "attention";
  passed: number;
  missing: number;
  risks: number;
  disputed: number;
  items: GatePrecheckItemView[];
  signoffItems: GatePrecheckItemView[];
  evidence: GateEvidenceLinkView[];
}

export interface ReturnReasonRecordView {
  requirementId: string;
  gateId: string;
  categories: string[];
  note: string;
}

export interface GateMetricView {
  gateId: string;
  title: string;
  approvals: number;
  returns: number;
  returnRate: number;
  hasDuration: boolean;
  averageDurationSeconds: number;
  categoryCounts: Record<string, number>;
}

export interface GateMetricsReportView {
  requirementId: string;
  approvedGates: string[];
  totalApprovals: number;
  totalReturns: number;
  overallReturnRate: number;
  categoryCounts: Record<string, number>;
  gates: GateMetricView[];
  returnReasons: ReturnReasonRecordView[];
}

export const GATE_TITLES: Readonly<Record<string, string>> = {
  gate_1: "材料确认",
  gate_2: "范围确认",
  gate_3: "PRD 确认",
  gate_4: "设计确认",
  gate_5: "契约确认",
  gate_6: "粒度确认",
  gate_7: "提测确认",
  gate_8: "验收确认",
  gate_9: "发布确认",
};

export function gateTitleOf(gateId: string): string {
  return GATE_TITLES[gateId.trim()] ?? gateId.trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function asBool(value: unknown): boolean {
  return value === true;
}

export function degradedStatus(reason = "AI 服务不可用"): AIStatusView {
  return { available: false, degraded: true, reason, retryable: false };
}

export function parseRouteDecision(raw: unknown): RouteDecisionView {
  const record = asRecord(raw) ?? {};
  const channelRaw = asString(record.channel);
  const suggestedRaw = asString(record.suggestedChannel);
  const channel = channelRaw === "standard" || channelRaw === "lightweight" ? channelRaw : "";
  const suggested =
    suggestedRaw === "standard" || suggestedRaw === "lightweight" ? suggestedRaw : "";
  const available = record.available === true;
  return {
    channel,
    confidence: asString(record.confidence),
    reasons: asStringArray(record.reasons),
    suggestedChannel: suggested,
    suggestionReasons: asStringArray(record.suggestionReasons),
    uncertain: asBool(record.uncertain),
    available,
    degraded: !available,
    reason: asString(record.reason) || (available ? "" : "AI 分流不可用"),
    retryable: asBool(record.retryable),
    overridden: asBool(record.overridden),
    originalChannel: asString(record.originalChannel),
    overriddenBy: asString(record.overriddenBy),
  };
}

function parseDraftField(raw: unknown): DraftFieldView {
  const record = asRecord(raw) ?? {};
  return {
    value: asString(record.value),
    pending: record.pending === true || asString(record.value) === PENDING_MARK,
  };
}

function parseDraftFieldOrPending(raw: unknown): DraftFieldView {
  const parsed = parseDraftField(raw);
  return parsed.value ? parsed : { value: PENDING_MARK, pending: true };
}

function parseIntakeDraft(raw: unknown): IntakeDraftView {
  const record = asRecord(raw) ?? {};
  const l0Raw = asRecord(record.l0) ?? {};
  const storyRaw = asRecord(record.story) ?? {};
  const nfrsRaw = Array.isArray(l0Raw.nfrs) ? l0Raw.nfrs : [];
  const acceptanceRaw = Array.isArray(storyRaw.acceptance) ? storyRaw.acceptance : [];
  const keyStatesRaw = Array.isArray(storyRaw.keyStates) ? storyRaw.keyStates : [];
  const available = record.available === true;
  return {
    available,
    degraded: !available,
    reason: asString(record.reason) || (available ? "" : "AI 入口不可用"),
    retryable: asBool(record.retryable),
    channel: asString(record.channel),
    channelDecision: parseRouteDecision(record.channelDecision),
    projectId: asString(record.projectId),
    projectTitle: asString(record.projectTitle),
    projectPending: record.projectPending === true,
    labels: asStringArray(record.labels),
    source: asString(record.source),
    l0: {
      level: asString(l0Raw.level) || "L0",
      title: parseDraftFieldOrPending(l0Raw.title),
      goal: parseDraftFieldOrPending(l0Raw.goal),
      scope: parseDraftFieldOrPending(l0Raw.scope),
      exclusions: parseDraftFieldOrPending(l0Raw.exclusions),
      nfrs: nfrsRaw.map((entry) => {
        const item = asRecord(entry) ?? {};
        const value = asString(item.value);
        return {
          name: asString(item.name),
          value: value || PENDING_MARK,
          pending: item.pending === true || value === PENDING_MARK,
        };
      }),
      successMetrics: parseDraftFieldOrPending(l0Raw.successMetrics),
      provenance: parseDraftFieldOrPending(l0Raw.provenance),
    },
    story: {
      level: asString(storyRaw.level) || "L1",
      title: parseDraftFieldOrPending(storyRaw.title),
      acceptance: acceptanceRaw.map((entry) => {
        const item = asRecord(entry) ?? {};
        return {
          id: asString(item.id),
          reqId: asString(item.reqId),
          given: parseDraftFieldOrPending(item.given),
          when: parseDraftFieldOrPending(item.when),
          then: parseDraftFieldOrPending(item.then),
        };
      }),
      keyStates: keyStatesRaw.map((entry) => {
        const item = asRecord(entry) ?? {};
        const value = asString(item.value);
        return {
          name: asString(item.name),
          value: value || PENDING_MARK,
          pending: item.pending === true || value === PENDING_MARK,
        };
      }),
    },
    pending: asStringArray(record.pending),
  };
}

export function parseIntakeDraftResponse(raw: unknown): {
  status: AIStatusView;
  draft: IntakeDraftView | null;
  problems: string[];
} {
  const record = asRecord(raw) ?? {};
  const available = record.available === true;
  const status: AIStatusView = {
    available,
    degraded: !available,
    reason: asString(record.reason) || (available ? "" : "AI 入口不可用"),
    retryable: asBool(record.retryable),
  };
  const problems = asStringArray(record.problems);
  if (!available) return { status, draft: null, problems };
  const draftRecord = asRecord(record.draft);
  if (!draftRecord) return { status: degradedStatus("AI 草稿返回内容无法识别"), draft: null, problems };
  return { status, draft: parseIntakeDraft(draftRecord), problems };
}

export function parseIntakeClarifyResponse(raw: unknown): {
  status: AIStatusView;
  draft: IntakeDraftView | null;
  problems: string[];
} {
  return parseIntakeDraftResponse(raw);
}

/** Pending draft fields that the entry panel can ask the human to supplement. */
export function pendingDraftFields(draft: IntakeDraftView): PendingDraftField[] {
  if (!draft.available) return [];
  const fields: PendingDraftField[] = [];
  if (draft.projectPending) fields.push({ field: "project", label: "项目" });
  if (!draft.source || draft.source === PENDING_MARK) fields.push({ field: "source", label: "来源" });
  if (draft.l0.title.pending) fields.push({ field: "title", label: "L0 标题" });
  if (draft.l0.goal.pending) fields.push({ field: "goal", label: "L0 目标" });
  if (draft.l0.scope.pending) fields.push({ field: "scope", label: "L0 范围" });
  if (draft.l0.exclusions.pending) fields.push({ field: "exclusions", label: "L0 排除项" });
  for (const nfr of draft.l0.nfrs) {
    if (nfr.pending) fields.push({ field: `nfr:${nfr.name}`, label: `L0 NFR：${nfr.name}` });
  }
  if (draft.l0.successMetrics.pending) fields.push({ field: "success", label: "L0 可衡量成功标准" });
  if (draft.l0.provenance.pending) fields.push({ field: "provenance", label: "L0 来源溯源" });
  if (draft.story.title.pending) fields.push({ field: "storyTitle", label: "Story 标题" });
  for (const gwt of draft.story.acceptance) {
    if (gwt.given.pending) fields.push({ field: `gwt:${gwt.id}:given`, label: `${gwt.id} Given` });
    if (gwt.when.pending) fields.push({ field: `gwt:${gwt.id}:when`, label: `${gwt.id} When` });
    if (gwt.then.pending) fields.push({ field: `gwt:${gwt.id}:then`, label: `${gwt.id} Then` });
  }
  for (const state of draft.story.keyStates) {
    if (state.pending) fields.push({ field: `state:${state.name}`, label: `Story 关键状态：${state.name}` });
  }
  return fields;
}

function parseEvidence(raw: unknown): GateEvidenceLinkView[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const record = asRecord(entry);
    if (!record) return [];
    const label = asString(record.label);
    const link = asString(record.link);
    return link ? [{ label, link }] : [];
  });
}

function parsePrecheckOptions(raw: unknown): GatePrecheckOptionView[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const record = asRecord(entry);
    if (!record) return [];
    const id = asString(record.id).trim();
    const label = asString(record.label).trim();
    return id && label ? [{ id, label }] : [];
  });
}

function parsePrecheckItem(raw: unknown): GatePrecheckItemView | null {
  const record = asRecord(raw);
  if (!record) return null;
  const statusRaw = asString(record.status);
  const status: PrecheckStatus =
    statusRaw === "missing" || statusRaw === "risk" || statusRaw === "disputed" ? statusRaw : "pass";
  return {
    id: asString(record.id),
    key: asString(record.key),
    checklist: asString(record.checklist),
    category: asString(record.category),
    status,
    detail: asString(record.detail),
    evidence: parseEvidence(record.evidence),
    requiresConfirmation: record.requiresConfirmation === true || status !== "pass",
    question: asString(record.question),
    options: parsePrecheckOptions(record.options),
    selectedOptionId: asString(record.selectedOptionId),
    selectedOptionLabel: asString(record.selectedOptionLabel),
  };
}

export function parseGatePrecheckResponse(raw: unknown): {
  status: AIStatusView;
  report: GatePrecheckReportView | null;
  clarificationProblems: string[];
  description: string;
} {
  const record = asRecord(raw) ?? {};
  const available = record.available === true;
  const status: AIStatusView = {
    available,
    degraded: !available,
    reason: asString(record.reason) || (available ? "" : "AI 预检不可用"),
    retryable: asBool(record.retryable),
  };
  const clarificationProblems = asStringArray(record.clarificationProblems);
  const description = asString(record.description);
  if (!available) return { status, report: null, clarificationProblems, description };
  const reportRaw = asRecord(record.report);
  if (!reportRaw) {
    return { status: degradedStatus("AI 预检返回内容无法识别"), report: null, clarificationProblems, description };
  }
  const conclusionRaw = asString(reportRaw.conclusion);
  const conclusion =
    conclusionRaw === "pass" || conclusionRaw === "blocked" || conclusionRaw === "attention"
      ? conclusionRaw
      : "";
  const itemsRaw = Array.isArray(reportRaw.items) ? reportRaw.items : [];
  const signoffRaw = Array.isArray(reportRaw.signoffItems) ? reportRaw.signoffItems : [];
  const items = itemsRaw.flatMap((entry) => {
    const parsed = parsePrecheckItem(entry);
    return parsed ? [parsed] : [];
  });
  const signoffItems = signoffRaw.flatMap((entry) => {
    const parsed = parsePrecheckItem(entry);
    return parsed && parsed.status !== "pass" ? [parsed] : [];
  });
  const report: GatePrecheckReportView = {
    available: reportRaw.available === true,
    degraded: reportRaw.available !== true,
    reason: asString(reportRaw.reason),
    retryable: asBool(reportRaw.retryable),
    gateId: asString(reportRaw.gateId) || asString(record.gateId),
    gateTitle: asString(reportRaw.gateTitle),
    requirementType: asString(reportRaw.requirementType),
    conclusion,
    passed: asNumber(reportRaw.passed),
    missing: asNumber(reportRaw.missing),
    risks: asNumber(reportRaw.risks),
    disputed: asNumber(reportRaw.disputed),
    items,
    signoffItems,
    evidence: parseEvidence(reportRaw.evidence),
  };
  return { status: { available: report.available, degraded: report.degraded, reason: report.reason, retryable: report.retryable }, report, clarificationProblems, description };
}

export function precheckConclusionLabel(report: GatePrecheckReportView): string {
  if (!report.available) return "AI 降级";
  if (report.conclusion === "pass") return "通过";
  if (report.conclusion === "blocked") return `缺项 ${report.missing} 项`;
  if (report.conclusion === "attention") return `风险 ${report.risks} / 争议 ${report.disputed}`;
  return "待预检";
}

/**
 * The human sign-off card may only pass when the precheck is available and
 * has no missing item; a degraded precheck never allows a conclusion.
 */
export function canSignOffFromPrecheck(report: GatePrecheckReportView | null): boolean {
  if (!report || !report.available || report.degraded) return false;
  return report.conclusion === "pass" || report.conclusion === "attention";
}

export function precheckClarificationField(item: GatePrecheckItemView): string {
  switch (item.category) {
    case "scope":
      return item.key === "exclusions" ? "exclusions" : "scope";
    case "trace":
    case "material":
      return "trace";
    case "acceptance":
      return "acceptance";
    case "design":
    case "artifact":
      return "prd";
    case "split":
      return "nfr";
    case "testing":
      return item.key === "defects" ? "defects" : "test-evidence";
    case "release":
      return item.key === "release" ? "release" : "merge";
    case "knowledge":
      return "trace";
    default:
      return item.key === "dependency" ? "dependency" : item.key === "self-test" ? "self-test" : "acceptance";
  }
}

export interface PrecheckClarificationSpec {
  field: string;
  placeholder: string;
  prefillFrom?: "scope" | "exclusions";
}

/**
 * Per-key clarification spec: only items the server can clarify as a single
 * field offer one-click clarification; structured items return null and are
 * routed to their controls via precheckLocateTarget instead.
 */
export function precheckClarificationSpec(
  item: GatePrecheckItemView,
  gateId: string,
): PrecheckClarificationSpec | null {
  if (gateId !== "gate_2") {
    return { field: precheckClarificationField(item), placeholder: "" };
  }
  switch (item.key) {
    case "scope":
      return { field: "scope", placeholder: "请填写范围说明", prefillFrom: "scope" };
    case "exclusions":
      return { field: "exclusions", placeholder: "请填写排除项说明（无则填「无」）", prefillFrom: "exclusions" };
    case "trace":
      return { field: "trace", placeholder: "请输入来源追溯（素材/知识条目或来源说明）" };
    case "nfr":
      return { field: "nfr", placeholder: "请补充 NFR 六项与受影响质量属性说明" };
    default:
      return null;
  }
}

/** Target control a "去补全" action should focus for one precheck item. */
export function precheckLocateTarget(item: GatePrecheckItemView, gateId: string): string {
  if (gateId !== "gate_2") return "detail";
  switch (item.key) {
    case "scope":
      return "scope";
    case "exclusions":
      return "exclusions";
    case "trace":
      return "trace";
    case "nfr":
      return "nfr";
    case "split":
      if (item.detail.includes("缺少可追溯来源")) return "split-sources";
      return "split-list";
    case "invest":
      return "split-list";
    case "knowledge":
    case "oq": {
      const match = /[A-Z]+-\d+/.exec(item.detail);
      return match ? `${item.key}-${match[0]}` : "knowledge";
    }
    default:
      return "split-list";
  }
}

export function parseReturnReasonResponse(raw: unknown): {
  commentId: string;
  record: ReturnReasonRecordView | null;
} {
  const record = asRecord(raw) ?? {};
  const recordRaw = asRecord(record.record);
  return {
    commentId: asString(record.commentId),
    record: recordRaw
      ? {
          requirementId: asString(recordRaw.requirementId),
          gateId: asString(recordRaw.gateId),
          categories: asStringArray(recordRaw.categories),
          note: asString(recordRaw.note),
        }
      : null,
  };
}

export function parseGateMetricsResponse(raw: unknown): {
  metrics: GateMetricsReportView;
  summary: string;
} {
  const record = asRecord(raw) ?? {};
  const metricsRaw = asRecord(record.metrics) ?? {};
  const gatesRaw = Array.isArray(metricsRaw.gates) ? metricsRaw.gates : [];
  const reasonsRaw = Array.isArray(metricsRaw.returnReasons) ? metricsRaw.returnReasons : [];
  const mapCounts = (value: unknown): Record<string, number> => {
    const source = asRecord(value) ?? {};
    const out: Record<string, number> = {};
    for (const [key, count] of Object.entries(source)) {
      if (typeof count === "number" && Number.isFinite(count)) out[key] = count;
    }
    return out;
  };
  const metrics: GateMetricsReportView = {
    requirementId: asString(metricsRaw.requirementId),
    approvedGates: asStringArray(metricsRaw.approvedGates),
    totalApprovals: asNumber(metricsRaw.totalApprovals),
    totalReturns: asNumber(metricsRaw.totalReturns),
    overallReturnRate: asNumber(metricsRaw.overallReturnRate),
    categoryCounts: mapCounts(metricsRaw.categoryCounts),
    gates: gatesRaw.flatMap((entry) => {
      const item = asRecord(entry);
      if (!item) return [];
      return [
        {
          gateId: asString(item.gateId),
          title: asString(item.title),
          approvals: asNumber(item.approvals),
          returns: asNumber(item.returns),
          returnRate: asNumber(item.returnRate),
          hasDuration: item.hasDuration === true,
          averageDurationSeconds: asNumber(item.averageDurationSeconds),
          categoryCounts: mapCounts(item.categoryCounts),
        },
      ];
    }),
    returnReasons: reasonsRaw.flatMap((entry) => {
      const item = asRecord(entry);
      if (!item) return [];
      return [
        {
          requirementId: asString(item.requirementId),
          gateId: asString(item.gateId),
          categories: asStringArray(item.categories),
          note: asString(item.note),
        },
      ];
    }),
  };
  return { metrics, summary: asString(record.summary) };
}

export function lightweightHumanOperationsSummary(): string {
  return "轻量通道到上线人工操作：2 次签认（合并设计 + 验收）+ 最多 1 次澄清 = 3 次";
}
