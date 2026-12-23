import { loadDemoEnvelope } from "@multica/custom-requirements/server/pipeline-console";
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
 * Live snapshots are a read-only projection over native Multica data served by
 * the Go backend (`GET /api/pipeline-console/snapshot`); this route forwards the
 * caller's credentials and workspace context. Demo mode serves the bundled
 * fixture without touching the API.
 */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") === "demo" ? "demo" : "live";
  if (mode === "demo") {
    try {
      const envelope: SnapshotEnvelope = loadDemoEnvelope();
      return json(envelope);
    } catch (error) {
      return json(
        {
          available: false,
          code: "internal_error",
          message: error instanceof Error ? error.message : "读取演示数据失败",
        },
        500,
      );
    }
  }

  const headers = forwardedHeaders(request);
  if (!headers.Cookie && !headers.Authorization) {
    return json({ available: false, code: "unauthorized", message: "请先登录后再查看流水线数据" }, 401);
  }
  const params = new URLSearchParams();
  for (const key of ["run", "issue", "workspace", "project", "status", "group"]) {
    const value = url.searchParams.get(key);
    if (value) params.set(key, value);
  }
  const query = params.toString();
  try {
    const res = await fetch(
      `${apiBase()}/api/pipeline-console/snapshot${query ? `?${query}` : ""}`,
      {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      },
    );
    const text = await res.text();
    return new Response(text, {
      status: res.status,
      headers: { "content-type": "application/json; charset=utf-8", ...NO_STORE },
    });
  } catch (error) {
    return json(
      {
        available: false,
        code: "native_read_failed",
        message: error instanceof Error ? error.message : "读取原生数据失败",
      },
      503,
    );
  }
}
