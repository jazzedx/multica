import { collectViewerGraph } from "@multica/custom-overview/server/boards/store";
import { parseBoardsScope, sessionCookieValue } from "@multica/custom-overview/server/boards/config";
import { resolveDevRemoteApiUrl, resolveRemoteApiUrl } from "@/config/runtime-urls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Every board reads the same viewer graph as JSON; the slug selects which
// emptiness rules apply.
const BOARDS = new Set(["agent-relations", "squad-roundtable", "task-river"]);

export async function GET(
  request: Request,
  context: { params: Promise<{ board: string }> },
): Promise<Response> {
  const { board } = await context.params;
  const headers = new Headers({ "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
  if (!BOARDS.has(board)) return new Response("Not found", { status: 404, headers });

  // Browser views always use the requesting viewer. A missing session must
  // never fall back to the server operator's CLI profile or a shared token.
  const auth = request.headers.get("authorization");
  const token = auth?.match(/^Bearer ([^\s]+)$/i)?.[1] ?? null;
  const sessionCookie = auth ? null : sessionCookieValue(request.headers.get("cookie"));
  if (!token && !sessionCookie) return new Response("Sign in required", { status: 401, headers });
  const url = new URL(request.url);
  const scope = parseBoardsScope(url.searchParams.get("scope"));
  const workspaceId = scope === "global" ? null : url.searchParams.get("ws")?.trim() || null;
  if (scope === "workspace" && !workspaceId)
    return new Response("Workspace required", { status: 400, headers });

  const serverUrl =
    resolveRemoteApiUrl({ REMOTE_API_URL: process.env.MULTICA_BOARDS_SERVER_URL }) ??
    (process.env.NODE_ENV === "development"
      ? resolveDevRemoteApiUrl(process.env)
      : resolveRemoteApiUrl(process.env));
  if (!serverUrl) return new Response("Board service unavailable", { status: 503, headers });

  const controller = new AbortController();
  try {
    const signal = AbortSignal.any([controller.signal, request.signal, AbortSignal.timeout(60_000)]);
    const config = { serverUrl, workspaceId, sessionCookie, token, signal };
    const focusedSquad = board === "squad-roundtable" ? url.searchParams.get("squad") ?? undefined : undefined;
    // Clients send format=graph; the graph is also the answer without it.
    const { graph, warnings } = await collectViewerGraph(config, scope);
    headers.set("x-board-warnings", String(warnings));
    if (
      (focusedSquad && !graph.teams.some((squad) => squad.id === focusedSquad)) ||
      (board === "task-river" && !graph.tasks.length) ||
      (!graph.tasks.length && !graph.actors.some((a) => a.kind !== "member"))
    ) return new Response(null, { status: 204, headers });
    return Response.json(graph, { headers });
  } catch {
    return new Response("Board data unavailable", { status: 502, headers });
  } finally {
    controller.abort();
  }
}
