export type BoardsScope = "workspace" | "global";

export type BoardsConfig = {
  serverUrl: string;
  workspaceId: string | null;
  token: string | null;
  sessionCookie: string | null;
  signal?: AbortSignal;
};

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
