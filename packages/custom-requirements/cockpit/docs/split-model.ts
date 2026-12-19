/**
 * MULT-149 P2: L0→L1 package split rules, lightweight channel selection and
 * gate→status sync planning for the requirement workbench.
 */

export type RequirementLevel = "L0" | "L1" | "L2";

export const REQUIREMENT_LEVELS: readonly RequirementLevel[] = ["L0", "L1", "L2"];

export const REQUIRED_NFRS = [
  "功能性",
  "性能效率",
  "兼容性",
  "易用性",
  "可靠性",
  "信息安全性",
] as const;

export interface SplitChild {
  title: string;
  level?: string;
  scope?: string;
  exclusions?: readonly string[];
  independentAcceptance?: boolean;
  independentDelivery?: boolean;
  affectedQualityAttributes?: readonly string[];
  technicalLayer?: string;
}

export interface PackageSplitInput {
  rootLevel?: string;
  scope?: string;
  exclusions?: readonly string[];
  nfrs?: readonly string[];
  children: readonly SplitChild[];
}

export interface G2SplitSignoff {
  splitListConfirmed?: boolean;
  investChecked?: boolean;
}

const TECHNICAL_LAYER_KEYWORDS = [
  "前端",
  "后端",
  "数据库",
  "服务端",
  "接口层",
  "UI层",
  "API层",
  "测试层",
  "运维层",
  "中间件",
];

function technicalLayerSplit(child: SplitChild): boolean {
  if ((child.technicalLayer ?? "").trim()) return true;
  const text = `${child.title ?? ""} ${child.scope ?? ""}`;
  return TECHNICAL_LAYER_KEYWORDS.some((keyword) => text.includes(keyword));
}

export function splitProblems(input: PackageSplitInput): string[] {
  const problems: string[] = [];
  if ((input.rootLevel ?? "").trim() !== "L0") {
    problems.push("L0 拆分根需求层级必须为 L0");
  }
  if (!(input.scope ?? "").trim()) problems.push("G2 拆分需要明确范围");
  if (!(input.exclusions ?? []).length) problems.push("G2 拆分需要明确排除项");
  const nfrs = input.nfrs ?? [];
  const missingNfrs = REQUIRED_NFRS.filter((nfr) => !nfrs.includes(nfr));
  if (missingNfrs.length > 0) {
    problems.push(`L0 必须填写 NFR 六项，缺少：${missingNfrs.join("、")}`);
  }
  if (!input.children.length) problems.push("G2 至少拆出 1 个 L1 子 Issue");
  for (const child of input.children) {
    const title = (child.title ?? "").trim();
    if (!title) {
      problems.push("L1 子项标题不能为空");
      continue;
    }
    if ((child.level ?? "").trim() !== "L1") {
      problems.push(`子项「${title}」层级必须为 L1 Feature/Story`);
    }
    if (!child.independentAcceptance || !child.independentDelivery) {
      problems.push(`子项「${title}」不满足 INVEST：必须可独立验收、可独立交付`);
    }
    if (technicalLayerSplit(child)) {
      problems.push(`禁止按技术层拆分「${title}」`);
    }
    const attributes = child.affectedQualityAttributes ?? [];
    if (!attributes.length) {
      problems.push(`L1「${title}」必须标注继承的受影响质量属性`);
    }
    for (const attribute of attributes) {
      if (!(REQUIRED_NFRS as readonly string[]).includes(attribute) || !nfrs.includes(attribute)) {
        problems.push(`L1「${title}」的受影响质量属性「${attribute}」不在 L0 NFR 六项内`);
      }
    }
  }
  return problems;
}

export function g2SplitProblems(input: PackageSplitInput, signoff: G2SplitSignoff): string[] {
  const problems = splitProblems(input);
  if (!signoff.splitListConfirmed) problems.push("G2 未签认拆分清单");
  if (!signoff.investChecked) problems.push("G2 未记录 INVEST 检查结果");
  return problems;
}

export type WorkflowChannel = "standard" | "lightweight";

export const STANDARD_CHANNEL_WORKFLOW_NAME = "标准研发通道";
export const LIGHTWEIGHT_CHANNEL_WORKFLOW_NAME = "轻量研发通道";

