/**
 * Pure helpers for resolving workflow bindings from the native APIs.
 *
 * `/api/issue-workflows` returns per-row `project_ids` and `is_default`, while
 * `/api/projects` holds the display titles. These helpers keep the console's
 * "active workflow" and "bound project" semantics aligned with the snapshot
 * projection (`workflowForIssue`: project-bound workflow wins, else Default).
 */

export interface NativeWorkflowBinding {
  id?: string;
  is_default?: boolean;
  project_ids?: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown): string => (typeof value === "string" ? value : "");

export function parseProjectIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    const id = asString(item);
    if (id) ids.push(id);
  }
  return ids;
}

/** Builds `project id -> title` from `/api/projects` (`{ projects: [...] }` or array). */
export function buildProjectTitleMap(body: unknown): Map<string, string> {
  const list = isRecord(body) && Array.isArray(body.projects)
    ? body.projects
    : Array.isArray(body)
      ? body
      : [];
  const titles = new Map<string, string>();
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = asString(item.id);
    if (!id) continue;
    titles.set(id, asString(item.title));
  }
  return titles;
}

/** Resolves a workflow's bound project display fields from its native `project_ids`. */
export function resolveWorkflowBinding(
  projectIds: readonly string[],
  titles: ReadonlyMap<string, string>,
): { project: string; project_id: string } {
  const unique: string[] = [];
  for (const raw of projectIds) {
    const id = asString(raw);
    if (id && !unique.includes(id)) unique.push(id);
  }
  if (unique.length === 0) return { project: "", project_id: "" };
  const labels = unique.map((id) => titles.get(id) || id);
  return { project: labels.join("、"), project_id: unique[0]! };
}

/**
 * Picks the workflow shown by default:
 * 1. explicit `?project_id=` match (native list order),
 * 2. first non-default workflow bound to at least one project,
 * 3. the default workflow,
 * 4. first entry in native order.
 */
export function selectActiveWorkflowId(
  workflows: readonly NativeWorkflowBinding[],
  requestedProjectId?: string | null,
): string {
  const requested = asString(requestedProjectId);
  if (requested) {
    const match = workflows.find((workflow) =>
      parseProjectIds(workflow.project_ids).includes(requested),
    );
    if (match) return asString(match.id);
  }
  const boundNonDefault = workflows.find(
    (workflow) =>
      workflow.is_default !== true && parseProjectIds(workflow.project_ids).length > 0,
  );
  if (boundNonDefault) return asString(boundNonDefault.id);
  const fallbackDefault = workflows.find((workflow) => workflow.is_default === true);
  if (fallbackDefault) return asString(fallbackDefault.id);
  return asString(workflows[0]?.id);
}
