import type { DocFolder, DocTree, Issue, IssuePriority } from "@multica/core/types";
import {
  POOL_FOLDER_TITLE,
  PRD_FOLDER_TITLE,
  RESEARCH_FOLDER_TITLE,
  type RequirementSource,
} from "../model";

/** The folder the interaction / UI design docs live in, under 需求池. */
export const DESIGN_FOLDER_TITLE = "设计";

/** The folder the 4A architecture doc lives in; created on demand by the 4A stage. */
export const ARCHITECTURE_FOLDER_TITLE = "架构设计";

export type PipelineStageId =
  | "research"
  | "prd"
  | "ui_draft"
  | "ui_final"
  | "architecture"
  | "features"
  | "breakdown"
  | "coverage";

export type PipelineGateId = "materials" | "scope" | "interface" | "feature_list" | "granularity";

export type PipelineAgentRole = "researcher" | "productManager" | "designer" | "architect";

export interface PipelineStage {
  id: PipelineStageId;
  title: string;
  summary: string;
  /** The agent that produces this stage; null when the platform does it itself. */
  role: PipelineAgentRole | null;
  /** What the stage hands to the next one, in the page's own words. */
  artifactLabel: string | null;
  /** The human gate that approves this stage's product. */
  gate: PipelineGateId | null;
  /** The gate that must be approved before this stage may be dispatched. */
  requires: PipelineGateId | null;
  /** Stages sharing a group run in parallel. */
  parallelGroup: number;
}

export interface PipelineGate {
  id: PipelineGateId;
  title: string;
  action: string;
  summary: string;
}

export const PIPELINE_STAGES: readonly PipelineStage[] = [
  {
    id: "research",
    title: "调研",
    summary: "人上传材料，Researcher 联网检索补齐一线证据",
    role: "researcher",
    artifactLabel: "原始调研 Doc",
    gate: "materials",
    requires: null,
    parallelGroup: 1,
  },
  {
    id: "prd",
    title: "PRD 草案",
    summary: "ProductManager 把调研结论写成 PRD 与验收标准",
    role: "productManager",
    artifactLabel: "PRD Doc",
    gate: "scope",
    requires: "materials",
    parallelGroup: 2,
  },
  {
    id: "ui_draft",
    title: "交互草案",
    summary: "Designer 与 PRD 并行出交互方案，不等 PRD 定稿",
    role: "designer",
    artifactLabel: "交互草案 Doc",
    gate: null,
    requires: "materials",
    parallelGroup: 2,
  },
  {
    id: "ui_final",
    title: "UI 终稿",
    summary: "PRD 定稿后，Designer 把交互草案收敛成 UI 终稿",
    role: "designer",
    artifactLabel: "UI 终稿 Doc",
    gate: "interface",
    requires: "scope",
    parallelGroup: 3,
  },
  {
    id: "architecture",
    title: "4A 架构",
    summary: "Architect 与 UI 终稿并行产出业务 / 应用 / 数据 / 技术四部分架构文档",
    role: "architect",
    artifactLabel: "4A 架构 Doc",
    gate: "interface",
    requires: "scope",
    parallelGroup: 3,
  },
  {
    id: "features",
    title: "特性拆分",
    summary: "ProductManager 把 PRD 拆成一级产品特性子项，挂在根需求项下",
    role: "productManager",
    artifactLabel: "特性清单",
    gate: "feature_list",
    requires: "interface",
    parallelGroup: 4,
  },
  {
    id: "breakdown",
    title: "需求拆解",
    summary: "Architect 把确认过的特性拆成二级需求子任务，并回填验收标准",
    role: "architect",
    artifactLabel: "子任务",
    gate: "granularity",
    requires: "feature_list",
    parallelGroup: 5,
  },
  {
    id: "coverage",
    title: "覆盖率校验",
    summary: "自动校验每条验收标准是否被二级需求覆盖，任务只标完成度",
    role: null,
    artifactLabel: null,
    gate: null,
    requires: null,
    parallelGroup: 6,
  },
];

export const PIPELINE_GATES: readonly PipelineGate[] = [
  {
    id: "materials",
    title: "门禁 1 · 确认材料",
    action: "确认材料",
    summary: "人确认调研材料与结论可信后，才启动 PRD 与交互草案",
  },
  {
    id: "scope",
    title: "门禁 2 · 评审范围与验收标准",
    action: "评审通过",
    summary: "人确认 PRD 范围与验收标准，PRD 定稿",
  },
  {
    id: "interface",
    title: "门禁 3 · 评审界面与架构",
    action: "评审通过",
    summary: "人同时评审 UI 终稿与 4A 架构，两者都确认后才进入特性拆分",
  },
  {
    id: "feature_list",
    title: "门禁 4 · 确认特性清单",
    action: "确认清单",
    summary: "人确认一级特性清单后，才进入需求拆解；不合格可退回重新拆分",
  },
  {
    id: "granularity",
    title: "门禁 5 · 确认粒度",
    action: "确认粒度",
    summary: "人确认子任务粒度，流水线收口并跑覆盖率校验",
  },
];

