/**
 * FlowPilot console "workspace" view contract.
 *
 * This view reads real Multica workspace projects and work items through the
 * console's own server endpoint. Multica work items (issues an agent or a
 * person works on directly) are not pipeline runs and never enter `runs/`.
 */

export type WorkspaceStatusCategory = "unstarted" | "started" | "done" | "closed";
export type WorkspaceStatusFilter = "all" | WorkspaceStatusCategory;

export interface WorkspaceInfo {
  id: string;
  name: string;
  slug: string;
  issue_prefix: string;
}

export interface WorkspaceMetrics {
  total: number;
  projects: number;
  in_progress: number;
  done: number;
  not_started: number;
  closed: number;
  updated_last_7d: number;
  by_category: Record<WorkspaceStatusCategory, number>;
}

export interface WorkspaceProjectSummary {
  id: string | null;
  key: string;
  title: string;
  total: number;
  done: number;
  in_progress: number;
  not_started: number;
  closed: number;
  progress: number;
}

export interface WorkspaceWorkItem {
  id: string;
  identifier: string;
  title: string;
  status: string;
  status_name: string;
  status_category: WorkspaceStatusCategory;
  priority: string;
  assignee_type: "member" | "agent" | "squad" | "unknown" | null;
  assignee_id: string | null;
  assignee_name: string | null;
  project_id: string | null;
  project_title: string | null;
  parent_id: string | null;
  parent_identifier: string | null;
  created_at: string;
  updated_at: string;
  url: string;
}

export interface WorkspaceListPage {
  items: WorkspaceWorkItem[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  has_more: boolean;
}

export interface WorkspaceFilters {
  q: string;
  status: WorkspaceStatusFilter;
  project: string;
  page: number;
  page_size: number;
}

export interface WorkspaceEnvelopeAvailable {
  available: true;
  workspace: WorkspaceInfo;
  generated_at: string;
  metrics: WorkspaceMetrics;
  projects: WorkspaceProjectSummary[];
  list: WorkspaceListPage;
  filters: WorkspaceFilters;
  total_all: number;
  truncated: boolean;
}

export interface WorkspaceEnvelopeUnavailable {
  available: false;
  code: string;
  message: string;
}

export type WorkspaceEnvelope = WorkspaceEnvelopeAvailable | WorkspaceEnvelopeUnavailable;

export interface WorkspaceFilterPatch {
  q?: string;
  status?: WorkspaceStatusFilter;
  project?: string;
  page?: number;
}

// Kept outside `/api/*`: the runtime proxy forwards that prefix to the Go backend.
export const WORKSPACE_ENDPOINT = "/pipeline-console/workspace";
export const WORKSPACE_PAGE_SIZE = 25;
export const WORKSPACE_PAGE_SIZE_MAX = 100;
export const WORKSPACE_QUERY_MAX_LENGTH = 120;

export const WORKSPACE_STATUS_FILTERS: readonly WorkspaceStatusFilter[] = [
  "all",
  "unstarted",
  "started",
  "done",
  "closed",
];

export const WORKSPACE_STATUS_CATEGORY_LABEL: Record<WorkspaceStatusCategory, string> = {
  unstarted: "未开始",
  started: "进行中",
  done: "已完成",
  closed: "已关闭",
};

export const WORKSPACE_BUILTIN_STATUS_LABEL: Record<string, string> = {
  backlog: "待办",
  todo: "待办",
  in_progress: "进行中",
  in_review: "待评审",
  done: "已完成",
  blocked: "阻塞",
  cancelled: "已取消",
};

export const WORKSPACE_STATUS_TONE: Record<WorkspaceStatusCategory, "gray" | "indigo" | "green" | "red"> = {
  unstarted: "gray",
  started: "indigo",
  done: "green",
  closed: "gray",
};

export interface WorkspaceFilterInput {
  q?: string | null;
  status?: string | null;
  project?: string | null;
  page?: string | number | null;
  page_size?: string | number | null;
}

function parsePositiveInt(value: string | number | null | undefined): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 1 ? Math.floor(value) : null;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : null;
}

