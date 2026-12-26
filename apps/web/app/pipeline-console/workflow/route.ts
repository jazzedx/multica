import { loadDemoWorkflowEnvelope } from "@multica/custom-requirements/server/pipeline-console";
import {
  buildProjectTitleMap,
  parseProjectIds,
  resolveWorkflowBinding,
  selectActiveWorkflowId,
} from "@multica/custom-requirements/pipeline-console";
import { parseWorkflowSteps } from "@multica/custom-requirements/pipeline-console";
import { apiBase, authorizeLive, forwardedHeaders, json } from "../route-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown): string => (typeof value === "string" ? value : "");

const HANDLER_TYPES = new Set(["none", "agent", "member", "squad"]);

interface NativeStep {
  status_key?: string;
  handler?: { type?: string; id?: string };
  instructions?: string;
  confirm_before_advance?: boolean;
  skippable?: boolean;
  next_status_key?: string;
  back_status_key?: string;
}

interface NativeWorkflow {
  id?: string;
  name?: string;
  description?: string;
  initial_status_key?: string;
  steps?: NativeStep[];
  is_default?: boolean;
  project_ids?: string[];
  updated_at?: string;
}

function toDefinition(
  raw: unknown,
  statusNames: Map<string, string>,
  projectTitles: ReadonlyMap<string, string>,
) {
  const record = isRecord(raw) ? raw : {};
  const steps = Array.isArray(record.steps) ? record.steps : [];
  const binding = resolveWorkflowBinding(parseProjectIds(record.project_ids), projectTitles);
  return {
    id: asString(record.id),
    name: asString(record.name) || "工作流",
    description: asString(record.description),
    project: binding.project,
    project_id: binding.project_id,
    version: "原生工作流",
    source: "workflow_api" as const,
    editable: true,
    read_only_reason: null as string | null,
    steps: steps.filter(isRecord).map((step) => {
      const handler = isRecord(step.handler) ? step.handler : {};
      const rawType = asString(handler.type) || "none";
      const handlerType = HANDLER_TYPES.has(rawType) ? rawType : "none";
      const statusKey = asString(step.status_key);
      const confirm = step.confirm_before_advance === true;
      return {
        status_key: statusKey,
        name: statusNames.get(statusKey) ?? statusKey,
        handler_type: handlerType,
        handler_id: asString(handler.id),
        instructions: asString(step.instructions),
        next_status_key: asString(step.next_status_key),
        back_status_key: asString(step.back_status_key),
        confirm_before_advance: confirm,
        skippable: step.skippable === true,
        manual_gate: confirm || handlerType === "member",
        evidence_required: [] as string[],
        evidence_format: "",
      };
    }),
    yaml: "",
  };
}