export function selectChannel(
  requirementType: string | null | undefined,
  labels: readonly string[] = [],
): WorkflowChannel {
  if ((requirementType ?? "").trim() === "轻量") return "lightweight";
  for (const label of labels) {
    const trimmed = label.trim().toLowerCase();
    if (trimmed === "轻量" || trimmed === "lightweight" || trimmed.includes("轻量")) {
      return "lightweight";
    }
  }
  return "standard";
}

export function channelWorkflowName(channel: WorkflowChannel): string {
  return channel === "lightweight" ? LIGHTWEIGHT_CHANNEL_WORKFLOW_NAME : STANDARD_CHANNEL_WORKFLOW_NAME;
}

export function analysisGateAllowed(requirementType: string | null | undefined, gateId: string): boolean {
  const gate = gateId.trim();
  if ((requirementType ?? "").trim() === "轻量") return gate === "gate_4";
  return gate === "gate_2" || gate === "gate_3" || gate === "gate_4" || gate === "gate_5";
}

export interface GateSyncNode {
  id: string;
  level?: string;
}

export interface GateStatusWrite {
  id: string;
  status: string;
}

const GATE_STATUS_KEYS: Record<string, string> = {
  gate_2: "gate_2",
  gate_3: "gate_3",
  gate_4: "gate_4",
  gate_5: "gate_5",
};

function syncsAsL1(level: string | undefined): boolean {
  const trimmed = (level ?? "").trim();
  return trimmed === "" || trimmed === "L1";
}

export function planGateSync(
  requirementType: string | null | undefined,
  gateId: string,
  root: GateSyncNode,
  children: readonly GateSyncNode[],
): GateStatusWrite[] {
  const gate = gateId.trim();
  const writes: GateStatusWrite[] = [];
  if ((requirementType ?? "").trim() === "轻量") {
    if (gate !== "gate_4") return [];
    if (root.id) writes.push({ id: root.id, status: "station_7" });
    for (const child of children) {
      if (child.id && syncsAsL1(child.level)) writes.push({ id: child.id, status: "station_7" });
    }
    return writes;
  }
  const target = GATE_STATUS_KEYS[gate];
  if (!target) return [];
  if (root.id) writes.push({ id: root.id, status: target });
  for (const child of children) {
    if (!child.id || !syncsAsL1(child.level)) continue;
    writes.push({ id: child.id, status: gate === "gate_5" ? "station_6" : target });
  }
  return writes;
}

export const LIGHTWEIGHT_DESIGN_TEMPLATE = `# [需求名称] 轻量设计稿

- 项目：
- 关联需求：
- 文档类型：PRD
- 状态/版本说明：AI 草稿

## 正文

### REQ-001 [需求条目]
- 验收标准：
  - GWT-001：Given [前置条件] When [触发动作] Then [可验证结果]
- 关键状态：
  - 正常：
  - 空状态：
  - 加载中：
  - 异常：
  - 边界：
- 契约字段：
  - 字段名 | 控件类型 | 校验约束 | 来源知识条目
`;

export function lightweightDesignProblems(content: string | null | undefined): string[] {
  const text = content ?? "";
  const problems: string[] = [];
  if (!/^#{2,6}\s+(?:REQ|SPEC)-\d+/m.test(text)) problems.push("轻量设计稿缺少 REQ 需求条目");
  if (!text.includes("验收标准")) problems.push("轻量设计稿缺少验收标准");
  for (const state of ["正常", "空状态", "加载中", "异常", "边界"]) {
    if (!text.includes(state)) problems.push(`轻量设计稿缺少关键态：${state}`);
  }
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((line) => /^\s*[-*+]\s*契约字段\s*[：:]\s*$/.test(line));
  if (start < 0) {
    problems.push("轻量设计稿缺少内嵌契约字段");
  } else {
    const hasRow = lines.slice(start + 1).some((line) => {
      const bullet = /^\s*[-*+]\s+(.+)$/.exec(line);
      if (!bullet) return false;
      const value = (bullet[1] ?? "").trim();
      return Boolean(value) && !value.startsWith("字段名");
    });
    if (!hasRow) problems.push("轻量设计稿的契约字段为空");
  }
  return problems;
}
