import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type BoardsScope = "workspace" | "global";

export type BoardsConfig = {
  serverUrl: string;
  workspaceId: string | null;
  token: string | null;
  sessionCookie: string | null;
  refreshSeconds: number;
  signal?: AbortSignal;
};

export type BoardsRequest = {
  workspaceId?: string | null;
  scope?: BoardsScope;
  sessionCookie?: string | null;
};

type CliConfig = { server_url?: string; workspace_id?: string; token?: string };

export function parseBoardsScope(value: string | null | undefined): BoardsScope {
  return value === "global" ? "global" : "workspace";
}

export function sessionCookieValue(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === "multica_auth") return rest.join("=") || null;
  }
  return null;
}

// Fall back to the local `multica` CLI config for bare-metal runs. In the
// self-hosted stack the web process reaches the API through REMOTE_API_URL and
// authenticates with the browser's session cookie instead of a CLI token.
function readCliConfig(): Partial<BoardsConfig> {
  try {
    const raw = JSON.parse(readFileSync(join(homedir(), ".multica", "config.json"), "utf8")) as CliConfig;
    return { serverUrl: raw.server_url, workspaceId: raw.workspace_id, token: raw.token };
  } catch {
    return {};
  }
}

export function loadBoardsConfig(request: BoardsRequest = {}): BoardsConfig | null {
  const cli = readCliConfig();
  const serverUrl =
    process.env.MULTICA_BOARDS_SERVER_URL?.trim() ||
    process.env.REMOTE_API_URL?.trim() ||
    process.env.NEXT_PUBLIC_API_URL?.trim() ||
    cli.serverUrl;
  const token = process.env.MULTICA_BOARDS_TOKEN?.trim() || cli.token || null;
  const sessionCookie = request.sessionCookie?.trim() || null;
  const workspaceId =
    request.scope === "global"
      ? null
      : request.workspaceId?.trim() ||
        process.env.MULTICA_BOARDS_WORKSPACE_ID?.trim() ||
        cli.workspaceId ||
        null;
  if (!serverUrl || (!token && !sessionCookie)) return null;
  const ttl = Number.parseInt(process.env.MULTICA_BOARDS_REFRESH_SECONDS ?? "", 10);
  return {
    serverUrl: serverUrl.replace(/\/+$/, ""),
    workspaceId,
    token,
    sessionCookie,
    refreshSeconds: Number.isFinite(ttl) && ttl > 0 ? ttl : 30,
  };
}