export function stageOf(id: PipelineStageId): PipelineStage {
  const stage = PIPELINE_STAGES.find((candidate) => candidate.id === id);
  if (!stage) throw new Error(`未知流水线阶段：${id}`);
  return stage;
}

export function gateOf(id: PipelineGateId): PipelineGate {
  const gate = PIPELINE_GATES.find((candidate) => candidate.id === id);
  if (!gate) throw new Error(`未知流水线门禁：${id}`);
  return gate;
}

const STAGE_IDS = new Set<string>(PIPELINE_STAGES.map((stage) => stage.id));
const GATE_IDS = new Set<string>(PIPELINE_GATES.map((gate) => gate.id));

function asStageId(value: string | undefined): PipelineStageId | null {
  return value && STAGE_IDS.has(value) ? (value as PipelineStageId) : null;
}

function asGateId(value: string | undefined): PipelineGateId | null {
  return value && GATE_IDS.has(value) ? (value as PipelineGateId) : null;
}

// The pipeline keeps no state of its own: every stage product and every gate
// decision is a comment on the requirement issue, carrying a machine-readable
// marker. The page reads the timeline and derives where the pipeline stands.
const ARTIFACT_MARKER = /<!--\s*pipeline:artifact\s+stage=([a-z_]+)(?:\s+kind=([a-z_]+))?\s*-->/g;
const GATE_MARKER = /<!--\s*pipeline:gate\s+gate=([a-z_]+)\s*-->/g;
/**
 * A gate sending its work back for another round (MULT-45). The round lets the
 * page tell a re-split apart from the first pass, so the rework dispatch never
 * collides with the original one.
 */
const RETURN_MARKER = /<!--\s*pipeline:return\s+gate=([a-z_]+)(?:\s+round=(\d+))?\s*-->/g;
const DISPATCH_MARKER = /<!--\s*pipeline:dispatch\s+stage=([a-z_]+)(?:\s+round=(\d+))?\s*-->/g;
/**
 * Our own comments carry the registration format as an example for the agent.
 * `pipeline:instruction` marks such a comment so its example markers are never
 * read as a registration — gate and dispatch markers in the same comment still
 * count, because those are the decisions the page itself recorded.
 */
const INSTRUCTION_MARKER = "pipeline:instruction";
const DOC_MENTION = /\[([^\]]*)\]\(mention:\/\/doc\/([^)\s]+)\)/;

export interface PipelineCommentLike {
  content?: string | null;
}

export interface PipelineArtifact {
  docId?: string;
  title?: string;
  subIssueCount?: number;
}

export interface PipelineState {
  artifacts: Partial<Record<PipelineStageId, PipelineArtifact>>;
  gates: Partial<Record<PipelineGateId, true>>;
  dispatched: Partial<Record<PipelineStageId, true>>;
  /** Rounds each gate has sent back; a return reopens the stage it reviews. */
  returns: Partial<Record<PipelineGateId, number>>;
}

export function parsePipelineState(
  comments: readonly PipelineCommentLike[],
): PipelineState {
  const state: PipelineState = { artifacts: {}, gates: {}, dispatched: {}, returns: {} };
  for (const comment of comments) {
    const content = comment.content ?? "";
    if (!content.includes("pipeline:")) continue;
    const instructed = content.includes(INSTRUCTION_MARKER);

    if (!instructed) {
      for (const match of content.matchAll(ARTIFACT_MARKER)) {
        const stage = asStageId(match[1]);
        if (!stage) continue;
        // A stage may register more than one document (MULT-43's PRD + UED);
        // this page keeps the one that is the stage's own product.
        if (match[2] && match[2] !== stage) continue;
        const doc = DOC_MENTION.exec(content);
        state.artifacts[stage] = doc ? { docId: doc[2], title: doc[1] } : {};
      }
    }
    for (const match of content.matchAll(GATE_MARKER)) {
      const gate = asGateId(match[1]);
      if (gate) state.gates[gate] = true;
    }
    // A return cancels the approval and the product it reviewed: the stage has
    // to be split again and register a new list before the gate can pass.
    for (const match of content.matchAll(RETURN_MARKER)) {
      const gate = asGateId(match[1]);
      if (!gate) continue;
      const round = Number(match[2] ?? 0);
      // `round` is the round the return starts, so it counts as one fewer
      // completed return. Counting keeps a marker without round readable.
      state.returns[gate] = Math.max((state.returns[gate] ?? 0) + 1, round - 1, 1);
      delete state.gates[gate];
      for (const stage of stagesGatedBy(gate)) delete state.artifacts[stage.id];
    }
    for (const match of content.matchAll(DISPATCH_MARKER)) {
      const stage = asStageId(match[1]);
      if (stage) state.dispatched[stage] = true;
    }
  }
  return state;
}

