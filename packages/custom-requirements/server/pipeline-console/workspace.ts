import type { ConsoleDirectory } from "../../pipeline-console/model";
import {
  normalizeWorkspaceFilters,
  WORKSPACE_PAGE_SIZE_MAX,
  type WorkspaceEnvelope,
  type WorkspaceEnvelopeAvailable,
  type WorkspaceEnvelopeUnavailable,
  type WorkspaceFilters,
  type WorkspaceInfo,
  type WorkspaceListPage,
  type WorkspaceMetrics,
  type WorkspaceProjectSummary,
  type WorkspaceStatusCategory,
  type WorkspaceWorkItem,
} from "../../pipeline-console/workspace-model";

const MAX_ISSUE_PAGES = 100;
const ISSUE_PAGE_LIMIT = 100;
const UNASSIGNED_PROJECT_KEY = "unassigned";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;

const BUILTIN_STATUS_CATEGORY: Record<string, WorkspaceStatusCategory> = {
  backlog: "unstarted",
  todo: "unstarted",
  in_progress: "started",
  in_review: "started",
  blocked: "started",
  done: "done",
  cancelled: "closed",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

const asNullableString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function unavailable(code: string, message: string): WorkspaceEnvelopeUnavailable {
  return { available: false, code, message };
}

export function parseWorkspaceInfo(raw: unknown): WorkspaceInfo | null {
  const record = isRecord(raw) ? raw : {};
  const id = asString(record.id);
  if (!id) return null;
  return {
    id,
    name: asString(record.name),
    slug: asString(record.slug),
    issue_prefix: asString(record.issue_prefix),
  };
}

function normalizeCategory(value: unknown): WorkspaceStatusCategory | null {
  if (typeof value !== "string") return null;
  if (value === "unstarted" || value === "started" || value === "done" || value === "closed") {
    return value;
  }
  if (value === "completed") return "done";
  if (value === "canceled") return "closed";
  return BUILTIN_STATUS_CATEGORY[value] ?? null;
}

interface StatusCatalogEntry {
  name: string;
  category: WorkspaceStatusCategory | null;
}

interface LookupContext {
  workspace: WorkspaceInfo;
  projectTitles: Map<string, string>;
  memberNames: Map<string, string>;
  agentNames: Map<string, string>;
  squadNames: Map<string, string>;
  statusCatalog: Map<string, StatusCatalogEntry>;
}

function directoryName(raw: unknown, keys: readonly string[]): { id: string; name: string } | null {
  const record = isRecord(raw) ? raw : {};
  let id = "";
  for (const key of keys) {
    const value = asString(record[key]);
    if (value) {
      id = value;
      break;
    }
  }
  if (!id) return null;
  return { id, name: asString(record.name).trim() };
}

function buildLookupContext(input: {
  workspace: WorkspaceInfo;
  projects: unknown[];
  members: unknown[] | null;
  agents: unknown[] | null;
  squads: unknown[] | null;
  statuses: unknown[] | null;
}): LookupContext {
  const projectTitles = new Map<string, string>();
  for (const raw of input.projects) {
    const record = isRecord(raw) ? raw : {};
    const id = asString(record.id);
    if (!id) continue;
    projectTitles.set(id, asString(record.title).trim() || id);
  }

  const memberNames = new Map<string, string>();
  for (const raw of input.members ?? []) {
    const person = directoryName(raw, ["user_id", "id"]);
    if (person?.name) memberNames.set(person.id, person.name);
  }

  const agentNames = new Map<string, string>();
  for (const raw of input.agents ?? []) {
    const agent = directoryName(raw, ["id"]);
    if (agent?.name) agentNames.set(agent.id, agent.name);
  }

  const squadNames = new Map<string, string>();
  for (const raw of input.squads ?? []) {
    const squad = directoryName(raw, ["id"]);
    if (squad?.name) squadNames.set(squad.id, squad.name);
  }

  const statusCatalog = new Map<string, StatusCatalogEntry>();
  for (const raw of input.statuses ?? []) {
    const record = isRecord(raw) ? raw : {};
    const key = asString(record.key);
    if (!key) continue;
    statusCatalog.set(key, {
      name: asString(record.name).trim(),
      category: normalizeCategory(record.category),
    });
  }

  return {
    workspace: input.workspace,
    projectTitles,
    memberNames,
    agentNames,
    squadNames,
    statusCatalog,
  };
}

interface NormalizedItem {
  item: WorkspaceWorkItem;
  category: WorkspaceStatusCategory;
  updatedAtMs: number | null;
}

function normalizeAssigneeType(
  rawType: unknown,
  assigneeId: string | null,
): WorkspaceWorkItem["assignee_type"] {
  if (!assigneeId) return null;
  return rawType === "member" || rawType === "agent" || rawType === "squad" ? rawType : "unknown";
}

function resolveAssigneeName(
  assigneeType: WorkspaceWorkItem["assignee_type"],
  assigneeId: string | null,
  ctx: LookupContext,
): string | null {
  if (!assigneeId) return null;
  if (assigneeType === "member") return ctx.memberNames.get(assigneeId) ?? null;
  if (assigneeType === "agent") return ctx.agentNames.get(assigneeId) ?? null;
  if (assigneeType === "squad") return ctx.squadNames.get(assigneeId) ?? null;
  return null;
}

function resolveCategory(
  rawCategory: unknown,
  status: string,
  ctx: LookupContext,
): WorkspaceStatusCategory {
  const direct = normalizeCategory(rawCategory);
  if (direct) return direct;
  const catalog = ctx.statusCatalog.get(status);
  if (catalog?.category) return catalog.category;
  return BUILTIN_STATUS_CATEGORY[status] ?? "unstarted";
}

function normalizeIssue(raw: unknown, ctx: LookupContext): NormalizedItem {
  const record = isRecord(raw) ? raw : {};
  const id = asString(record.id);
  const identifier = asString(record.identifier) || id;
  const status = asString(record.status);
  const statusCategory = resolveCategory(record.status_category, status, ctx);
  const assigneeId = asNullableString(record.assignee_id);
  const assigneeType = normalizeAssigneeType(record.assignee_type, assigneeId);
  const projectId = asNullableString(record.project_id);
  const parentId = asNullableString(record.parent_issue_id);
  const catalogName = ctx.statusCatalog.get(status)?.name ?? "";
  const updatedAt = asString(record.updated_at);
  const updatedAtMs = updatedAt ? Date.parse(updatedAt) : Number.NaN;
  return {
    category: statusCategory,
    updatedAtMs: Number.isNaN(updatedAtMs) ? null : updatedAtMs,
    item: {
      id,
      identifier,
      title: asString(record.title),
      status,
      status_name: asString(record.status_name) || catalogName,
      status_category: statusCategory,
      priority: asString(record.priority, "none"),
      assignee_type: assigneeType,
      assignee_id: assigneeId,
      assignee_name: resolveAssigneeName(assigneeType, assigneeId, ctx),
      project_id: projectId,
      project_title: projectId ? (ctx.projectTitles.get(projectId) ?? null) : null,
      parent_id: parentId,
      parent_identifier: null,
      created_at: asString(record.created_at),
      updated_at: updatedAt,
      url: `/${encodeURIComponent(ctx.workspace.slug)}/issues/${encodeURIComponent(identifier)}`,
    },
  };
}

interface ProjectBucket {
  id: string | null;
  key: string;
  title: string;
  total: number;
  done: number;
  in_progress: number;
  not_started: number;
  closed: number;
}

function emptyProjectBucket(id: string | null, key: string, title: string): ProjectBucket {
  return { id, key, title, total: 0, done: 0, in_progress: 0, not_started: 0, closed: 0 };
}

function incrementBucket(bucket: ProjectBucket, category: WorkspaceStatusCategory): void {
  bucket.total += 1;
  if (category === "done") bucket.done += 1;
  else if (category === "started") bucket.in_progress += 1;
  else if (category === "closed") bucket.closed += 1;
  else bucket.not_started += 1;
}

function addCategoryCount(counts: Record<WorkspaceStatusCategory, number>, category: WorkspaceStatusCategory): void {
  counts[category] += 1;
}

function sortProjectBuckets(buckets: ProjectBucket[]): ProjectBucket[] {
  return [...buckets].sort((a, b) => {
    if (a.key === UNASSIGNED_PROJECT_KEY && b.key !== UNASSIGNED_PROJECT_KEY) return 1;
    if (b.key === UNASSIGNED_PROJECT_KEY && a.key !== UNASSIGNED_PROJECT_KEY) return -1;
    if (b.total !== a.total) return b.total - a.total;
    if (a.title !== b.title) return a.title < b.title ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
}

function projectSummaryFromBucket(bucket: ProjectBucket): WorkspaceProjectSummary {
  return {
    id: bucket.id,
    key: bucket.key,
    title: bucket.title,
    total: bucket.total,
    done: bucket.done,
    in_progress: bucket.in_progress,
    not_started: bucket.not_started,
    closed: bucket.closed,
    progress: bucket.total > 0 ? Math.round((bucket.done / bucket.total) * 100) : 0,
  };
}

export interface BuildWorkspaceEnvelopeInput {
  workspace: WorkspaceInfo;
  issues: unknown[];
  projects: unknown[];
  members?: unknown[] | null;
  agents?: unknown[] | null;
  squads?: unknown[] | null;
  statuses?: unknown[] | null;
  filters?: Partial<WorkspaceFilters> | null;
  truncated?: boolean;
  now?: number;
}

/**
 * Pure aggregation behind `GET /pipeline-console/workspace`: normalizes
 * Multica issue rows into workspace work items, computes workspace/project
 * metrics over ALL issues, then applies server-side filters and pagination.
 */
export function buildWorkspaceEnvelope(input: BuildWorkspaceEnvelopeInput): WorkspaceEnvelopeAvailable {
  const now = input.now ?? Date.now();
  const filters = normalizeWorkspaceFilters(input.filters ?? {});
  const ctx = buildLookupContext({
    workspace: input.workspace,
    projects: input.projects,
    members: input.members ?? null,
    agents: input.agents ?? null,
    squads: input.squads ?? null,
    statuses: input.statuses ?? null,
  });

  const normalized = input.issues.map((raw) => normalizeIssue(raw, ctx)).filter((entry) => entry.item.id);
  const identifierById = new Map<string, string>();
  for (const entry of normalized) {
    identifierById.set(entry.item.id, entry.item.identifier);
  }

  const buckets = new Map<string, ProjectBucket>();
  for (const [id, title] of ctx.projectTitles) {
    buckets.set(id, emptyProjectBucket(id, id, title));
  }
  const unassigned = emptyProjectBucket(null, UNASSIGNED_PROJECT_KEY, "未归属项目");
  buckets.set(UNASSIGNED_PROJECT_KEY, unassigned);

  const byCategory: Record<WorkspaceStatusCategory, number> = {
    unstarted: 0,
    started: 0,
    done: 0,
    closed: 0,
  };
  let updatedLast7d = 0;
  const cutoff = now - SEVEN_DAYS_MS;

  for (const entry of normalized) {
    const { item, category, updatedAtMs } = entry;
    addCategoryCount(byCategory, category);
    if (updatedAtMs !== null && updatedAtMs >= cutoff) updatedLast7d += 1;
    if (item.parent_id) {
      item.parent_identifier = identifierById.get(item.parent_id) ?? null;
    }
    const key = item.project_id ?? UNASSIGNED_PROJECT_KEY;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = emptyProjectBucket(item.project_id, key, `项目 ${key.slice(0, 8)}`);
      buckets.set(key, bucket);
    }
    if (!item.project_title) item.project_title = bucket.title;
    incrementBucket(bucket, category);
  }

  const projectSummaries = sortProjectBuckets([...buckets.values()]).map(projectSummaryFromBucket);
  const total = normalized.length;
  const metrics: WorkspaceMetrics = {
    total,
    projects: ctx.projectTitles.size,
    in_progress: byCategory.started,
    done: byCategory.done,
    not_started: byCategory.unstarted,
    closed: byCategory.closed,
    updated_last_7d: updatedLast7d,
    by_category: byCategory,
  };

  const query = filters.q.toLowerCase();
  const filtered = normalized
    .filter(({ item }) => {
      if (filters.status !== "all" && item.status_category !== filters.status) return false;
      if (filters.project === "unassigned") {
        if (item.project_id !== null) return false;
      } else if (filters.project !== "all" && item.project_id !== filters.project) {
        return false;
      }
      if (query) {
        const haystack = `${item.identifier} ${item.title}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (a.updatedAtMs !== b.updatedAtMs) {
        if (a.updatedAtMs === null) return 1;
        if (b.updatedAtMs === null) return -1;
        return b.updatedAtMs - a.updatedAtMs;
      }
      return b.item.id.localeCompare(a.item.id);
    });

  const pageSize = Math.min(filters.page_size, WORKSPACE_PAGE_SIZE_MAX);
  const filteredTotal = filtered.length;
  const totalPages = filteredTotal === 0 ? 0 : Math.ceil(filteredTotal / pageSize);
  const page = Math.min(filters.page, Math.max(1, totalPages));
  const start = (page - 1) * pageSize;
  const pageItems = filtered.slice(start, start + pageSize).map((entry) => entry.item);
  const list: WorkspaceListPage = {
    items: pageItems,
    total: filteredTotal,
    page,
    page_size: pageSize,
    total_pages: totalPages,
    has_more: page * pageSize < filteredTotal,
  };

  return {
    available: true,
    workspace: input.workspace,
    generated_at: new Date(now).toISOString(),
    metrics,
    projects: projectSummaries,
    list,
    filters: { ...filters, page, page_size: pageSize },
    total_all: total,
    truncated: input.truncated === true,
  };
}

// ---------------------------------------------------------------------------
// Authenticated HTTP handler over the existing Multica API
// ---------------------------------------------------------------------------

class WorkspaceUpstreamError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "WorkspaceUpstreamError";
    this.status = status;
  }
}

function forwardedHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = {};
  const cookie = request.headers.get("cookie");
  const authorization = request.headers.get("authorization");
  const workspaceSlug = request.headers.get("x-workspace-slug");
  const workspaceId = request.headers.get("x-workspace-id");
  if (cookie) headers.Cookie = cookie;
  if (authorization) headers.Authorization = authorization;
  if (workspaceSlug) headers["X-Workspace-Slug"] = workspaceSlug;
  if (workspaceId) headers["X-Workspace-ID"] = workspaceId;
  return headers;
}

async function readJson(res: Response, action: string): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    throw new WorkspaceUpstreamError(502, `${action}返回了无法解析的内容`);
  }
}

async function fetchRequiredJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  action: string,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new WorkspaceUpstreamError(503, `无法连接 Multica API ${action}`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new WorkspaceUpstreamError(res.status, `当前会话无权${action}`);
  }
  if (!res.ok) throw new WorkspaceUpstreamError(res.status, `${action}失败（HTTP ${res.status}）`);
  return readJson(res, action);
}

async function fetchOptionalJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
): Promise<unknown | null> {
  try {
    const res = await fetchImpl(url, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchAllIssues(
  fetchImpl: typeof fetch,
  apiBase: string,
  headers: Record<string, string>,
): Promise<{ issues: unknown[]; truncated: boolean }> {
  const issues: unknown[] = [];
  const seen = new Set<string>();
  let offset = 0;
  let total = 0;
  let truncated = false;
  for (let page = 0; page < MAX_ISSUE_PAGES; page += 1) {
    const url = `${apiBase}/api/issues?limit=${ISSUE_PAGE_LIMIT}&offset=${offset}&sort=updated_at&direction=desc`;
    const data = await fetchRequiredJson(fetchImpl, url, headers, "读取工作项");
    const record = isRecord(data) ? data : {};
    const rows = asArray(record.issues);
    if (typeof record.total === "number" && Number.isFinite(record.total) && record.total >= 0) {
      total = record.total;
    }
    for (const row of rows) {
      const id = isRecord(row) ? asString(row.id) : "";
      if (id) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      issues.push(row);
    }
    offset += rows.length;
    if (rows.length === 0) break;
    if (offset >= total) break;
    if (page === MAX_ISSUE_PAGES - 1) truncated = true;
  }
  if (offset < total) truncated = true;
  return { issues, truncated };
}

function projectRows(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (isRecord(data) && Array.isArray(data.projects)) return data.projects;
  return [];
}

function listRows(data: unknown, key: string): unknown[] {
  if (Array.isArray(data)) return data;
  if (isRecord(data) && Array.isArray(data[key])) return data[key] as unknown[];
  return [];
}

export interface FetchAssigneeDirectoryOptions {
  apiBase: string;
  headers: Record<string, string>;
  workspaceId?: string | null;
  fetchImpl?: typeof fetch;
}

export interface ConsoleDirectoryResult {
  names: Record<string, string>;
  directory: ConsoleDirectory;
}

/**
 * Resolves workspace members and agents into both an id→name map and a
 * structured directory so the console can render readable people and offer
 * candidate names. Best-effort: upstream failures return an empty directory.
 */
export async function fetchConsoleDirectory(
  options: FetchAssigneeDirectoryOptions,
): Promise<ConsoleDirectoryResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const base = options.apiBase.replace(/\/+$/, "");
  const workspaceId = options.workspaceId?.trim();
  const [agentsRaw, membersRaw] = await Promise.all([
    fetchOptionalJson(fetchImpl, `${base}/api/agents`, options.headers),
    workspaceId
      ? fetchOptionalJson(
          fetchImpl,
          `${base}/api/workspaces/${encodeURIComponent(workspaceId)}/members`,
          options.headers,
        )
      : Promise.resolve(null),
  ]);
  const names: Record<string, string> = {};
  const members: ConsoleDirectory["members"] = [];
  const agents: ConsoleDirectory["agents"] = [];
  for (const raw of listRows(membersRaw, "members")) {
    const member = directoryName(raw, ["user_id", "id"]);
    if (member?.name) {
      names[member.id] = member.name;
      members.push({ id: member.id, name: member.name });
    }
  }
  for (const raw of listRows(agentsRaw, "agents")) {
    const agent = directoryName(raw, ["id"]);
    if (agent?.name) {
      names[agent.id] = agent.name;
      agents.push({ id: agent.id, name: agent.name });
    }
  }
  return { names, directory: { members, agents } };
}

/**
 * Resolves workspace member and agent IDs to display names for readable
 * assignee labels. Best-effort: upstream failures return an empty directory.
 */
export async function fetchAssigneeDirectory(
  options: FetchAssigneeDirectoryOptions,
): Promise<Record<string, string>> {
  return (await fetchConsoleDirectory(options)).names;
}

export interface PipelineWorkspaceHandlerOptions {
  request: Request;
  apiBase: string;
  fetchImpl?: typeof fetch;
  now?: number;
  skipAuth?: boolean;
}

export interface PipelineWorkspaceHandlerResult {
  status: number;
  body: WorkspaceEnvelope;
}

/**
 * Authenticated workspace payload handler: resolves the caller's session and
 * workspace through the Multica API, then aggregates real workspace facts.
 * Never fabricates a successful snapshot when upstream data is unavailable.
 */
export async function handlePipelineWorkspaceRequest(
  options: PipelineWorkspaceHandlerOptions,
): Promise<PipelineWorkspaceHandlerResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = options.apiBase.replace(/\/+$/, "");
  const request = options.request;
  const headers = forwardedHeaders(request);

  if (!options.skipAuth && !headers.Cookie && !headers.Authorization) {
    return {
      status: 401,
      body: unavailable("unauthorized", "请先登录后再查看工作空间数据"),
    };
  }

  let workspacesRaw: unknown;
  try {
    workspacesRaw = await fetchRequiredJson(fetchImpl, `${apiBase}/api/workspaces`, headers, "校验会话");
  } catch (error) {
    if (error instanceof WorkspaceUpstreamError) {
      if (error.status === 401 || error.status === 403) {
        return { status: 403, body: unavailable("forbidden", "当前会话无权访问该工作区的工作项") };
      }
      return {
        status: 503,
        body: unavailable("session_check_failed", error.message),
      };
    }
    return { status: 503, body: unavailable("session_check_failed", "无法连接 Multica API 校验会话") };
  }

  const workspaces = asArray(workspacesRaw)
    .map(parseWorkspaceInfo)
    .filter((item): item is WorkspaceInfo => item !== null);
  if (workspaces.length === 0) {
    return { status: 403, body: unavailable("forbidden", "当前会话未加入任何工作区") };
  }

  const url = new URL(request.url);
  const desiredSlug =
    (request.headers.get("x-workspace-slug") ?? "").trim() ||
    (url.searchParams.get("workspace_slug") ?? "").trim();
  const desiredId =
    (request.headers.get("x-workspace-id") ?? "").trim() ||
    (url.searchParams.get("workspace_id") ?? "").trim();
  let workspace: WorkspaceInfo | undefined;
  if (desiredSlug) workspace = workspaces.find((item) => item.slug === desiredSlug);
  if (!workspace && desiredId) workspace = workspaces.find((item) => item.id === desiredId);
  if (!workspace && !desiredSlug && !desiredId) workspace = workspaces[0];
  if (!workspace) {
    return {
      status: 403,
      body: unavailable("forbidden", "工作区不存在或当前会话无权访问该工作区"),
    };
  }

  const scopedHeaders: Record<string, string> = {
    ...headers,
    "X-Workspace-Slug": workspace.slug,
    "X-Workspace-ID": workspace.id,
  };
  const filters = normalizeWorkspaceFilters({
    q: url.searchParams.get("q"),
    status: url.searchParams.get("status"),
    project: url.searchParams.get("project"),
    page: url.searchParams.get("page"),
    page_size: url.searchParams.get("page_size"),
  });

  try {
    const [projectsRaw, issuesResult, statusesRaw, membersRaw, agentsRaw, squadsRaw] = await Promise.all([
      fetchRequiredJson(fetchImpl, `${apiBase}/api/projects`, scopedHeaders, "读取工作区项目"),
      fetchAllIssues(fetchImpl, apiBase, scopedHeaders),
      fetchOptionalJson(fetchImpl, `${apiBase}/api/issue-statuses`, scopedHeaders),
      fetchOptionalJson(
        fetchImpl,
        `${apiBase}/api/workspaces/${encodeURIComponent(workspace.id)}/members`,
        scopedHeaders,
      ),
      fetchOptionalJson(fetchImpl, `${apiBase}/api/agents`, scopedHeaders),
      fetchOptionalJson(fetchImpl, `${apiBase}/api/squads`, scopedHeaders),
    ]);

    const body = buildWorkspaceEnvelope({
      workspace,
      issues: issuesResult.issues,
      projects: projectRows(projectsRaw),
      members: listRows(membersRaw, "members"),
      agents: listRows(agentsRaw, "agents"),
      squads: listRows(squadsRaw, "squads"),
      statuses: listRows(statusesRaw, "statuses"),
      filters,
      truncated: issuesResult.truncated,
      now: options.now,
    });
    return { status: 200, body };
  } catch (error) {
    if (error instanceof WorkspaceUpstreamError) {
      if (error.status === 401 || error.status === 403) {
        return { status: 403, body: unavailable("forbidden", error.message) };
      }
      return { status: 502, body: unavailable("workspace_unavailable", error.message) };
    }
    return {
      status: 500,
      body: unavailable(
        "internal_error",
        error instanceof Error ? error.message : "读取工作区数据失败",
      ),
    };
  }
}
