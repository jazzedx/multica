import {
  executeDecision,
  resolveConsoleConfig,
  type DecisionPort,
} from "@multica/custom-requirements/server/pipeline-console";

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
  const csrfToken = request.headers.get("x-csrf-token");
  if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
  return headers;
}

async function authorizeLive(request: Request): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  if (process.env.PIPELINE_CONSOLE_SKIP_AUTH === "1") return { ok: true };
  const headers = forwardedHeaders(request);
  if (!headers.Cookie && !headers.Authorization) {
    return { ok: false, status: 401, message: "请先登录后再提交人工决策" };
  }
  try {
    const res = await fetch(`${apiBase()}/api/workspaces`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 403, message: "当前会话无权写回工作区流水线数据" };
    }
    if (!res.ok) return { ok: false, status: 503, message: `会话校验失败（${res.status}）` };
    return { ok: true };
  } catch {
    return { ok: false, status: 503, message: "无法连接 Multica API 校验会话" };
  }
}

async function upstreamError(res: Response, action: string): Promise<string> {
  let detail = "";
  try {
    const text = await res.text();
    if (text) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === "object" && "error" in parsed) {
          detail = String((parsed as { error: unknown }).error);
        } else if (parsed && typeof parsed === "object" && "message" in parsed) {
          detail = String((parsed as { message: unknown }).message);
        }
      } catch {
        detail = text.slice(0, 240);
      }
    }
  } catch {
    detail = "";
  }
  return `${action}失败（HTTP ${res.status}${detail ? `：${detail}` : ""}）`;
}

function createApiPort(request: Request): DecisionPort {
  const baseHeaders = forwardedHeaders(request);
  const base = apiBase();
  return {
    async addComment(issueId, content, idempotencyKey) {
      const res = await fetch(`${base}/api/issues/${encodeURIComponent(issueId)}/comments`, {
        method: "POST",
        headers: {
          ...baseHeaders,
          "content-type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ content, type: "comment" }),
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error(await upstreamError(res, "发布评论"));
    },
    async updateIssueStatus(issueId, status) {
      const res = await fetch(`${base}/api/issues/${encodeURIComponent(issueId)}`, {
        method: "PUT",
        headers: { ...baseHeaders, "content-type": "application/json" },
        body: JSON.stringify({ status }),
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error(await upstreamError(res, "更新 Issue 状态"));
    },
  };
}

export async function POST(request: Request): Promise<Response> {
  if (process.env.PIPELINE_CONSOLE_SKIP_AUTH !== "1") {
    const auth = await authorizeLive(request);
    if (!auth.ok) return json({ ok: false, stage: "auth", error: auth.message }, auth.status);
  }
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, stage: "validate", error: "请求体不是合法 JSON" }, 400);
  }
  const { repoPath, branch } = resolveConsoleConfig();
  const outcome = await executeDecision(createApiPort(request), {
    repoPath,
    branch,
    payload,
  });
  if (!outcome.ok) {
    const status = outcome.stage === "validate" ? 400 : outcome.stage === "decision_file" ? 500 : 502;
    return json(outcome, status);
  }
  return json(outcome);
}
