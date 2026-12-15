export const CANVAS_WIDTH = 1000;
export const CANVAS_HEIGHT = 480;
export const MIN_ZOOM = 0.55;
export const MAX_ZOOM = 1.35;
export const INITIAL_ZOOM = 0.82;

export type PhaseId = "requirements" | "development" | "release" | "retrospective";
export type NodeId = "leader" | "architect" | "developer" | "reviewer" | "qa" | "build";
export type NodeStatus = "completed" | "running" | "waiting" | "locked";
export type NodeIcon = NodeId;
export type ArtifactKind = "plan" | "design" | "code" | "review" | "test" | "build";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Artifact {
  kind: ArtifactKind;
  title: string;
}

export interface EvidenceEvent {
  time: string;
  text: string;
}

export interface DeliveryNode extends Rect {
  id: NodeId;
  title: string;
  role: string;
  status: NodeStatus;
  icon: NodeIcon;
  progress: number;
  timing?: string;
  statusDetail: string;
  input: string;
  outputs: readonly Artifact[];
  acceptance: readonly string[];
  evidence: readonly EvidenceEvent[];
  run: string;
}

export interface DeliveryEdge {
  id: string;
  from: NodeId | "gate";
  to: NodeId | "gate" | "release";
  path: string;
  kind: "main" | "return" | "output";
  label?: string;
  labelX?: number;
  labelY?: number;
}

export interface DeliveryPhase {
  id: PhaseId;
  title: string;
  status: NodeStatus;
  progress: number;
  metric?: string;
  detail: string;
}

export interface DeliveryPhaseEdge {
  id: string;
  from: PhaseId;
  to: PhaseId;
  kind: "main" | "return";
}

export const DEVELOPMENT_PHASE: DeliveryPhase = {
  id: "development",
  title: "研发",
  status: "running",
  progress: 68,
  detail: "QA 验证中",
};

export const DELIVERY_PHASES: readonly DeliveryPhase[] = [
  { id: "requirements", title: "需求", status: "completed", progress: 100, metric: "12/12", detail: "验收标准已冻结" },
  DEVELOPMENT_PHASE,
  { id: "release", title: "上线", status: "waiting", progress: 0, metric: "0/3", detail: "等待候选构建" },
  { id: "retrospective", title: "复盘", status: "locked", progress: 0, metric: "—", detail: "等待上线终验" },
];

export const DELIVERY_PHASE_EDGES: readonly DeliveryPhaseEdge[] = [
  { id: "requirements-development", from: "requirements", to: "development", kind: "main" },
  { id: "development-release", from: "development", to: "release", kind: "main" },
  { id: "release-retrospective", from: "release", to: "retrospective", kind: "main" },
  { id: "release-development-return", from: "release", to: "development", kind: "return" },
];

