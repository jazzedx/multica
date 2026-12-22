import { parseYaml, type YamlValue } from "./yaml-lite.ts";
import {
  LINEAR_PROJECT_ID,
  LINEAR_STATIONS,
  LINEAR_WORKFLOW_ID,
  LINEAR_WORKFLOW_NAME,
  type HandlerType,
  type StationSpec,
} from "./workflow.ts";

const HANDLER_TYPES: readonly HandlerType[] = ["none", "agent", "member", "squad"];
const EVIDENCE_TYPES = new Set(["implementation", "review", "gate", "merge"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WorkflowMeta {
  id: string;
  name: string;
  projectId: string;
  revision: string;
}

/**
 * Project-resolved workflow used by the control loop. Stages, handlers, routes
 * and gate flags all come from the workflow contract, never from a fixed
 * project-specific status list.
 */
export interface ResolvedWorkflow extends WorkflowMeta {
  readonly stations: readonly StationSpec[];
  stationForStatus(status: string): StationSpec | undefined;
  nextStatusFor(status: string): string | undefined;
  backStatusFor(status: string): string | undefined;
  nextStationAgentForStatus(status: string): string | undefined;
  stationInstructions(status: string): string | undefined;
}

export type WorkflowResolution =
  | { ok: true; workflow: ResolvedWorkflow }
  | { ok: false; errors: string[] };

export interface ResolveWorkflowOptions {
  /** Project the workflow is being resolved for; enforces `workflow.project_id == project.id`. */
  projectId?: string | null;
  revision?: string | null;
}

export interface WorkflowRevisionInput {
  source: string;
  revision: string;
}

export interface ProjectBinding {
  id: string;
  workflow_id?: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

export function createResolvedWorkflow(
  meta: WorkflowMeta,
  stations: readonly StationSpec[],
): ResolvedWorkflow {
  const byStatus = new Map(stations.map((station) => [station.status_key, station]));
  const stationForStatus = (status: string): StationSpec | undefined => byStatus.get(status);
  return {
    ...meta,
    stations,
    stationForStatus,
    nextStatusFor: (status) => stationForStatus(status)?.next_status_key,
    backStatusFor: (status) => stationForStatus(status)?.back_status_key,
    nextStationAgentForStatus: (status) => {
      const nextKey = stationForStatus(status)?.next_status_key;
      if (!nextKey) return undefined;
      const next = stationForStatus(nextKey);
      return next?.handler.type === "agent" ? next.handler.id : undefined;
    },
    stationInstructions: (status) => stationForStatus(status)?.instructions,
  };
}

/** The built-in contract used when a state branch has not published `workflow.yaml`. */
export const LINEAR_WORKFLOW: ResolvedWorkflow = createResolvedWorkflow(
  {
    id: LINEAR_WORKFLOW_ID,
    name: LINEAR_WORKFLOW_NAME,
    projectId: LINEAR_PROJECT_ID,
    revision: "builtin",
  },
  LINEAR_STATIONS,
);

export function workflowLookupOf(workflow?: ResolvedWorkflow): ResolvedWorkflow {
  return workflow ?? LINEAR_WORKFLOW;
}

/**
 * Validates a decoded `pipeline/workflow.yaml` mapping for a project: binding
 * (`workflow.project_id == project.id`), handler requirements, route targets
 * and manual-gate semantics. Returns the station catalog or every violation.
 */
export function resolveWorkflowMapping(
  mapping: Record<string, unknown>,
  options: ResolveWorkflowOptions = {},
): WorkflowResolution {
  const errors: string[] = [];
  const meta = isRecord(mapping.workflow) ? mapping.workflow : null;
  if (!meta) errors.push("workflow meta is missing");

  const id = meta ? asString(meta.id) : "";
  const name = meta ? asString(meta.name) : "";
  const projectId = meta ? asString(meta.project_id) : "";
  if (!id) errors.push("workflow.id is required");
  if (!name) errors.push("workflow.name is required");
  if (!projectId) {
    errors.push("workflow.project_id is required for project binding");
  } else if (!UUID_PATTERN.test(projectId)) {
    errors.push(`workflow.project_id must be a UUID: ${projectId}`);
  }
  const expectedProjectId = options.projectId?.trim();
  if (expectedProjectId && projectId && projectId !== expectedProjectId) {
    errors.push(
      `workflow.project_id ${projectId} does not match project ${expectedProjectId}`,
    );
  }

  const rawStatuses = mapping.statuses;
  const statusEntries = isRecord(rawStatuses) ? Object.entries(rawStatuses) : [];
  if (!isRecord(rawStatuses) || statusEntries.length === 0) {
    errors.push("workflow.statuses must declare at least one station");
  }

  const seen = new Set<string>();
  const drafts: Array<{ statusKey: string; record: Record<string, unknown> }> = [];
  for (const [rawKey, rawStatus] of statusEntries) {
    const statusKey = rawKey.trim();
    if (!statusKey) {
      errors.push("station status key is empty");
      continue;
    }
    if (seen.has(statusKey)) {
      errors.push(`duplicate station status key: ${statusKey}`);
      continue;
    }
    seen.add(statusKey);
    if (!isRecord(rawStatus)) {
      errors.push(`station ${statusKey} must be a mapping`);
      continue;
    }
    drafts.push({ statusKey, record: rawStatus });
  }

  for (const { statusKey, record } of drafts) {
    const station = asString(record.station);
    if (!station) errors.push(`station ${statusKey}: station name is required`);

    const handlerType = asString(record.handler_type) as HandlerType;
    if (!HANDLER_TYPES.includes(handlerType)) {
      errors.push(`station ${statusKey}: invalid handler_type`);
    }
    const handlerId = asString(record.handler_id);
    if (handlerType !== "none") {
      if (!handlerId) {
        errors.push(`station ${statusKey}: handler_id is required for ${handlerType} handler`);
      } else if (!UUID_PATTERN.test(handlerId)) {
        errors.push(`station ${statusKey}: handler_id must be a UUID`);
      }
    }

    for (const field of ["next_status_key", "back_status_key"] as const) {
      const target = record[field];
      if (target === undefined || target === null || target === "") continue;
      if (typeof target !== "string" || !target.trim()) {
        errors.push(`station ${statusKey}: ${field} must be a non-empty string`);
        continue;
      }
      if (target.trim() === statusKey) {
        errors.push(`station ${statusKey}: ${field} cannot point to itself`);
      } else if (!seen.has(target.trim())) {
        errors.push(`station ${statusKey}: ${field} references unknown status ${target.trim()}`);
      }
    }

    for (const field of ["confirm_before_advance", "skippable", "manual_gate"] as const) {
      if (record[field] !== undefined && typeof record[field] !== "boolean") {
        errors.push(`station ${statusKey}: ${field} must be a boolean`);
      }
    }

    const manualGate = record.manual_gate === true;
    if (manualGate && (handlerType !== "member" || !handlerId)) {
      errors.push(`station ${statusKey}: manual_gate requires a member handler with handler_id`);
    }

    const rawEvidence = record.evidence_required;
    const evidenceRequired: string[] = [];
    if (rawEvidence !== undefined && rawEvidence !== null) {
      if (!Array.isArray(rawEvidence)) {
        errors.push(`station ${statusKey}: evidence_required must be a list`);
      } else {
        for (const item of rawEvidence) {
          if (typeof item !== "string" || !item.trim()) {
            errors.push(`station ${statusKey}: evidence_required entries must be strings`);
            continue;
          }
          if (!EVIDENCE_TYPES.has(item.trim())) {
            errors.push(`station ${statusKey}: unknown evidence type ${item.trim()}`);
            continue;
          }
          if (evidenceRequired.includes(item.trim())) {
            errors.push(`station ${statusKey}: duplicate evidence type ${item.trim()}`);
            continue;
          }
          evidenceRequired.push(item.trim());
        }
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  // Earlier state branches published the linear contract without station
  // instructions; keep those dispatch instructions available until the
  // contract carries them explicitly.
  const builtinStation = (statusKey: string): StationSpec | undefined =>
    id === LINEAR_WORKFLOW_ID
      ? LINEAR_STATIONS.find((station) => station.status_key === statusKey)
      : undefined;

  const stations: StationSpec[] = drafts.map(({ statusKey, record }) => {
    const handlerType = asString(record.handler_type) as HandlerType;
    const handlerId = asString(record.handler_id);
    const nextStatus = asString(record.next_status_key);
    const backStatus = asString(record.back_status_key);
    const rawInstructions = typeof record.instructions === "string" ? record.instructions : "";
    return {
      status_key: statusKey,
      station: asString(record.station),
      handler: handlerType === "none" ? { type: "none" } : { type: handlerType, id: handlerId },
      ...(nextStatus ? { next_status_key: nextStatus } : {}),
      ...(backStatus ? { back_status_key: backStatus } : {}),
      confirm_before_advance: record.confirm_before_advance === true,
      skippable: record.skippable === true,
      evidence_required: Array.isArray(record.evidence_required)
        ? (record.evidence_required as unknown[]).map((item) => String(item).trim())
        : [],
      evidence_format: typeof record.evidence_format === "string" ? record.evidence_format : "",
      manual_gate: record.manual_gate === true,
      instructions: rawInstructions || builtinStation(statusKey)?.instructions || "",
    };
  });

  const revision = options.revision?.trim() || "unversioned";
  return {
    ok: true,
    workflow: createResolvedWorkflow({ id, name, projectId, revision }, stations),
  };
}

function decodeMapping(source: string): { ok: true; mapping: Record<string, unknown> } | { ok: false; errors: string[] } {
  let parsed: YamlValue;
  try {
    parsed = parseYaml(source);
  } catch (error) {
    return {
      ok: false,
      errors: [`workflow.yaml is not valid YAML: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
  if (!isRecord(parsed)) return { ok: false, errors: ["workflow.yaml root must be a mapping"] };
  return { ok: true, mapping: parsed };
}

/** Parses and validates a `pipeline/workflow.yaml` source for a project. */
export function parseWorkflowContract(
  source: string,
  options: ResolveWorkflowOptions = {},
): WorkflowResolution {
  const decoded = decodeMapping(source);
  if (!decoded.ok) return decoded;
  return resolveWorkflowMapping(decoded.mapping, options);
}

/**
 * Caches resolved workflows by `workflow_id + revision`, so the control loop
 * does not re-validate an unchanged contract on every tick while a new state
 * revision is picked up immediately. Project binding is still checked against
 * the cached entry for every call.
 */
export class WorkflowContractResolver {
  private readonly cache = new Map<string, ResolvedWorkflow>();

  get size(): number {
    return this.cache.size;
  }

  clear(): void {
    this.cache.clear();
  }

  resolveSource(input: WorkflowRevisionInput & { projectId?: string | null }): WorkflowResolution {
    const decoded = decodeMapping(input.source);
    if (!decoded.ok) return decoded;
    const meta = isRecord(decoded.mapping.workflow) ? decoded.mapping.workflow : null;
    const workflowId = meta ? asString(meta.id) : "";
    const revision = input.revision.trim();
    if (!revision) return { ok: false, errors: ["workflow revision is required"] };
    if (!workflowId) return { ok: false, errors: ["workflow.id is required"] };
    const key = `${workflowId}@${revision}`;
    const cached = this.cache.get(key);
    if (cached) {
      const expectedProjectId = input.projectId?.trim();
      if (expectedProjectId && cached.projectId !== expectedProjectId) {
        return {
          ok: false,
          errors: [`workflow.project_id ${cached.projectId} does not match project ${expectedProjectId}`],
        };
      }
      return { ok: true, workflow: cached };
    }
    const resolved = resolveWorkflowMapping(decoded.mapping, {
      ...(input.projectId ? { projectId: input.projectId } : {}),
      revision,
    });
    if (resolved.ok) this.cache.set(key, resolved.workflow);
    return resolved;
  }

  resolveProject(input: {
    project: ProjectBinding;
    workflows: readonly (WorkflowRevisionInput & { id: string })[];
  }): WorkflowResolution {
    const { project } = input;
    const workflowId = project.workflow_id?.trim();
    if (!workflowId) {
      return { ok: false, errors: [`project ${project.id} has no workflow_id binding`] };
    }
    const candidate = input.workflows.find((workflow) => workflow.id === workflowId);
    if (!candidate) {
      return { ok: false, errors: [`workflow ${workflowId} bound to project ${project.id} was not found`] };
    }
    return this.resolveSource({
      source: candidate.source,
      revision: candidate.revision,
      projectId: project.id,
    });
  }
}
