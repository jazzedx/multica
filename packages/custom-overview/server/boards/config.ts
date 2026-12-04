import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type BoardsConfig = {
  serverUrl: string;
  workspaceId: string;
  token: string;
  refreshSeconds: number;
};

type CliConfig = { server_url?: string; workspace_id?: string; token?: string };

// The local `multica` CLI already stores the developer's server, workspace and
// session token; reusing that config keeps the boards on the same workspace
// the app is showing without a second credential setup.
function readCliConfig(): Partial<BoardsConfig> {
  try {
    const raw = JSON.parse(readFileSync(join(homedir(), ".multica", "config.json"), "utf8")) as CliConfig;
    return { serverUrl: raw.server_url, workspaceId: raw.workspace_id, token: raw.token };
  } catch {
    return {};
  }
}

export function loadBoardsConfig(workspaceIdOverride?: string | null): BoardsConfig | null {
  const cli = readCliConfig();
  const serverUrl = process.env.MULTICA_BOARDS_SERVER_URL?.trim() || cli.serverUrl;
  const workspaceId =
    workspaceIdOverride?.trim() || process.env.MULTICA_BOARDS_WORKSPACE_ID?.trim() || cli.workspaceId;
  const token = process.env.MULTICA_BOARDS_TOKEN?.trim() || cli.token;
  if (!serverUrl || !workspaceId || !token) return null;
  const ttl = Number.parseInt(process.env.MULTICA_BOARDS_REFRESH_SECONDS ?? "", 10);
  return {
    serverUrl: serverUrl.replace(/\/+$/, ""),
    workspaceId,
    token,
    refreshSeconds: Number.isFinite(ttl) && ttl > 0 ? ttl : 30,
  };
}