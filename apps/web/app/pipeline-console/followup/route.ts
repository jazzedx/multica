import {
  executeFollowup,
  resolveConsoleConfig,
  type FollowupPort,
} from "@multica/custom-requirements/server/pipeline-console";
import {
  apiBase,
  authorizeLive,
  createApiBasePort,
  forwardedHeaders,
  json,
  upstreamError,
} from "../route-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function createFollowupPort(request: Request): FollowupPort {
  const base = createApiBasePort(request);
  const headers = forwardedHeaders(request);
  const api = apiBase();
  return {
    ...base,
    async cancelTask(taskId) {
      const res = await fetch(`${api}/api/tasks/${encodeURIComponent(taskId)}/cancel`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({}),
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error(await upstreamError(res, "取消任务"));
    },
    async triggerLoop() {
      return { triggered: false, message: "未配置控制循环触发能力" };
    },
  };
}

export async function POST(request: Request): Promise<Response> {
  if (process.env.PIPELINE_CONSOLE_SKIP_AUTH !== "1") {
    const auth = await authorizeLive(request, "执行后续操作");
    if (!auth.ok) return json({ ok: false, stage: "auth", error: auth.message }, auth.status);
  }
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, stage: "validate", error: "请求体不是合法 JSON" }, 400);
  }
  const { repoPath, branch } = resolveConsoleConfig();
  const outcome = await executeFollowup(createFollowupPort(request), {
    repoPath,
    branch,
    payload,
  });
  if (!outcome.ok) {
    const status =
      outcome.stage === "validate"
        ? 400
        : outcome.stage === "conflict"
          ? 409
          : outcome.stage === "state"
            ? 500
            : 502;
    return json(outcome, status);
  }
  return json(outcome);
}