async function loadNativeEnvelope(request: Request) {
  const headers = forwardedHeaders(request);
  if (!headers.Cookie && !headers.Authorization) {
    return { error: json({ available: false, code: "unauthorized", message: "请先登录后再查看工作流" }, 401) };
  }
  const base = apiBase();
  const [workflowsRes, statusesRes, projectsRes] = await Promise.all([
    fetch(`${base}/api/issue-workflows`, { headers, cache: "no-store", signal: AbortSignal.timeout(10000) }),
    fetch(`${base}/api/issue-statuses`, { headers, cache: "no-store", signal: AbortSignal.timeout(10000) }),
    fetch(`${base}/api/projects?include_archived=true`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    }).catch(() => null),
  ]);
  if (workflowsRes.status === 401 || workflowsRes.status === 403) {
    return { error: json({ available: false, code: "unauthorized", message: "当前会话无权查看工作流" }, 403) };
  }
  if (!workflowsRes.ok) {
    return {
      error: json(
        { available: false, code: "workflow_unavailable", message: `读取原生工作流失败（${workflowsRes.status}）` },
        502,
      ),
    };
  }
  const wfBody: unknown = await workflowsRes.json();
  const stBody: unknown = statusesRes.ok ? await statusesRes.json() : { statuses: [] };
  let projectTitles = new Map<string, string>();
  if (projectsRes && projectsRes.ok) {
    try {
      projectTitles = buildProjectTitleMap(await projectsRes.json());
    } catch {
      projectTitles = new Map<string, string>();
    }
  }
  const statusNames = new Map<string, string>();
  const statuses = isRecord(stBody) && Array.isArray(stBody.statuses) ? stBody.statuses : [];
  for (const item of statuses) {
    if (!isRecord(item)) continue;
    const key = asString(item.key);
    if (key) statusNames.set(key, asString(item.name) || key);
  }
  const rawWorkflows =
    isRecord(wfBody) && Array.isArray(wfBody.workflows)
      ? (wfBody.workflows as NativeWorkflow[])
      : Array.isArray(wfBody)
        ? (wfBody as NativeWorkflow[])
        : [];
  if (rawWorkflows.length === 0) {
    return {
      error: json({ available: false, code: "workflow_missing", message: "当前工作区还没有工作流定义" }, 404),
    };
  }
  const workflows = rawWorkflows.map((item) => toDefinition(item, statusNames, projectTitles));
  const requestedProjectId = new URL(request.url).searchParams.get("project_id");
  return {
    envelope: {
      available: true as const,
      repo: "",
      branch: "",
      revision: asString(rawWorkflows[0]?.updated_at),
      active_id: selectActiveWorkflowId(rawWorkflows, requestedProjectId),
      workflows,
    },
  };
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") === "demo" ? "demo" : "live";
  if (mode === "demo") {
    return json(loadDemoWorkflowEnvelope());
  }
  try {
    const result = await loadNativeEnvelope(request);
    if ("envelope" in result) return json(result.envelope);
    return result.error ?? json({ available: false, code: "internal_error", message: "读取工作流定义失败" }, 500);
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
  if (process.env.PIPELINE_CONSOLE_SKIP_AUTH !== "1") {
    const auth = await authorizeLive(request, "修改工作流");
    if (!auth.ok) return json({ ok: false, stage: "auth", error: auth.message }, auth.status);
  }
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, stage: "validate", error: "请求体不是合法 JSON" }, 400);
  }
  const record = isRecord(payload) ? payload : {};
  const workflowId = asString(record.workflow_id);
  if (!workflowId) {
    return json({ ok: false, stage: "validate", error: "缺少 workflow_id" }, 400);
  }
  const steps = parseWorkflowSteps(record.steps);
  const nativeSteps = steps.map((step) => ({
    status_key: step.status_key,
    ...(step.handler_type === "none" ? {} : { handler: { type: step.handler_type, id: step.handler_id } }),
    instructions: step.instructions,
    confirm_before_advance: step.confirm_before_advance,
    skippable: step.skippable,
    next_status_key: step.next_status_key,
    back_status_key: step.back_status_key,
  }));
  try {
    const res = await fetch(`${apiBase()}/api/issue-workflows/${encodeURIComponent(workflowId)}`, {
      method: "PATCH",
      headers: { ...forwardedHeaders(request), "content-type": "application/json" },
      body: JSON.stringify({ steps: nativeSteps }),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      let message = `保存工作流失败（HTTP ${res.status}）`;
      try {
        const text = await res.text();
        const body: unknown = text ? JSON.parse(text) : null;
        if (isRecord(body)) {
          const err = body.error ?? body.message;
          if (typeof err === "string" && err) message = err;
        }
      } catch {
        // keep generic message
      }
      return json({ ok: false, stage: res.status === 409 ? "conflict" : "write", error: message }, res.status === 409 ? 409 : res.status === 403 ? 403 : 400);
    }
    const loaded = await loadNativeEnvelope(request);
    if ("error" in loaded) {
      return json({ ok: true, revision: new Date().toISOString(), workflow: null });
    }
    const workflow =
      loaded.envelope.workflows.find((item) => item.id === workflowId) ?? loaded.envelope.workflows[0];
    return json({ ok: true, workflow, revision: new Date().toISOString() });
  } catch (error) {
    return json(
      { ok: false, stage: "write", error: error instanceof Error ? error.message : "写入工作流失败" },
      502,
    );
  }
}