export interface PipelineSignals {
  comments: readonly PipelineCommentLike[];
  childIssueCount: number;
}

/**
 * Timeline plus sub-issues: the first-level feature list is the requirement's
 * direct child issues. A returned gate means those children are the stale list
 * that was rejected, so only a fresh registration counts afterwards.
 */
export function derivePipelineState(signals: PipelineSignals): PipelineState {
  const state = parsePipelineState(signals.comments);
  if (
    !state.artifacts.features &&
    signals.childIssueCount > 0 &&
    !state.returns.feature_list
  ) {
    state.artifacts.features = { subIssueCount: signals.childIssueCount };
  }
  return state;
}

/** The stages a gate reviews: every stage that names it as its gate. */
export function stagesGatedBy(gateId: PipelineGateId): PipelineStage[] {
  return PIPELINE_STAGES.filter((stage) => stage.gate === gateId);
}

/**
 * Only the feature list gate can send its work back (MULT-45): splitting the
 * PRD again is the rework a reviewer asks for. The other gates only pass.
 */
const RETURNABLE_GATES: readonly PipelineGateId[] = ["feature_list"];

export function isReturnableGate(gateId: PipelineGateId): boolean {
  return RETURNABLE_GATES.includes(gateId);
}

/** Which round of a stage is current: the first pass is round 1. */
export function stageRound(state: PipelineState, stageId: PipelineStageId): number {
  const gate = stageOf(stageId).gate;
  return (gate ? (state.returns[gate] ?? 0) : 0) + 1;
}

/** The coverage check needs a PRD to read and sub-issues to check it against. */
export function hasArtifact(state: PipelineState, stageId: PipelineStageId): boolean {
  if (stageId === "coverage") {
    return Boolean(state.artifacts.prd && state.artifacts.breakdown);
  }
  return Boolean(state.artifacts[stageId]);
}

export type PipelineStageStatus = "pending" | "dispatched" | "delivered" | "approved";

export function stageStatus(
  state: PipelineState,
  stageId: PipelineStageId,
): PipelineStageStatus {
  // The coverage check runs by itself once the last gate has approved the
  // breakdown, so it has no gate of its own to wait for.
  if (stageId === "coverage") {
    if (state.gates.granularity) return "approved";
    return hasArtifact(state, "coverage") ? "delivered" : "pending";
  }
  const stage = stageOf(stageId);
  if (stage.gate && state.gates[stage.gate]) return "approved";
  if (!stage.gate && hasArtifact(state, stageId)) return "approved";
  if (hasArtifact(state, stageId)) return "delivered";
  if (state.dispatched[stageId]) return "dispatched";
  return "pending";
}

export type PipelineAction =
  | { kind: "dispatch"; stage: PipelineStageId }
  | { kind: "gate"; gate: PipelineGateId }
  | { kind: "return"; gate: PipelineGateId };

/** A stable key for an action, so a busy button knows which action it is. */
export function actionKey(action: PipelineAction): string {
  if (action.kind === "dispatch") return `dispatch:${action.stage}`;
  return `${action.kind}:${action.gate}`;
}

/** The stages of a gate whose product is not registered yet; empty when it may be approved. */
export function gateMissingArtifacts(
  state: PipelineState,
  gateId: PipelineGateId,
): PipelineStageId[] {
  return stagesGatedBy(gateId)
    .filter((stage) => !hasArtifact(state, stage.id))
    .map((stage) => stage.id);
}

/**
 * A stage may be dispatched only after the gate it depends on is approved
 * (MULT-46): the requirement breakdown cannot start until the feature list is
 * confirmed, so an unready dependency blocks dispatch instead of running early.
 */
export function canDispatch(state: PipelineState, stageId: PipelineStageId): boolean {
  const stage = stageOf(stageId);
  return !stage.requires || Boolean(state.gates[stage.requires]);
}

