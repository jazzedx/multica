import {
  authorizeConsole,
  configAsJson,
  defaultConfig,
  readPipelineConfig,
  resolveConsoleConfig,
  serializeConfigYaml,
  writePipelineConfig,
} from "@multica/custom-requirements/server/pipeline-console";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };
const CONFIG_PATH = ".pipeline/config.yaml";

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

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") === "demo" ? "demo" : "live";
  if (mode === "demo") {
    const fallback = defaultConfig();
    return json({
      available: true,
      repo: "ps-harness-platform",
      path: CONFIG_PATH,
      exists: false,
      config: configAsJson(fallback),
      yaml: serializeConfigYaml(fallback),
      editable: false,
      read_only_reason: "演示数据模式：仅预览默认配置，不读写真实 .pipeline/config.yaml。",
      saved_at: null,
    });
  }
  const access = await authorizeConsole(request, apiBase());
  if (!access.ok) {
    return json({ available: false, code: "unauthorized", message: access.message }, access.status);
  }
  const { repoPath } = resolveConsoleConfig();
  try {
    const result = await readPipelineConfig(repoPath);
    if (!result.ok) {
      return json({ available: false, code: result.code, message: result.message }, 200);
    }
    return json({
      available: true,
      repo: repoPath.split(/[\\/]/).filter(Boolean).pop() ?? repoPath,
      path: result.path,
      exists: result.exists,
      config: configAsJson(result.config),
      yaml: result.yaml,
      editable: access.canEdit,
      read_only_reason: access.readOnlyReason,
      saved_at: result.saved_at,
    });
  } catch (error) {
    return json(
      {
        available: false,
        code: "internal_error",
        message: error instanceof Error ? error.message : "读取 .pipeline/config.yaml 失败",
      },
      500,
    );
  }
}

export async function PUT(request: Request): Promise<Response> {
  const access = await authorizeConsole(request, apiBase());
  if (!access.ok) {
    return json({ ok: false, stage: "auth", error: access.message }, access.status);
  }
  if (!access.canEdit) {
    return json(
      {
        ok: false,
        stage: "permission",
        error: access.readOnlyReason ?? "当前账号无权修改流水线配置",
      },
      403,
    );
  }
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, stage: "validate", error: "请求体不是合法 JSON" }, 400);
  }
  const record =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const { repoPath } = resolveConsoleConfig();
  const outcome = await writePipelineConfig(repoPath, record.config);
  if (!outcome.ok) {
    const status = outcome.stage === "validate" ? 400 : 500;
    return json(outcome, status);
  }
  return json({
    ok: true,
    config: configAsJson(outcome.config),
    yaml: outcome.yaml,
    saved_at: outcome.saved_at,
  });
}