export const DELIVERY_NODES: readonly DeliveryNode[] = [
  {
    id: "leader",
    title: "Leader",
    role: "交付编排",
    status: "completed",
    icon: "leader",
    x: 20,
    y: 180,
    width: 150,
    height: 104,
    progress: 100,
    timing: "08m",
    statusDetail: "拆解完成",
    input: "冻结的需求基线与 12 项验收标准",
    outputs: [
      { kind: "plan", title: "实施拆解" },
      { kind: "plan", title: "角色责任矩阵" },
      { kind: "plan", title: "依赖与返工规则" },
    ],
    acceptance: ["架构与实现可以并行启动", "每个节点都有可验证产物"],
    evidence: [
      { time: "09:12", text: "需求基线校验完成" },
      { time: "09:20", text: "研发 DAG 实例化" },
    ],
    run: "run-lead-2408",
  },
  {
    id: "architect",
    title: "Architect",
    role: "设计与验收",
    status: "completed",
    icon: "architect",
    x: 215,
    y: 52,
    width: 168,
    height: 104,
    progress: 100,
    timing: "34m",
    statusDetail: "设计已冻结",
    input: "跨端一致性与断线恢复约束",
    outputs: [
      { kind: "design", title: "已读位置协议" },
      { kind: "design", title: "冲突合并策略" },
      { kind: "design", title: "验收用例映射" },
    ],
    acceptance: ["三端使用同一版本向量", "断线重连不丢失已读位置"],
    evidence: [
      { time: "09:26", text: "提交已读位置协议 v3" },
      { time: "09:54", text: "设计基线冻结" },
    ],
    run: "run-arch-2416",
  },
  {
    id: "developer",
    title: "Developer",
    role: "实现与联调",
    status: "completed",
    icon: "developer",
    x: 215,
    y: 292,
    width: 190,
    height: 104,
    progress: 100,
    timing: "2h 18m",
    statusDetail: "第 2 轮实现完成",
    input: "已读位置协议、冲突合并策略与验收用例",
    outputs: [
      { kind: "code", title: "MR !184" },
      { kind: "code", title: "三端同步适配器" },
      { kind: "code", title: "断线恢复联调记录" },
    ],
    acceptance: ["Web、桌面、移动端已读位置一致", "弱网恢复后在 3 秒内收敛"],
    evidence: [
      { time: "10:18", text: "完成三端已读位置适配" },
      { time: "11:42", text: "吸收评审意见并更新 MR !184" },
      { time: "12:06", text: "实现节点证据签名完成" },
    ],
    run: "run-dev-2439",
  },
  {
    id: "reviewer",
    title: "Reviewer",
    role: "独立评审",
    status: "completed",
    icon: "reviewer",
    x: 455,
    y: 52,
    width: 168,
    height: 104,
    progress: 100,
    timing: "26m",
    statusDetail: "退回 1 次后通过",
    input: "设计基线、MR !184 与验收标准",
    outputs: [
      { kind: "review", title: "独立评审报告" },
      { kind: "review", title: "风险处置记录" },
      { kind: "review", title: "评审通过签名" },
    ],
    acceptance: ["实现覆盖全部设计约束", "首轮 2 项并发风险均有回归证据"],
    evidence: [
      { time: "11:08", text: "首轮退回：补充并发回归" },
      { time: "12:18", text: "复审通过，风险全部关闭" },
    ],
    run: "run-review-2447",
  },
  {
    id: "qa",
    title: "QA",
    role: "质量验证",
    status: "running",
    icon: "qa",
    x: 455,
    y: 292,
    width: 168,
    height: 104,
    progress: 67,
    timing: "12 / 18",
    statusDetail: "弱网场景验证中",
    input: "候选代码、验收用例与独立评审报告",
    outputs: [
      { kind: "test", title: "三端兼容矩阵" },
      { kind: "test", title: "弱网恢复报告" },
      { kind: "test", title: "质量门禁签名（待生成）" },
    ],
    acceptance: ["18 项端到端用例全部通过", "三端断线恢复结果一致"],
    evidence: [
      { time: "12:24", text: "桌面与 Web 用例 12 项通过" },
      { time: "12:31", text: "移动端弱网场景执行中" },
    ],
    run: "run-qa-2452",
  },
  {
    id: "build",
    title: "候选构建",
    role: "交付汇合点",
    status: "locked",
    icon: "build",
    x: 790,
    y: 158,
    width: 170,
    height: 150,
    progress: 50,
    statusDetail: "等待 QA 质量签名",
    input: "独立评审签名与 QA 质量签名",
    outputs: [
      { kind: "build", title: "不可变构建镜像" },
      { kind: "build", title: "SBOM" },
      { kind: "build", title: "发布证据包（待生成）" },
    ],
    acceptance: ["评审与 QA 签名同时有效", "构建可追溯到需求与全部证据"],
    evidence: [
      { time: "12:18", text: "独立评审签名已就位" },
      { time: "—", text: "等待 QA 质量签名" },
    ],
    run: "build-candidate-018",
  },
];

