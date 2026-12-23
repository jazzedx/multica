import {
  loadArtifactEnvelope,
  resolveConsoleConfig,
  resolveProductRepoPath,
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

async function authorizeLive(
  request: Request,
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  if (process.env.PIPELINE_CONSOLE_SKIP_AUTH === "1") return { ok: true };
  const cookie = request.headers.get("cookie");
  const authorization = request.headers.get("authorization");
  if (!cookie && !authorization) {
    return { ok: false, status: 401, message: "请先登录后再查看流水线产物" };
  }
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  if (authorization) headers.Authorization = authorization;
  const workspaceId = request.headers.get("x-workspace-id");
  if (workspaceId) headers["X-Workspace-ID"] = workspaceId;
  try {
    const res = await fetch(`${apiBase()}/api/workspaces`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 403, message: "当前会话无权访问工作区流水线产物" };
    }
    if (!res.ok) {
      return { ok: false, status: 503, message: `会话校验失败（${res.status}）` };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: 503, message: "无法连接 Multica API 校验会话" };
  }
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") === "demo" ? "demo" : "live";
  if (mode === "live") {
    const auth = await authorizeLive(request);
    if (!auth.ok) return json({ available: false, code: "unauthorized", message: auth.message }, auth.status);
  }
  const runId = url.searchParams.get("run")?.trim() ?? "";
  const nodeId = url.searchParams.get("node")?.trim() ?? "";
  const filePath = url.searchParams.get("path")?.trim() ?? "";
  if (!runId || !nodeId || !filePath) {
    return json(
      { available: false, code: "invalid_request", message: "缺少 run / node / path 参数" },
      400,
    );
  }
  const { repoPath, branch } = resolveConsoleConfig();
  try {
    const envelope = await loadArtifactEnvelope({
      repoPath,
      branch,
      productRepoPath: resolveProductRepoPath(process.env, repoPath),
      mode,
      runId,
      nodeId,
      path: filePath,
    });
    return json(envelope);
  } catch (error) {
    return json(
      {
        available: false,
        code: "internal_error",
        message: error instanceof Error ? error.message : "读取产物正文失败",
      },
      500,
    );
  }
}
