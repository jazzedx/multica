import {
  authorizeConsole,
  loadWorkflowEnvelope,
  resolveConsoleConfig,
  saveWorkflowDefinition,
} from "@multica/custom-requirements/server/pipeline-console";
import { parseWorkflowSteps } from "@multica/custom-requirements/pipeline-console";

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

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") === "demo" ? "demo" : "live";
  let canEdit = false;
  let readOnlyReason: string | null = null;
  if (mode === "live") {
    const access = await authorizeConsole(request, apiBase());
    if (!access.ok) {
      return json({ available: false, code: "unauthorized", message: access.message }, access.status);
    }
    canEdit = access.canEdit;
    readOnlyReason = access.readOnlyReason;
  }
  const { repoPath, branch } = resolveConsoleConfig();
  try {
    const envelope = await loadWorkflowEnvelope({ repoPath, branch, mode });
    if (!envelope.available || mode !== "live") return json(envelope);
    const workflows = envelope.workflows.map((workflow) =>
      workflow.editable
        ? {
            ...workflow,
            editable: canEdit,
            read_only_reason: canEdit ? null : readOnlyReason,
          }
        : workflow,
    );
    return json({ ...envelope, workflows });
  } catch (error) {
    return json(
      {
        available: false,
        code: "internal_error",
        message: error instanceof Error ? error.message : "读取工作流定义失败",
      },
      500,
    );
  }
}

export async function POST(request: Request): Promise<Response> {
  const access = await authorizeConsole(request, apiBase());
  if (!access.ok) {
    return json({ ok: false, stage: "auth", error: access.message }, access.status);
  }
  if (!access.canEdit) {
    return json(
      { ok: false, stage: "auth", error: access.readOnlyReason ?? "当前账号无权修改工作流" },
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
  const steps = parseWorkflowSteps(record.steps);
  const { repoPath, branch } = resolveConsoleConfig();
  const outcome = await saveWorkflowDefinition({
    repoPath,
    branch,
    baseRevision: typeof record.base_revision === "string" ? record.base_revision : null,
    workflowId: typeof record.workflow_id === "string" ? record.workflow_id : "",
    steps,
  });
  if (!outcome.ok) {
    const status =
      outcome.stage === "validate"
        ? 400
        : outcome.stage === "conflict"
          ? 409
          : 500;
    return json(outcome, status);
  }
  return json(outcome);
}