export const DELIVERY_EDGES: readonly DeliveryEdge[] = [
  { id: "leader-architect", from: "leader", to: "architect", kind: "main", path: "M 170 214 C 194 214, 186 104, 215 104", label: "设计基线", labelX: 174, labelY: 136 },
  { id: "leader-developer", from: "leader", to: "developer", kind: "main", path: "M 170 250 C 194 250, 186 344, 215 344", label: "实现拆解", labelX: 174, labelY: 390 },
  { id: "architect-reviewer", from: "architect", to: "reviewer", kind: "main", path: "M 383 104 L 455 104", label: "设计约束", labelX: 391, labelY: 88 },
  { id: "developer-reviewer", from: "developer", to: "reviewer", kind: "main", path: "M 405 322 C 442 322, 410 148, 455 132", label: "MR !184", labelX: 410, labelY: 222 },
  { id: "developer-qa", from: "developer", to: "qa", kind: "main", path: "M 405 344 L 455 344", label: "验收用例", labelX: 407, labelY: 370 },
  { id: "reviewer-gate", from: "reviewer", to: "gate", kind: "main", path: "M 623 104 C 676 104, 646 224, 690 232" },
  { id: "qa-gate", from: "qa", to: "gate", kind: "main", path: "M 623 344 C 676 344, 646 264, 690 256" },
  { id: "gate-build", from: "gate", to: "build", kind: "main", path: "M 726 244 L 790 244" },
  { id: "reviewer-return", from: "reviewer", to: "developer", kind: "return", path: "M 500 156 C 480 220, 430 214, 360 292", label: "评审退回", labelX: 445, labelY: 205 },
  { id: "qa-return", from: "qa", to: "developer", kind: "return", path: "M 540 396 C 530 458, 395 458, 342 396", label: "验证退回", labelX: 420, labelY: 452 },
  { id: "build-release", from: "build", to: "release", kind: "output", path: "M 960 244 L 990 244" },
];

export function getDeliveryNode(id: NodeId): DeliveryNode {
  const node = DELIVERY_NODES.find((candidate) => candidate.id === id) ?? DELIVERY_NODES[0];
  if (!node) throw new Error("Delivery graph requires at least one node");
  return node;
}

export const CANDIDATE_GATE_NODE_IDS = ["reviewer", "qa"] as const;

export interface CandidateGate {
  reviewerPassed: boolean;
  qaPassed: boolean;
  passedCount: number;
  totalCount: number;
  unlocked: boolean;
}

export const GATE_LAYOUT = {
  box: { x: 690, y: 216, width: 56, height: 56 },
  label: { x: 650, y: 282, width: 144 },
  releaseLabel: { x: 943, y: 218 },
} as const;

export function getCandidateGate(nodes: readonly DeliveryNode[]): CandidateGate {
  const passedGates = new Set(
    CANDIDATE_GATE_NODE_IDS.filter((id) => nodes.find((node) => node.id === id)?.status === "completed"),
  );
  return {
    reviewerPassed: passedGates.has("reviewer"),
    qaPassed: passedGates.has("qa"),
    passedCount: passedGates.size,
    totalCount: CANDIDATE_GATE_NODE_IDS.length,
    unlocked: passedGates.size === CANDIDATE_GATE_NODE_IDS.length,
  };
}

export function isDirectlyConnectedEdge(
  edge: DeliveryEdge,
  selected: NodeId,
): edge is DeliveryEdge & { from: NodeId; to: NodeId } {
  return (
    (edge.from === selected && edge.to !== "gate" && edge.to !== "release") ||
    (edge.to === selected && edge.from !== "gate")
  );
}

export function getConnectedNodeIds(selected: NodeId) {
  const connected = new Set<NodeId>([selected]);
  for (const edge of DELIVERY_EDGES) {
    if (!isDirectlyConnectedEdge(edge, selected)) continue;
    connected.add(edge.from);
    connected.add(edge.to);
  }
  return connected;
}

export function clampZoom(value: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

export function getFitZoom(availableWidth: number) {
  return clampZoom(Math.min(1, availableWidth / CANVAS_WIDTH));
}