/** What a human can do next, in pipeline order. */
export function nextActions(state: PipelineState): PipelineAction[] {
  const actions: PipelineAction[] = [];
  const offeredGates = new Set<PipelineGateId>();
  for (const stage of PIPELINE_STAGES) {
    if (stage.id === "coverage") continue;
    const status = stageStatus(state, stage.id);
    const unlocked = canDispatch(state, stage.id);
    if (status === "pending" && unlocked) actions.push({ kind: "dispatch", stage: stage.id });
    // A gate that reviews several parallel stages opens only once every one of
    // them has delivered, so the UI final draft cannot carry the 4A gate alone.
    if (
      status === "delivered" &&
      stage.gate &&
      !offeredGates.has(stage.gate) &&
      gateMissingArtifacts(state, stage.gate).length === 0
    ) {
      offeredGates.add(stage.gate);
      actions.push({ kind: "gate", gate: stage.gate });
      // A gate whose product can be redone also offers sending it back.
      if (isReturnableGate(stage.gate)) actions.push({ kind: "return", gate: stage.gate });
    }
  }
  return actions;
}

export interface PipelineProgress {
  done: number;
  total: number;
  ratio: number;
  currentStageId: PipelineStageId | null;
}

export function pipelineProgress(state: PipelineState): PipelineProgress {
  const total = PIPELINE_STAGES.length;
  const done = PIPELINE_STAGES.filter(
    (stage) => stageStatus(state, stage.id) === "approved",
  ).length;
  const current = PIPELINE_STAGES.find(
    (stage) => stageStatus(state, stage.id) !== "approved",
  );
  return { done, total, ratio: total === 0 ? 0 : done / total, currentStageId: current?.id ?? null };
}

export interface DocRef {
  id: string;
  title: string;
}

export interface PipelineAgentRef {
  id: string;
  name: string;
}

export type PipelineAgents = Record<PipelineAgentRole, PipelineAgentRef | undefined>;

export interface PipelineContext {
  issueIdentifier: string;
  topic: string;
  agents: PipelineAgents;
  /** The research brief the page created when the pipeline was started. */
  brief?: DocRef;
  /** How many first-level feature issues the split stage produced. */
  featureCount?: number;
  artifacts: {
    research?: DocRef;
    prd?: DocRef;
    uiDraft?: DocRef;
    uiFinal?: DocRef;
    architecture?: DocRef;
  };
}

function agentMention(agent: PipelineAgentRef): string {
  return `[@${agent.name}](mention://agent/${agent.id})`;
}

function docMention(doc: DocRef): string {
  return `[${doc.title}](mention://doc/${doc.id})`;
}

function registrationBlock(stageId: PipelineStageId, label: string): string {
  return [
    "产物登记（必须原样评论到本 Issue，页面据此识别阶段产物）",
    `<!-- pipeline:artifact stage=${stageId} -->`,
    `${label}：[<Doc 标题>](mention://doc/<doc id>)`,
  ].join("\n");
}

