import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { calendarInZone } from "@multica/core/calendar";
import { collectViewerBoard, collectViewerGraph } from "@multica/custom-overview/server/boards/store";
import { injectSnapshot } from "@multica/custom-overview/server/boards/inject";
import { parseBoardsScope, sessionCookieValue } from "@multica/custom-overview/server/boards/config";
import { resolveDevRemoteApiUrl, resolveRemoteApiUrl } from "@/config/runtime-urls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BOARDS = {
  "agent-relations": "collab",
  "squad-roundtable": "squads",
  "task-river": "squads",
} as const;

function isBoard(value: string): value is keyof typeof BOARDS {
  return Object.hasOwn(BOARDS, value);
}

async function readArtifact(file: string) {
  // Use a bounded directory for both the standalone build and the workspace
  // root. The templates contain no embedded workspace data.
  try {
    return await readFile(join(process.cwd(), "board-templates", file), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return readFile(join(process.cwd(), "apps/web/board-templates", file), "utf8");
  }
}

export async function GET(
  request: Request,
  context: { params: Promise<{ board: string }> },
): Promise<Response> {
  const { board: requested } = await context.params;
  const board = requested.replace(/\.html$/, "");
  const headers = new Headers({ "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
  if (!isBoard(board)) return new Response("Not found", { status: 404, headers });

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
    const config = { serverUrl, workspaceId, sessionCookie, token, signal, refreshSeconds: 0 };
    const focusedSquad = board === "squad-roundtable" ? url.searchParams.get("squad") ?? undefined : undefined;
    if (url.searchParams.get("format") === "graph") {
      const { graph, warnings } = await collectViewerGraph(config, scope);
      headers.set("x-board-warnings", String(warnings));
      if (
        (focusedSquad && !graph.teams.some((squad) => squad.id === focusedSquad)) ||
        (board === "task-river" && !graph.tasks.length) ||
        (!graph.tasks.length && !graph.actors.some((a) => a.kind !== "member"))
      ) return new Response(null, { status: 204, headers });
      return Response.json(graph, { headers });
    }
    const [html, runtime, snapshot] = await Promise.all([
      readArtifact(board + ".html"),
      readArtifact("frame.js"),
      collectViewerBoard(BOARDS[board], config, scope, focusedSquad),
    ]);
    headers.set("content-type", "text/html; charset=utf-8");
    headers.set("x-board-warnings", String(snapshot.meta.warnings.length));
    headers.set(
      "content-security-policy",
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'",
    );
    if (
      ("selected_squad_index" in snapshot.meta && snapshot.meta.selected_squad_index === -1) ||
      (board === "task-river" && snapshot.issues.length === 0) ||
      (!snapshot.issues.length && !snapshot.agents.length && !snapshot.squads.length)
    ) {
      return new Response(null, { status: 204, headers });
    }
    const tz = url.searchParams.get("tz");
    const meta = {
      ...snapshot.meta,
      time_zone: tz ? calendarInZone(tz).timeZone : undefined,
      reduce_motion: url.searchParams.get("still") === "1",
    };
    const template = html.replace("/* board-runtime */", () => runtime);
    return new Response(injectSnapshot(template, { ...snapshot, meta }), { headers });
  } catch {
    return new Response("Board data unavailable", { status: 502, headers });
  } finally {
    controller.abort();
  }
}
