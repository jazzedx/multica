import { randomUUID } from "node:crypto";
import {
  composeDecision,
  createDecisionId,
  validateDecisionRequest,
} from "@multica/custom-requirements/pipeline-console/decision-model";
import { authorizeLive, createApiBasePort, json } from "../route-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
  const validation = validateDecisionRequest(payload);
  if (!validation.ok) {
    return json({ ok: false, stage: "validate", error: validation.error }, 400);
  }
  const id = createDecisionId(Date.now(), randomUUID());
  const composed = composeDecision({
    id,
    at: new Date().toISOString(),
    request: validation.value,
  });
  const port = createApiBasePort(request);
  try {
    await port.addComment(validation.value.issue_id, composed.comment, composed.idempotencyKey);
  } catch (error) {
    return json(
      { ok: false, stage: "comment", error: error instanceof Error ? error.message : "发布评论失败" },
      502,
    );
  }
  let statusUpdated: string | null = null;
  if (composed.statusUpdate) {
    try {
      await port.updateIssueStatus(composed.statusUpdate.issue_id, composed.statusUpdate.status);
      statusUpdated = composed.statusUpdate.status;
    } catch (error) {
      return json(
        { ok: false, stage: "status", error: error instanceof Error ? error.message : "更新状态失败" },
        502,
      );
    }
  }
  return json({
    ok: true,
    decision: { ...composed.record, path: "" },
    comment: composed.comment,
    status_updated: statusUpdated,
  });
}