function stageContract(stageId: PipelineStageId, ctx: PipelineContext): string {
  const stage = stageOf(stageId);
  if (!stage.role) throw new Error(`阶段 ${stageId} 由平台自动执行，无需派发`);
  const agent = ctx.agents[stage.role];
  if (!agent) throw new Error(`工作区缺少 ${stage.role} 智能体，无法派发 ${stage.title}`);

  switch (stageId) {
    case "research":
      return [
        `${agentMention(agent)} 请执行需求流水线 **${stage.title}** 阶段。`,
        "",
        `需求项：${ctx.issueIdentifier}`,
        ctx.brief ? `调研简报：${docMention(ctx.brief)}` : "调研简报：见需求项描述",
        "",
        "任务",
        "1. 先读调研简报里的人工材料；材料不足时联网检索，补齐一线证据。",
        `2. 在「${POOL_FOLDER_TITLE} / ${RESEARCH_FOLDER_TITLE}」目录下新建《${ctx.topic} 原始调研》Doc，写清：原始摘录、关键发现、结论摘要、可信度与局限。`,
        "3. 每条外部结论附来源链接，并标注可信度（高 / 中 / 低）与局限。",
        "",
        registrationBlock("research", "调研"),
      ].join("\n");
    case "prd":
      return [
        `${agentMention(agent)} 请执行需求流水线 **${stage.title}** 阶段。`,
        "",
        `需求项：${ctx.issueIdentifier}`,
        ctx.artifacts.research
          ? `输入产物：${docMention(ctx.artifacts.research)}`
          : "输入产物：调研 Doc（见本 Issue 评论）",
        "",
        "任务",
        `1. 基于调研结论撰写 PRD Doc，放在「${POOL_FOLDER_TITLE} / ${PRD_FOLDER_TITLE}」目录。`,
        "2. 必须包含：背景与目标、用户场景、范围（In / Out of scope）、验收标准（勾选清单）。",
        "3. 在 PRD 里用 mention 链接回调研 Doc 与本需求项。",
        "",
        registrationBlock("prd", "PRD"),
      ].join("\n");
    case "ui_draft":
      return [
        `${agentMention(agent)} 请执行需求流水线 **${stage.title}** 阶段（与 PRD 并行，不等 PRD 定稿）。`,
        "",
        `需求项：${ctx.issueIdentifier}`,
        ctx.artifacts.research
          ? `输入产物：${docMention(ctx.artifacts.research)}`
          : "输入产物：调研 Doc（见本 Issue 评论）",
        "",
        "任务",
        `1. 在「${POOL_FOLDER_TITLE} / ${DESIGN_FOLDER_TITLE}」目录下新建《${ctx.topic} 交互草案》Doc。`,
        "2. 写清信息架构、关键流程与页面草图说明，标注哪些结论来自调研。",
        "",
        registrationBlock("ui_draft", "交互草案"),
      ].join("\n");
    case "ui_final":
      return [
        `${agentMention(agent)} 请执行需求流水线 **${stage.title}** 阶段（PRD 已定稿）。`,
        "",
        `需求项：${ctx.issueIdentifier}`,
        ctx.artifacts.prd ? `输入产物：${docMention(ctx.artifacts.prd)}` : "输入产物：PRD Doc",
        ctx.artifacts.uiDraft
          ? `输入产物：${docMention(ctx.artifacts.uiDraft)}`
          : "输入产物：交互草案 Doc",
        "",
        "任务",
        `1. 在「${POOL_FOLDER_TITLE} / ${DESIGN_FOLDER_TITLE}」目录下新建《${ctx.topic} UI 终稿》Doc。`,
        "2. 按定稿 PRD 收敛交互草案，逐条对应验收标准。",
        "",
        registrationBlock("ui_final", "UI 终稿"),
      ].join("\n");
    case "features":
      return [
        `${agentMention(agent)} 请执行需求流水线 **${stage.title}** 阶段。`,
        "",
        `需求项：${ctx.issueIdentifier}`,
        ctx.artifacts.prd ? `输入产物：${docMention(ctx.artifacts.prd)}` : "输入产物：PRD Doc",
        ctx.artifacts.uiFinal
          ? `输入产物：${docMention(ctx.artifacts.uiFinal)}`
          : "输入产物：UI 终稿 Doc",
        "",
        "任务",
        `1. 按 PRD 的范围把需求拆成一级产品特性，每个特性创建一个子 Issue，parent 指向本需求项（${issueMention(ctx.issueIdentifier)}）。`,
        "2. 特性标题用业务语言；描述里写清它覆盖的 PRD 验收标准与边界。",
        "3. 特性清单只保留一层：二级需求与任务在「需求拆解」阶段再拆，不要在这里嵌套。",
        "",
        "产物登记（必须原样评论到本 Issue，页面据此放行门禁）",
        "<!-- pipeline:artifact stage=features -->",
        "特性清单：已创建 N 个一级特性子 Issue",
      ].join("\n");
    case "architecture":
      return [
        `${agentMention(agent)} 请执行需求流水线 **${stage.title}** 阶段（与 UI 终稿并行，不等 UI 终稿）。`,
        "",
        `需求项：${ctx.issueIdentifier}`,
        ctx.artifacts.prd ? `输入产物：${docMention(ctx.artifacts.prd)}` : "输入产物：PRD Doc",
        ctx.artifacts.research
          ? `输入产物：${docMention(ctx.artifacts.research)}`
          : "输入产物：调研 Doc（见本 Issue 评论）",
        "",
        "任务",
        `1. 在「${POOL_FOLDER_TITLE} / ${ARCHITECTURE_FOLDER_TITLE}」目录下新建《${ctx.topic} 4A 架构》Doc；目录不存在时先创建。`,
        "2. 文档必须包含四部分：业务架构（角色、流程、边界）、应用架构（模块、接口、依赖）、数据架构（数据流、存储、口径）、技术架构（技术栈、部署、约束）。",
        "3. 每部分写清关键决策与取舍，并链接回 PRD 与本需求项。",
        "",
        registrationBlock("architecture", "4A 架构"),
      ].join("\n");
    case "breakdown":
      return [
        `${agentMention(agent)} 请执行需求流水线 **${stage.title}** 阶段。`,
        "",
        `需求项：${ctx.issueIdentifier}`,
        ctx.artifacts.prd ? `输入产物：${docMention(ctx.artifacts.prd)}` : "输入产物：PRD Doc",
        ctx.artifacts.uiFinal
          ? `输入产物：${docMention(ctx.artifacts.uiFinal)}`
          : "输入产物：UI 终稿 Doc",
        ctx.artifacts.architecture
          ? `输入产物：${docMention(ctx.artifacts.architecture)}`
          : "输入产物：4A 架构 Doc",
        "",
        "任务",
        `1. 逐个确认过的一级特性，把特性拆成可独立验收的二级产品需求，创建为对应特性子 Issue 的子 Issue（parent_id 指向该特性）。`,
        "2. 每个一级特性至少拆出一条二级需求；二级需求下再挂实现任务，不要跨层嵌套。",
        "3. 回到 PRD 的「验收标准」清单，为每条标准补上对应二级需求的 mention 链接，格式：`[MULT-12](mention://issue/MULT-12)`。",
        "4. 覆盖率组件会校验「验收标准 ↔ 二级需求」，每条标准至少要被一个二级需求覆盖。",
        "",
        "产物登记（必须原样评论到本 Issue）",
        "<!-- pipeline:artifact stage=breakdown -->",
        "子任务：已创建 N 个二级需求子 Issue",
      ].join("\n");
    default:
      throw new Error(`阶段 ${stageId} 由平台自动执行，无需派发`);
  }
}

