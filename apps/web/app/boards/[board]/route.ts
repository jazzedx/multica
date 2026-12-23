import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getBoardPayload } from "@multica/custom-overview/server/boards/store";
import { injectSnapshot } from "@multica/custom-overview/server/boards/inject";
import { parseBoardsScope, sessionCookieValue } from "@multica/custom-overview/server/boards/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Board = { file: string; kind: "collab" | "squads" };

const BOARDS: Record<string, Board> = {
  "agent-relations": { file: "agent-relations.html", kind: "collab" },
  "squad-roundtable": { file: "squad-roundtable.html", kind: "squads" },
  "task-river": { file: "task-river.html", kind: "squads" },
};

async function readArtifact(file: string): Promise<string> {
  const candidates = [
    join(process.cwd(), "public", "boards", file),
    join(process.cwd(), "apps", "web", "public", "boards", file),
  ];
  for (const candidate of candidates) {
    try {
      return await readFile(candidate, "utf8");
    } catch {
      // try the next root
    }
  }
  throw new Error(`boards: artifact not found: ${file}`);
}

export async function GET(
  request: Request,
  context: { params: Promise<{ board: string }> },
): Promise<Response> {
  const { board } = await context.params;
  const entry = BOARDS[board];
  if (!entry) return new Response("not found", { status: 404 });

  const url = new URL(request.url);
  const workspaceId = url.searchParams.get("ws");
  const scope = parseBoardsScope(url.searchParams.get("scope"));
  const sessionCookie = sessionCookieValue(request.headers.get("cookie"));
  let html = await readArtifact(entry.file);
  try {
    html = injectSnapshot(html, await getBoardPayload(entry.kind, { workspaceId, scope, sessionCookie }));
  } catch (error) {
    // Without an API server or credentials the page keeps the snapshot
    // embedded at build time instead of failing to render.
    console.warn("[boards] serving embedded snapshot:", error instanceof Error ? error.message : error);
  }
  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}