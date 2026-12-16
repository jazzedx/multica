import path from "node:path";
import type { TaskRole } from "../model.ts";

export const TASK_ROLES: readonly TaskRole[] = ["Planner", "Orchestrator", "Worker", "Reviewer"];

export interface BridgeConfig {
  host: string;
  port: number;
  workspaceDir: string;
  omacDir: string;
  omacBin?: string;
  multicaApiUrl?: string;
  multicaToken?: string;
  multicaWorkspaceSlug?: string;
  multicaWorkspaceId?: string;
  multicaProjectId?: string;
  multicaParentIssueId?: string;
  multicaAgents?: Partial<Record<TaskRole, string>>;
  multicaDefaultAgentId?: string;
  multicaTimeoutMs: number;
  allowedOrigins: string[];
  bridgeToken?: string;
  plannerBaseUrl?: string;
  plannerApiKey?: string;
  plannerModel?: string;
  plannerTimeoutMs?: number;
}

function optional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function readPort(value: string | undefined): number {
  if (!value) return 4399;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid OMAC_PORT: ${value}`);
  }
  return port;
}

function readPositiveInt(value: string | undefined, fallback: number, name: string): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid ${name}: ${value}`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
  const workspaceDir = path.resolve(optional(env.OMAC_WORKSPACE_DIR) ?? process.cwd());
  const omacDir = path.resolve(workspaceDir, optional(env.OMAC_DIR) ?? ".omac");
  const multicaAgents: Partial<Record<TaskRole, string>> = {};
  for (const role of TASK_ROLES) {
    const agentId = optional(env[`MULTICA_AGENT_${role.toUpperCase()}`]);
    if (agentId) multicaAgents[role] = agentId;
  }
  return {
    host: optional(env.OMAC_HOST) ?? "127.0.0.1",
    port: readPort(optional(env.OMAC_PORT)),
    workspaceDir,
    omacDir,
    omacBin: optional(env.OMAC_BIN),
    multicaApiUrl: (optional(env.MULTICA_API_URL) ?? optional(env.REMOTE_API_URL))?.replace(/\/+$/, ""),
    multicaToken: optional(env.MULTICA_TOKEN),
    multicaWorkspaceSlug: optional(env.MULTICA_WORKSPACE_SLUG),
    multicaWorkspaceId: optional(env.MULTICA_WORKSPACE_ID),
    multicaProjectId: optional(env.MULTICA_PROJECT_ID),
    multicaParentIssueId: optional(env.MULTICA_PARENT_ISSUE_ID),
    multicaAgents: Object.keys(multicaAgents).length > 0 ? multicaAgents : undefined,
    multicaDefaultAgentId: optional(env.MULTICA_AGENT_DEFAULT),
    multicaTimeoutMs: 8_000,
    allowedOrigins: (env.OMAC_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    bridgeToken: optional(env.OMAC_BRIDGE_TOKEN),
    plannerBaseUrl: optional(env.OMAC_PLANNER_BASE_URL),
    plannerApiKey: optional(env.OMAC_PLANNER_API_KEY),
    plannerModel: optional(env.OMAC_PLANNER_MODEL),
    plannerTimeoutMs: readPositiveInt(env.OMAC_PLANNER_TIMEOUT_MS, 30_000, "OMAC_PLANNER_TIMEOUT_MS"),
  };
}

export function isMulticaConfigured(config: BridgeConfig): boolean {
  return Boolean(
    config.multicaApiUrl &&
      config.multicaToken &&
      (config.multicaWorkspaceId || config.multicaWorkspaceSlug),
  );
}

/** Agent assigned to a contract task; explicit role mapping wins over the default. */
export function resolveMulticaAssignee(config: BridgeConfig, role: TaskRole): string | undefined {
  return config.multicaAgents?.[role] ?? config.multicaDefaultAgentId;
}

export function hasMulticaAssignee(config: BridgeConfig): boolean {
  return Boolean(config.multicaDefaultAgentId) ||
    Object.values(config.multicaAgents ?? {}).some((agentId) => Boolean(agentId));
}

/**
 * Built-in dispatch: with Multica credentials and at least one agent mapping,
 * synchronized contract issues are assigned to agents so Multica schedules the
 * runs itself. No external OMAC binary is involved.
 */
export function isMulticaDispatchConfigured(config: BridgeConfig): boolean {
  return isMulticaConfigured(config) && hasMulticaAssignee(config);
}
