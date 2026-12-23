import { handlePipelineWorkspaceRequest } from "@multica/custom-requirements/server/pipeline-console";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

function apiBase(): string {
  const configured =
    process.env.REMOTE_API_URL?.trim() || process.env.NEXT_PUBLIC_API_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  const port = process.env.BACKEND_PORT?.trim() || process.env.API_PORT?.trim() || "8080";
  return `http://localhost:${port}`;
}

/**
 * Thin Next.js adapter for the pipeline console's real Multica workspace view.
 * Session/workspace authorization and aggregation live in the custom package;
 * every request is uncached because it reports live workspace facts.
 */
export async function GET(request: Request): Promise<Response> {
  const result = await handlePipelineWorkspaceRequest({
    request,
    apiBase: apiBase(),
    skipAuth: process.env.PIPELINE_CONSOLE_SKIP_AUTH === "1",
  });
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { "content-type": "application/json; charset=utf-8", ...NO_STORE },
  });
}
