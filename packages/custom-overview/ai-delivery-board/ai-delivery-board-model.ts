import type { CompanyUsageModel } from "@multica/core/company-usage";

export type AiDeliveryAgentStatus = "online" | "idle";

export type AiDeliveryTone =
  | "green"
  | "amber"
  | "blue"
  | "red"
  | "cyan"
  | "teal"
  | "purple"
  | "blue-red";

export interface AiDeliveryAgent {
  id?: string;
  name: string;
  /** System avatar_url: /api/agent-avatars/v1/*.png, emoji:xxx or null. */
  avatarUrl: string | null;
  status: AiDeliveryAgentStatus;
}

export interface AiDeliveryKpiSide {
  label: string;
  value?: string;
  tone?: "green" | "spark";
}

export interface AiDeliveryKpi {
  key: string;
  label: string;
  hint?: string;
  value: string;
  unit?: string;
  icon: string;
  tone: AiDeliveryTone;
  side: AiDeliveryKpiSide[];
  ring?: number | null;
  spark?: number[];
}

export interface AiDeliveryStageNavStage {
  key: string;
  name: string;
  meta: string;
  tone: AiDeliveryTone;
}

export interface AiDeliveryStageNavLink {
  from: number;
  to: number;
  label: string;
  tone: AiDeliveryTone;
}

export interface AiDeliveryStageNav {
  title: string;
  online: string;
  stages: AiDeliveryStageNavStage[];
  links: AiDeliveryStageNavLink[];
}

export interface AiDeliveryFlowLabel {
  id: "req-doc" | "design-spec" | "mr-test" | "bug-return" | "merge-delivery";
  text: string;
}

export interface AiDeliveryStageInput {
  name: string;
  count: string;
  tone: "green" | "amber";
}

export interface AiDeliveryStageAgent extends AiDeliveryAgent {
  desc: string;
  done?: boolean;
}

export interface AiDeliveryStageOutput {
  title: string;
  meta: string;
  checks: string[];
  confirm?: string;
}

export interface AiDeliveryStage {
  key: string;
  title: string;
  subtitle: string;
  tone: "green" | "amber";
  agentCount: string;
  status: string;
  inputsTitle: string;
  inputs: AiDeliveryStageInput[];
  agents: AiDeliveryStageAgent[];
  output: AiDeliveryStageOutput;
}

export interface AiDeliveryHub {
  title: string;
  subtitle: string;
  avatarUrl: string | null;
  status: AiDeliveryAgentStatus;
  autoPull: string;
  stats: { value: string; label: string }[];
  meta: string;
  queueTitle: string;
  queue: { id: string; name: string }[];
}

export interface AiDeliveryWorkStep {
  name: string;
  done: boolean;
  active?: boolean;
}

export interface AiDeliveryWorkItem {
  label: string;
  id: string;
  name: string;
  meta: string;
  avatarUrl: string | null;
  status: AiDeliveryAgentStatus;
  progress: number;
  steps: AiDeliveryWorkStep[];
  log: string;
}

export interface AiDeliveryWorkGroup {
  key: string;
  title: string;
  subtitle: string;
  tone: "blue" | "red";
  status: string;
  agentCount?: string;
  items: AiDeliveryWorkItem[];
}

export interface AiDeliveryGate {
  title: string;
  subtitle: string;
  checks: { name: string; desc: string }[];
  footer: string;
  recent?: { sha: string; state: string; time: string }[];
}

export interface AiDeliveryTestAgent extends AiDeliveryAgent {
  queue: string;
  desc: string;
}

export interface AiDeliveryTestStage {
  key: string;
  title: string;
  subtitle: string;
  tone: "cyan";
  agentCount: string;
  status: string;
  agents: AiDeliveryTestAgent[];
  coverage: { value: number; label: string }[];
  coverageTitle?: string;
}

export interface AiDeliveryDeliveryStage {
  key: string;
  title: string;
  subtitle: string;
  tone: "green";
  status: string;
  counts: { value: string; label: string }[];
  summaryTitle: string;
  summaryChecks: string[];
  recentMerges?: { id: string; title: string; time: string }[];
  progress?: number;
  progressLabel?: string;
  agentCount?: string;
}

export interface AiDeliveryClosureRule {
  no: { badge: string; text: string };
  yes: { badge: string; text: string };
}

export interface AiDeliveryEvent {
  time: string;
  actor: string;
  text: string;
  tag: string;
  tone: "blue" | "green" | "amber" | "red";
}

export interface AiDeliveryWorkspaceOption {
  id: string;
  name: string;
}

export interface AiDeliverySnapshot {
  generatedAt: string;
  workspace?: string;
  workspaces?: AiDeliveryWorkspaceOption[];
  period?: string;
  summary?: string;
  workspaceTotal: number;
  kpis: AiDeliveryKpi[];
  stageNav: AiDeliveryStageNav;
  flowLabels: AiDeliveryFlowLabel[];
  pipeline: {
    loopShell: { title: string; subtitle: string };
    requirement: AiDeliveryStage;
    design: AiDeliveryStage;
    hub: AiDeliveryHub;
    dev: AiDeliveryWorkGroup;
    fix: AiDeliveryWorkGroup;
    ci: AiDeliveryGate;
    test: AiDeliveryTestStage;
    delivery: AiDeliveryDeliveryStage;
    closureRule: AiDeliveryClosureRule;
  };
  events: AiDeliveryEvent[];
  /** Model usage rows used by the client to price today's and the total cost. */
  modelsToday?: CompanyUsageModel[];
  modelsTotal?: CompanyUsageModel[];
  todayMerged?: number;
}

export const AI_DELIVERY_AUTO_REFRESH_MS = 180_000;

export function isOnlineStatus(status: AiDeliveryAgentStatus): boolean {
  return status === "online";
}