/** The comment that hands one stage to its agent. */
export function dispatchComment(stageId: PipelineStageId, ctx: PipelineContext): string {
  return [
    `<!-- pipeline:dispatch stage=${stageId} -->`,
    `<!-- ${INSTRUCTION_MARKER} -->`,
    "",
    stageContract(stageId, ctx),
  ].join("\n");
}

/** The stages a gate unlocks, in pipeline order. */
export function stagesUnlockedBy(gateId: PipelineGateId): PipelineStage[] {
  return PIPELINE_STAGES.filter((stage) => stage.requires === gateId);
}

/** The comment a human gate posts: the decision plus the stages it unlocks. */
export function gateComment(gateId: PipelineGateId, ctx: PipelineContext): string {
  const gate = gateOf(gateId);
  const unlocked = stagesUnlockedBy(gateId);
  const lines = [`<!-- pipeline:gate gate=${gateId} -->`];
  for (const stage of unlocked) lines.push(`<!-- pipeline:dispatch stage=${stage.id} -->`);
  if (unlocked.length > 0) lines.push(`<!-- ${INSTRUCTION_MARKER} -->`);
  lines.push("", `人工门禁「${gate.title}」已通过：${gate.summary}。`);

  if (gateId === "materials" && ctx.artifacts.research) {
    lines.push("", `已确认的调研产物：${docMention(ctx.artifacts.research)}`);
  }
  if (gateId === "scope" && ctx.artifacts.prd) {
    lines.push("", `已定稿的 PRD：${docMention(ctx.artifacts.prd)}`);
  }
  if (gateId === "interface") {
    if (ctx.artifacts.uiFinal) {
      lines.push("", `已确认的 UI 终稿：${docMention(ctx.artifacts.uiFinal)}`);
    }
    if (ctx.artifacts.architecture) {
      lines.push("", `已确认的 4A 架构：${docMention(ctx.artifacts.architecture)}`);
    }
  }
  if (gateId === "feature_list") {
    lines.push(
      "",
      ctx.featureCount !== undefined
        ? `已确认一级特性 ${ctx.featureCount} 个。`
        : "已确认一级特性清单。",
    );
  }

  for (const stage of unlocked) {
    lines.push("", stageContract(stage.id, ctx));
  }

  if (gateId === "granularity") {
    lines.push(
      "",
      "需求拆解已定稿。覆盖率组件会自动校验「验收标准 ↔ 二级需求」，任务只标完成度。请在需求项页面查看校验结果。",
    );
  }
  return lines.join("\n");
}

/**
 * The comment a reviewer posts to send the feature list back (MULT-45). It
 * records the round, re-dispatches the split to the product role, and carries
 * the review note as that round's input, so the next split starts from the
 * reviewer's objection instead of repeating the rejected one.
 */
