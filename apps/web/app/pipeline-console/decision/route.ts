import {
  executeDecision,
  resolveConsoleConfig,
  type DecisionPort,
} from "@multica/custom-requirements/server/pipeline-console";
import {
  authorizeLive,
  createApiBasePort,
  json,
} from "../route-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function createApiPort(request: Request): DecisionPort {
  return createApiBasePort(request);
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