export function normalizeWorkspaceFilters(input: WorkspaceFilterInput): WorkspaceFilters {
  const rawStatus = typeof input.status === "string" ? input.status.trim().toLowerCase() : "";
  const status = WORKSPACE_STATUS_FILTERS.includes(rawStatus as WorkspaceStatusFilter)
    ? (rawStatus as WorkspaceStatusFilter)
    : "all";
  const rawProject = typeof input.project === "string" ? input.project.trim() : "";
  const project = rawProject && rawProject.length <= 200 ? rawProject : "all";
  const q = typeof input.q === "string" ? input.q.trim().slice(0, WORKSPACE_QUERY_MAX_LENGTH) : "";
  const page = parsePositiveInt(input.page) ?? 1;
  const parsedPageSize = parsePositiveInt(input.page_size);
  const pageSize =
    parsedPageSize !== null && parsedPageSize <= WORKSPACE_PAGE_SIZE_MAX
      ? parsedPageSize
      : WORKSPACE_PAGE_SIZE;
  return { q, status, project, page, page_size: pageSize };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

const asNumber = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const asNullableString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function parseCategory(value: unknown): WorkspaceStatusCategory {
  return value === "started" || value === "done" || value === "closed" ? value : "unstarted";
}

function parseAssigneeType(value: unknown, assigneeId: string | null): WorkspaceWorkItem["assignee_type"] {
  if (!assigneeId) return null;
  return value === "member" || value === "agent" || value === "squad" ? value : "unknown";
}

function parseWorkItem(raw: unknown): WorkspaceWorkItem {
  const record = isRecord(raw) ? raw : {};
  const assigneeId = asNullableString(record.assignee_id);
  return {
    id: asString(record.id),
    identifier: asString(record.identifier),
    title: asString(record.title),
    status: asString(record.status),
    status_name: asString(record.status_name),
    status_category: parseCategory(record.status_category),
    priority: asString(record.priority, "none"),
    assignee_type: parseAssigneeType(record.assignee_type, assigneeId),
    assignee_id: assigneeId,
    assignee_name: asNullableString(record.assignee_name),
    project_id: asNullableString(record.project_id),
    project_title: asNullableString(record.project_title),
    parent_id: asNullableString(record.parent_id),
    parent_identifier: asNullableString(record.parent_identifier),
    created_at: asString(record.created_at),
    updated_at: asString(record.updated_at),
    url: asString(record.url),
  };
}

function parseProjectSummary(raw: unknown): WorkspaceProjectSummary {
  const record = isRecord(raw) ? raw : {};
  const id = asNullableString(record.id);
  return {
    id,
    key: asString(record.key, id ?? "unassigned"),
    title: asString(record.title),
    total: asNumber(record.total),
    done: asNumber(record.done),
    in_progress: asNumber(record.in_progress),
    not_started: asNumber(record.not_started),
    closed: asNumber(record.closed),
    progress: asNumber(record.progress),
  };
}

function parseMetrics(raw: unknown): WorkspaceMetrics {
  const record = isRecord(raw) ? raw : {};
  const byCategory = isRecord(record.by_category) ? record.by_category : {};
  return {
    total: asNumber(record.total),
    projects: asNumber(record.projects),
    in_progress: asNumber(record.in_progress),
    done: asNumber(record.done),
    not_started: asNumber(record.not_started),
    closed: asNumber(record.closed),
    updated_last_7d: asNumber(record.updated_last_7d),
    by_category: {
      unstarted: asNumber(byCategory.unstarted),
      started: asNumber(byCategory.started),
      done: asNumber(byCategory.done),
      closed: asNumber(byCategory.closed),
    },
  };
}

function parseListPage(raw: unknown): WorkspaceListPage {
  const record = isRecord(raw) ? raw : {};
  const pageSize = asNumber(record.page_size, WORKSPACE_PAGE_SIZE) || WORKSPACE_PAGE_SIZE;
  return {
    items: asArray(record.items).map(parseWorkItem),
    total: asNumber(record.total),
    page: Math.max(1, asNumber(record.page, 1)),
    page_size: pageSize,
    total_pages: asNumber(record.total_pages),
    has_more: record.has_more === true,
  };
}

export function parseWorkspaceEnvelope(raw: unknown): WorkspaceEnvelope | null {
  if (!isRecord(raw)) return null;
  if (raw.available === false) {
    return {
      available: false,
      code: asString(raw.code, "unavailable"),
      message: asString(raw.message, "工作空间数据暂不可用"),
    };
  }
  if (raw.available !== true) return null;
  if (!isRecord(raw.workspace) || !isRecord(raw.metrics) || !isRecord(raw.list)) return null;
  const workspace = raw.workspace;
  const workspaceId = asString(workspace.id);
  if (!workspaceId) return null;
  const filters = normalizeWorkspaceFilters(isRecord(raw.filters) ? raw.filters : {});
  return {
    available: true,
    workspace: {
      id: workspaceId,
      name: asString(workspace.name),
      slug: asString(workspace.slug),
      issue_prefix: asString(workspace.issue_prefix),
    },
    generated_at: asString(raw.generated_at),
    metrics: parseMetrics(raw.metrics),
    projects: asArray(raw.projects).map(parseProjectSummary),
    list: parseListPage(raw.list),
    filters,
    total_all: asNumber(raw.total_all, asNumber(raw.metrics.total)),
    truncated: raw.truncated === true,
  };
}

export function workspaceStatusLabel(
  item: Pick<WorkspaceWorkItem, "status" | "status_name" | "status_category">,
): string {
  const builtIn = WORKSPACE_BUILTIN_STATUS_LABEL[item.status];
  if (builtIn) return builtIn;
  if (item.status_name) return item.status_name;
  return WORKSPACE_STATUS_CATEGORY_LABEL[item.status_category];
}

export function workspaceStatusTone(category: WorkspaceStatusCategory): "gray" | "indigo" | "green" | "red" {
  return WORKSPACE_STATUS_TONE[category];
}

export function workspaceAssigneeLabel(
  item: Pick<WorkspaceWorkItem, "assignee_type" | "assignee_id" | "assignee_name">,
): string {
  if (!item.assignee_id) return "未分配";
  if (item.assignee_name) return item.assignee_name;
  switch (item.assignee_type) {
    case "member":
      return "成员";
    case "agent":
      return "Agent";
    case "squad":
      return "小队";
    default:
      return "未知负责人";
  }
}

export function workspaceProjectLabel(
  item: Pick<WorkspaceWorkItem, "project_id" | "project_title">,
): string {
  if (item.project_title) return item.project_title;
  if (item.project_id) return `项目 ${item.project_id.slice(0, 8)}`;
  return "未归属项目";
}