export function returnComment(
  gateId: PipelineGateId,
  ctx: PipelineContext,
  input: { note: string; round: number },
): string {
  if (!isReturnableGate(gateId)) throw new Error(`门禁 ${gateId} 不支持退回`);
  const gate = gateOf(gateId);
  const stage = stagesGatedBy(gateId)[0];
  if (!stage) throw new Error(`门禁 ${gateId} 没有可退回的阶段`);
  const note = input.note.trim();
  return [
    `<!-- pipeline:return gate=${gateId} round=${input.round} -->`,
    `<!-- pipeline:dispatch stage=${stage.id} round=${input.round} -->`,
    `<!-- ${INSTRUCTION_MARKER} -->`,
    "",
    `人工门禁「${gate.title}」退回，请按意见重新拆分后再次登记。`,
    ...(note ? ["", `退回意见：${note}`] : []),
    "",
    stageContract(stage.id, ctx),
  ].join("\n");
}

/** A first-level product feature, as the board and the gate read it. */
export interface FeatureListItem {
  id: string;
  identifier: string;
  title: string;
  parent_issue_id: string | null;
}

/**
 * What keeps a feature list from being confirmed: it must exist and be exactly
 * one level under the requirement. Requirements and tasks belong to the later
 * breakdown stage, not under a feature here.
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

/** A second-level product requirement, as the granularity gate reads it. */
export interface RequirementListItem {
  id: string;
  identifier: string;
  title: string;
  parent_issue_id: string | null;
}

/**
 * What keeps the requirement split from being confirmed (MULT-46): every
 * second-level product requirement must hang under a first-level feature, and
 * every feature must have at least one. A requirement parented to the root or
 * to another requirement is at the wrong level and would break the coverage
 * check that reads this level.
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

export interface FeatureRow extends FeatureListItem {
  /** 1 for a first-level feature, 2 for a requirement under it. */
  depth: number;
  status: string;
  statusCategory: string | null;
}

/**
 * The requirement tree as the board draws it: the root's features first, each
 * followed by the requirements split out of it, so a reader sees the parent
 * and child together instead of a flat list.
 */
export function featureRows(issues: readonly Issue[], rootIssueId: string): FeatureRow[] {
  const byParent = new Map<string, Issue[]>();
  for (const issue of issues) {
    if (!issue.parent_issue_id) continue;
    const siblings = byParent.get(issue.parent_issue_id) ?? [];
    siblings.push(issue);
    byParent.set(issue.parent_issue_id, siblings);
  }
  for (const siblings of byParent.values()) {
    siblings.sort((left, right) => left.identifier.localeCompare(right.identifier));
  }
  const rows: FeatureRow[] = [];
  const seen = new Set<string>();
  const walk = (parentId: string, depth: number) => {
    for (const child of byParent.get(parentId) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      rows.push({
        id: child.id,
        identifier: child.identifier,
        title: child.title,
        parent_issue_id: child.parent_issue_id ?? null,
        depth,
        status: child.status,
        statusCategory: child.status_category ?? null,
      });
      walk(child.id, depth + 1);
    }
  };
  walk(rootIssueId, 1);
  return rows;
}

/** Roles a stage or a gate needs and the workspace does not have. */
export function missingRolesForStage(
  id: PipelineStageId | PipelineGateId,
  agents: Partial<PipelineAgents>,
): PipelineAgentRole[] {
  const stages = GATE_IDS.has(id)
    ? stagesUnlockedBy(id as PipelineGateId)
    : [stageOf(id as PipelineStageId)];
  const missing: PipelineAgentRole[] = [];
  for (const stage of stages) {
    if (stage.role && !agents[stage.role] && !missing.includes(stage.role)) {
      missing.push(stage.role);
    }
  }
  return missing;
}

export interface PipelineDraft {
  title: string;
  targetUsers: string;
  scenario: string;
  source: RequirementSource;
  priority: IssuePriority;
  targetVersion: string;
  /** What the human already has: interview notes, links, data. */
  materials: string;
}

function issueMention(identifier: string): string {
  return `[${identifier}](mention://issue/${identifier})`;
}

/** The research brief: what the human knows, and what the researcher must answer. */
export function briefDocContent(draft: PipelineDraft, issueIdentifier: string | null): string {
  const lines = [
    `# ${draft.title} 调研简报`,
    "",
    `- 需求项：${issueIdentifier ? issueMention(issueIdentifier) : "待创建"}`,
    `- 目标用户：${draft.targetUsers.trim() || "待补充"}`,
    `- 场景：${draft.scenario.trim() || "待补充"}`,
    `- 来源：${draft.source}`,
    `- 目标版本：${draft.targetVersion.trim() || "待定"}`,
    "",
    "## 人工材料",
    "",
    draft.materials.trim() || "（暂无，Researcher 需联网检索补齐）",
    "",
    "## 调研问题",
    "",
    "1. 目标用户在当前场景下的真实痛点是什么？",
    "2. 现有方案为什么不够用？有哪些替代做法？",
    "3. 有哪些约束（合规、性能、依赖）会限制方案？",
    "",
    "## 期望产出",
    "",
    `- 在「${POOL_FOLDER_TITLE} / ${RESEARCH_FOLDER_TITLE}」目录下产出《${draft.title} 原始调研》Doc`,
    "- 每条外部结论附来源链接与可信度（高 / 中 / 低）",
    "",
  ];
  return lines.join("\n");
}

