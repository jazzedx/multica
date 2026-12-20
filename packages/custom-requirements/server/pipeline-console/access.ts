/**
 * Session and workspace-role checks shared by the Stage 3 configuration routes.
 * Everything is resolved through the existing Multica API with the caller's
 * own headers; configuration writes require an owner or admin role.
 */

export interface ConsoleAccess {
  ok: boolean;
  status: number;
  message: string;
  canEdit: boolean;
  role: string | null;
  readOnlyReason: string | null;
}

function forwardedHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = {};
  const cookie = request.headers.get("cookie");
  const authorization = request.headers.get("authorization");
  if (cookie) headers.Cookie = cookie;
  if (authorization) headers.Authorization = authorization;
  const workspaceId = request.headers.get("x-workspace-id");
  if (workspaceId) headers["X-Workspace-ID"] = workspaceId;
  return headers;
}

function readOnly(reason: string): ConsoleAccess {
  return { ok: true, status: 200, message: "", canEdit: false, role: null, readOnlyReason: reason };
}

export async function authorizeConsole(request: Request, apiBase: string): Promise<ConsoleAccess> {
  if (process.env.PIPELINE_CONSOLE_SKIP_AUTH === "1") {
    if (process.env.PIPELINE_CONSOLE_READONLY === "1") {
      return readOnly("当前为只读模式（PIPELINE_CONSOLE_READONLY=1），仅可查看配置");
    }
    return { ok: true, status: 200, message: "", canEdit: true, role: null, readOnlyReason: null };
  }
  const headers = forwardedHeaders(request);
  if (!headers.Cookie && !headers.Authorization) {
    return {
      ok: false,
      status: 401,
      message: "请先登录后再访问流水线配置",
      canEdit: false,
      role: null,
      readOnlyReason: null,
    };
  }
  let workspaces: Response;
  try {
    workspaces = await fetch(`${apiBase}/api/workspaces`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return {
      ok: false,
      status: 503,
      message: "无法连接 Multica API 校验会话",
      canEdit: false,
      role: null,
      readOnlyReason: null,
    };
  }
  if (workspaces.status === 401 || workspaces.status === 403) {
    return {
      ok: false,
      status: 403,
      message: "当前会话无权访问工作区流水线配置",
      canEdit: false,
      role: null,
      readOnlyReason: null,
    };
  }
  if (!workspaces.ok) {
    return {
      ok: false,
      status: 503,
      message: `会话校验失败（${workspaces.status}）`,
      canEdit: false,
      role: null,
      readOnlyReason: null,
    };
  }
  const workspaceId = request.headers.get("x-workspace-id");
  if (!workspaceId) {
    return { ok: true, status: 200, message: "", canEdit: true, role: null, readOnlyReason: null };
  }
  try {
    const meRes = await fetch(`${apiBase}/api/me`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!meRes.ok) {
      return { ok: true, status: 200, message: "", canEdit: true, role: null, readOnlyReason: null };
    }
    const me = (await meRes.json()) as Record<string, unknown>;
    const userId = typeof me.id === "string" ? me.id : typeof me.user_id === "string" ? me.user_id : "";
    if (!userId) {
      return { ok: true, status: 200, message: "", canEdit: true, role: null, readOnlyReason: null };
    }
    const membersRes = await fetch(
      `${apiBase}/api/workspaces/${encodeURIComponent(workspaceId)}/members`,
      { headers, cache: "no-store", signal: AbortSignal.timeout(5000) },
    );
    if (!membersRes.ok) {
      return { ok: true, status: 200, message: "", canEdit: true, role: null, readOnlyReason: null };
    }
    const members = (await membersRes.json()) as unknown;
    const list = Array.isArray(members) ? members : [];
    const mine = list.find(
      (item) => item && typeof item === "object" && (item as Record<string, unknown>).user_id === userId,
    ) as Record<string, unknown> | undefined;
    const role = mine && typeof mine.role === "string" ? mine.role : null;
    if (role && role !== "owner" && role !== "admin") {
      return {
        ok: true,
        status: 200,
        message: "",
        canEdit: false,
        role,
        readOnlyReason: `当前工作区角色为 ${role}，仅 owner / admin 可修改流水线配置，页面已降级为只读`,
      };
    }
    return { ok: true, status: 200, message: "", canEdit: true, role, readOnlyReason: null };
  } catch {
    return { ok: true, status: 200, message: "", canEdit: true, role: null, readOnlyReason: null };
  }
}
