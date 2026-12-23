import {
  attachInboxFacts,
  fetchAssigneeDirectory,
  fetchInboxIssueFacts,
  loadConsoleEnvelope,
  resolveConsoleConfig,
  type InboxIssueFact,
} from "@multica/custom-requirements/server/pipeline-console";
import type { SnapshotEnvelope } from "@multica/custom-requirements/pipeline-console";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...NO_STORE },
  });
}

function apiBase(): string {
  const configured =
    process.env.REMOTE_API_URL?.trim() || process.env.NEXT_PUBLIC_API_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  const port = process.env.BACKEND_PORT?.trim() || process.env.API_PORT?.trim() || "8080";
  return `http://localhost:${port}`;
}

function forwardedHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = {};
  const cookie = request.headers.get("cookie");
  const authorization = request.headers.get("authorization");
  if (cookie) headers.Cookie = cookie;
  if (authorization) headers.Authorization = authorization;
  const workspaceId = request.headers.get("x-workspace-id");
  if (workspaceId) headers["X-Workspace-ID"] = workspaceId;
  const workspaceSlug = request.headers.get("x-workspace-slug");
  if (workspaceSlug) headers["X-Workspace-Slug"] = workspaceSlug;
  return headers;
}

/**
 * Confirms the caller can reach a workspace through the Multica API. The
 * snapshot only exposes local read-only state-branch facts, but it must not be
 * readable without a signed-in member session. Demo mode serves the bundled
 * fixture without touching the repository or the API.
 */
async function authorizeLive(request: Request): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  if (process.env.PIPELINE_CONSOLE_SKIP_AUTH === "1") return { ok: true };
  const headers = forwardedHeaders(request);
  if (!headers.Cookie && !headers.Authorization) {
    return { ok: false, status: 401, message: "请先登录后再查看流水线数据" };
  }
  try {
    const res = await fetch(`${apiBase()}/api/workspaces`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 403, message: "当前会话无权访问工作区流水线数据" };
    }
    if (!res.ok) {
      return { ok: false, status: 503, message: `会话校验失败（${res.status}）` };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: 503, message: "无法连接 Multica API 校验会话" };
  }
}

async function withLiveIssueFacts(
  request: Request,
  envelope: SnapshotEnvelope,
  reload: (overrides: Readonly<Record<string, string>>) => Promise<SnapshotEnvelope>,
  nameDirectory: Readonly<Record<string, string>>,
): Promise<SnapshotEnvelope> {
  if (!envelope.available) return envelope;
  const signoffs = envelope.snapshot.inbox.waiting_signoffs;
  const escalations = envelope.snapshot.inbox.escalations;
  const stuck = envelope.snapshot.inbox.stuck ?? [];
  const allItems = [...signoffs, ...escalations, ...stuck];
  if (allItems.length === 0) return envelope;
  const facts = await fetchInboxIssueFacts({
    apiBase: apiBase(),
    headers: forwardedHeaders(request),
    issues: allItems.map((item) => ({
      issueId: item.issue_id,
      issueIdentifier: item.issue_identifier,
    })),
    includeTaskRuns: true,
    nameDirectory,
  });
  // A decision writes the new Issue status to Multica before the control loop
  // syncs the state branch. Overriding with the live status clears signed gates
  // and stale stuck items on the next refresh instead of showing old state.
  const overrides: Record<string, string> = {};
  for (const item of signoffs) {
    const status = facts.get(item.issue_id)?.status;
    if (status && status !== item.status_key) overrides[item.issue_id] = status;
  }
  for (const item of escalations) {
    const status = facts.get(item.issue_id)?.status;
    if (status && status !== item.station_key) overrides[item.issue_id] = status;
  }
  for (const item of stuck) {
    const status = facts.get(item.issue_id)?.status;
    if (status && status !== item.issue_status) overrides[item.issue_id] = status;
  }
  let current = envelope;
  if (Object.keys(overrides).length > 0) {
    const refreshed = await reload(overrides);
    if (refreshed.available) current = refreshed;
  }
  // Items without any returned fact still surface an explicit read failure
  // instead of pretending there is no run history.
  const degraded = new Map<string, InboxIssueFact>(facts);
  const currentInbox = current.snapshot.inbox;
  const currentItems = [
    ...currentInbox.waiting_signoffs,
    ...currentInbox.escalations,
    ...(currentInbox.stuck ?? []),
  ];
  for (const item of currentItems) {
    if (degraded.has(item.issue_id)) continue;
    degraded.set(item.issue_id, {
      status: "",
      facts_status: { task_runs: "failed", comments: "failed" },
    });
  }
  return attachInboxFacts(current, degraded);
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") === "demo" ? "demo" : "live";
  if (mode === "live") {
    const auth = await authorizeLive(request);
    if (!auth.ok) return json({ available: false, code: "unauthorized", message: auth.message }, auth.status);
  }
  const { repoPath, branch } = resolveConsoleConfig();
  const assigneeNames =
    mode === "live"
      ? await fetchAssigneeDirectory({
          apiBase: apiBase(),
          headers: forwardedHeaders(request),
          workspaceId: request.headers.get("x-workspace-id"),
        })
      : {};
  const loadOptions = {
    mode,
    repoPath,
    branch,
    run: url.searchParams.get("run"),
    issue: url.searchParams.get("issue"),
    assigneeNames,
  };
  try {
    const envelope = await loadConsoleEnvelope(loadOptions);
    const enriched =
      mode === "live"
        ? await withLiveIssueFacts(
            request,
            envelope,
            (issueStatusOverrides) =>
              loadConsoleEnvelope({ ...loadOptions, issueStatusOverrides }),
            assigneeNames,
          )
        : envelope;
    return json(enriched);
  } catch (error) {
    return json(
      {
        available: false,
        code: "internal_error",
        message: error instanceof Error ? error.message : "读取状态分支失败",
      },
      500,
    );
  }
}