/** The requirement issue body: inputs, products and the registration contract. */
export function pipelineIssueDescription(draft: PipelineDraft, brief: DocRef): string {
  const lines = [
    `调研简报：${docMention(brief)}`,
    `目标用户：${draft.targetUsers.trim() || "待补充"}`,
    `场景：${draft.scenario.trim() || "待补充"}`,
    `来源：${draft.source}`,
  ];
  if (draft.targetVersion.trim()) lines.push(`目标版本：${draft.targetVersion.trim()}`);
  if (draft.materials.trim()) lines.push(`人工材料：${draft.materials.trim()}`);
  lines.push(
    "",
    "## 流水线",
    "",
    PIPELINE_STAGES.map((stage, index) => `${index + 1}. ${stage.title} — ${stage.summary}`).join(
      "\n",
    ),
    "",
    "## 产物登记约定",
    "",
    "每个阶段完成后，在本 Issue 评论登记产物，页面据此推进阶段：",
    "",
    "```",
    "<!-- pipeline:artifact stage=<阶段 id> -->",
    "<产物名>：[<Doc 标题>](mention://doc/<doc id>)",
    "```",
    "",
  );
  return lines.join("\n");
}

export interface PipelineFolders {
  pool?: DocFolder;
  research?: DocFolder;
  prd?: DocFolder;
  design?: DocFolder;
  /** Created on demand when the 4A stage first runs, so it may be missing. */
  architecture?: DocFolder;
}

/** The seeded 需求池 folders; empty when the workspace was never seeded. */
export function resolvePipelineFolders(tree: DocTree | undefined): PipelineFolders {
  const pool = tree?.folders.find(
    (folder) => folder.title === POOL_FOLDER_TITLE && !folder.parentId,
  );
  if (!pool) return {};
  const child = (title: string) =>
    tree?.folders.find((folder) => folder.title === title && folder.parentId === pool.id);
  return {
    pool,
    research: child(RESEARCH_FOLDER_TITLE),
    prd: child(PRD_FOLDER_TITLE),
    design: child(DESIGN_FOLDER_TITLE),
    architecture: child(ARCHITECTURE_FOLDER_TITLE),
  };
}

const ROLE_BY_AGENT_NAME: Record<string, PipelineAgentRole> = {
  Researcher: "researcher",
  ProductManager: "productManager",
  Designer: "designer",
  Architect: "architect",
};

/** The agent each role is looked up by, and the name the page shows. */
export const ROLE_AGENT_NAME: Record<PipelineAgentRole, string> = {
  researcher: "Researcher",
  productManager: "ProductManager",
  designer: "Designer",
  architect: "Architect",
};

/** Pipeline roles by agent name; an archived agent does not count. */
export function resolvePipelineAgents(
  agents: readonly { id: string; name: string; archived_at?: string | null }[],
): PipelineAgents {
  const resolved: PipelineAgents = {
    researcher: undefined,
    productManager: undefined,
    designer: undefined,
    architect: undefined,
  };
  for (const agent of agents) {
    if (agent.archived_at) continue;
    const role = ROLE_BY_AGENT_NAME[agent.name];
    if (role && !resolved[role]) resolved[role] = { id: agent.id, name: agent.name };
  }
  return resolved;
}

/** The first doc a text links to, or null when it links none. */
export function firstDocMention(text: string | null | undefined): DocRef | null {
  if (!text) return null;
  const match = DOC_MENTION.exec(text);
  return match ? { id: match[2]!, title: match[1]! } : null;
}

/**
 * The pipeline page's own address. `packages/core/paths` has no builder for a
 * customization route, so the page builds its own the same way: a
 * workspace-scoped path with every segment encoded.
 */
export function pipelinePath(slug: string, issueId?: string | null): string {
  const base = `/${encodeURIComponent(slug)}/requirements/pipeline`;
  return issueId ? `${base}/${encodeURIComponent(issueId)}` : base;
}

