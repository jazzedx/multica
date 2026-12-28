import { randomUUID } from "node:crypto";
import {
  buildNudgeComment,
  nudgeIdempotencyKey,
  validateFollowupRequest,
} from "@multica/custom-requirements/pipeline-console/followup-model";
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

async function cancelTask(request: Request, taskId: string): Promise<void> {
  const res = await fetch(`${apiBase()}/api/tasks/${encodeURIComponent(taskId)}/cancel`, {
    method: "POST",
    headers: { ...forwardedHeaders(request), "content-type": "application/json" },
    body: JSON.stringify({}),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(await upstreamError(res, "取消任务"));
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
  const validation = validateFollowupRequest(payload);
  if (!validation.ok) {
    return json({ ok: false, stage: "validate", error: validation.error }, 400);
  }
  const req = validation.value;
  const port = createApiBasePort(request);
  let statusTo: string | null = null;
  let taskCancelled = false;
  try {
    if (req.action === "nudge") {
      const summary = buildNudgeComment(req);
      const key = nudgeIdempotencyKey(req, Date.now());
      await port.addComment(req.issue_id, summary, key);
      return json({
        ok: true,
        action: "nudge",
        status_to: null,
        task_cancelled: false,
        loop_triggered: false,
        commented: true,
      });
    }
    if (req.action === "cancel_task") {
      await cancelTask(request, req.task_id ?? "");
      taskCancelled = true;
    } else if (req.action === "resume" || req.action === "redispatch") {
      statusTo = req.resume_status_key ?? null;
      if (statusTo) await port.updateIssueStatus(req.issue_id, statusTo);
    } else if (req.action === "terminate") {
      statusTo = "cancelled";
      if (req.expected?.active_task_id) {
        await cancelTask(request, req.expected.active_task_id);
        taskCancelled = true;
      }
      await port.updateIssueStatus(req.issue_id, "cancelled");
    } else if (req.action === "trigger_loop") {
      return json({
        ok: true,
        action: req.action,
        loop_triggered: false,
        loop_message: "由原生任务派发/状态流转触发，无需额外控制循环",
      });
    }
    const summary = `${req.actor} 执行后续操作：${req.action}${req.comment ? `\n\n${req.comment}` : ""}`;
    await port.addComment(req.issue_id, summary, `pipeline-console:followup:${randomUUID()}`);
  } catch (error) {
    return json(
      { ok: false, stage: "state", error: error instanceof Error ? error.message : "执行后续操作失败" },
      502,
    );
  }
  return json({
    ok: true,
    action: req.action,
    status_to: statusTo,
    task_cancelled: taskCancelled,
    loop_triggered: false,
  });
}
