import { z } from "zod";
import {
  bridgeStateSchema,
  contractChangeAckRequestSchema,
  contractResultSchema,
  dispatchResultSchema,
  repoFilesSchema,
  repoProbeRequestSchema,
  repoProbeResultSchema,
  uploadResultSchema,
  wishPlanRequestSchema,
  wishPlanResultSchema,
  type BridgeState,
  type ContractRecord,
  type DispatchResult,
  type RepoProbeResult,
  type UploadResult,
  type WishBlueprint,
  type WishPlanRequest,
  type WishPlanResult,
} from "./model";
import { OMAC_COPY } from "./copy";

export const DEFAULT_OMAC_BRIDGE_URL = "http://127.0.0.1:4399";
export const OMAC_HTTP_TIMEOUT_MS = 8_000;
export const OMAC_PLAN_TIMEOUT_MS = 120_000;
export const OMAC_BRIDGE_TOKEN_HEADER = "x-omac-bridge-token";

export const OMAC_RECONNECT_BASE_MS = 1_000;
export const OMAC_RECONNECT_MAX_MS = 10_000;
export const OMAC_HEARTBEAT_INTERVAL_MS = 20_000;
export const OMAC_HEARTBEAT_TIMEOUT_MS = 10_000;

export type OmacBridgeErrorKind =
  | "unreachable"
  | "timeout"
  | "unauthorized"
  | "forbidden"
  | "server"
  | "invalid-response"
  | "request";

export interface OmacBridgeErrorInfo {
  kind: OmacBridgeErrorKind;
  phase: "http" | "websocket";
  target: string;
  status?: number;
  detail?: string;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

function fallbackUrlHint(target: string): string | undefined {
  if (target !== DEFAULT_OMAC_BRIDGE_URL) return undefined;
  const env = typeof process === "undefined" ? undefined : process.env.NODE_ENV;
  if (typeof window !== "undefined") {
    try {
      const host = new URL(window.location.origin).hostname;
      if (!isLoopbackHostname(host)) return OMAC_COPY.fallbackUrlHint;
      return undefined;
    } catch {
      // Fall through to the production check below.
    }
  }
  return env === "production" ? OMAC_COPY.fallbackUrlHint : undefined;
}

function bridgeErrorMessage(info: OmacBridgeErrorInfo): string {
  const target = info.target;
  switch (info.kind) {
    case "unreachable": {
      if (info.phase === "websocket") {
        return `${OMAC_COPY.websocketFailed}${OMAC_COPY.phaseSuffix("WS", target)}`;
      }
      const hint = fallbackUrlHint(target);
      return `${OMAC_COPY.connectionFailed}${OMAC_COPY.phaseSuffix("HTTP", target)}${info.detail ? `：${info.detail}` : ""}${hint ? ` ${hint}` : ""}`;
    }
    case "timeout": {
      const hint = fallbackUrlHint(target);
      return `${info.detail ?? OMAC_COPY.requestTimeout}${OMAC_COPY.phaseSuffix("HTTP", target)}${hint ? ` ${hint}` : ""}`;
    }
    case "unauthorized":
      return `${OMAC_COPY.unauthorized}${OMAC_COPY.phaseSuffix("HTTP", target)}`;
    case "forbidden":
      return `${OMAC_COPY.forbidden}${OMAC_COPY.phaseSuffix("HTTP", target)}`;
    case "server":
      return `${OMAC_COPY.serverFailed(info.status ?? 500)}${OMAC_COPY.phaseSuffix("HTTP", target)}${info.detail ? `：${info.detail}` : ""}`;
    case "invalid-response":
      return info.detail ?? OMAC_COPY.invalidResponse;
    case "request":
      return info.detail ?? OMAC_COPY.requestFailed(info.status ?? 400);
  }
}

export class OmacBridgeError extends Error {
  readonly kind: OmacBridgeErrorKind;
  readonly phase: "http" | "websocket";
  readonly target: string;
  readonly status?: number;

  constructor(info: OmacBridgeErrorInfo) {
    super(bridgeErrorMessage(info));
    this.name = "OmacBridgeError";
    this.kind = info.kind;
    this.phase = info.phase;
    this.target = info.target;
    this.status = info.status;
  }
}

export type BridgeSocketPhase = "connecting" | "open" | "reconnecting";

export interface BridgeSocketStatus {
  phase: BridgeSocketPhase;
  /** Consecutive reconnect attempts since the last successful state message. */
  attempt: number;
  /** Delay before the next reconnect attempt, set while reconnecting. */
  retryInMs?: number;
  error?: Error;
}

export type BridgeSocketStatusListener = (status: BridgeSocketStatus) => void;

/** Exponential backoff (1s, 2s, 4s, 8s, capped at 10s) with +/-20% jitter. */
export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const exponent = Math.max(0, Math.min(30, attempt - 1));
  const base = Math.min(OMAC_RECONNECT_MAX_MS, OMAC_RECONNECT_BASE_MS * 2 ** exponent);
  const jittered = base * (0.8 + random() * 0.4);
  return Math.min(OMAC_RECONNECT_MAX_MS, Math.max(1, Math.round(jittered)));
}

const socketMessageSchema = z.union([
  z.object({
    type: z.literal("state"),
    state: bridgeStateSchema,
  }),
  z.object({ type: z.literal("pong") }),
]);
const errorResponseSchema = z.object({
  error: z.string().optional(),
  message: z.string().optional(),
});
const hitlResultSchema = z.object({ ok: z.literal(true) });
export type HitlResult = z.infer<typeof hitlResultSchema>;

export interface OmacBridge {
  getState(): Promise<BridgeState>;
  getRepoFiles(): Promise<string[]>;
  probeRepo(terms: string[]): Promise<RepoProbeResult>;
  ackRequirementChange(contractId: string, fingerprint: string): Promise<ContractRecord>;
  planWish(request: WishPlanRequest): Promise<WishPlanResult>;
  dispatch(
    blueprint: WishBlueprint,
    parentIssueId?: string,
    projectId?: string,
  ): Promise<DispatchResult>;
  injectHitl(contractId: string, taskId: string, message: string): Promise<HitlResult>;
  refresh(contractId: string): Promise<BridgeState>;
  uploadAttachment(file: File): Promise<UploadResult>;
  subscribe(
    onState: (state: BridgeState) => void,
    onError: (error: Error) => void,
    onStatus?: BridgeSocketStatusListener,
  ): () => void;
}

function configuredBridgeUrl(): string {
  const configured = process.env.NEXT_PUBLIC_OMAC_BRIDGE_URL?.trim();
  if (configured) return configured;
  if (typeof window !== "undefined") {
    try {
      const host = new URL(window.location.origin).hostname;
      // Deployed builds serve the bridge through a same-origin reverse proxy;
      // keeping this runtime fallback avoids relying on build-time env injection.
      if (!isLoopbackHostname(host)) return "/omac-bridge";
    } catch {
      // Fall through to the loopback default.
    }
  }
  return DEFAULT_OMAC_BRIDGE_URL;
}

function configuredBridgeToken(): string {
  return process.env.NEXT_PUBLIC_OMAC_BRIDGE_TOKEN?.trim() || "";
}

// A relative base URL keeps the browser on the current origin, where a reverse
// proxy can reach the loopback-only bridge. Absolute URLs stay supported for
// local development and tests.
function bridgeUrl(baseUrl: string): URL {
  if (/^https?:\/\//i.test(baseUrl)) return new URL(baseUrl);
  const origin = typeof window === "undefined" ? "http://localhost" : window.location.origin;
  return new URL(baseUrl, origin);
}

function webSocketUrl(baseUrl: string, token: string): string {
  const url = bridgeUrl(baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/$/, "")}/ws`;
  url.search = "";
  url.hash = "";
  if (token) url.searchParams.set("token", token);
  return url.toString();
}

export class OmacBridgeClient implements OmacBridge {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(baseUrl = configuredBridgeUrl(), token = configuredBridgeToken()) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.token = token;
  }

  getState(): Promise<BridgeState> {
    return this.request("/api/state", bridgeStateSchema);
  }

  async getRepoFiles(): Promise<string[]> {
    const result = await this.request("/api/repo/files", repoFilesSchema);
    return result.files;
  }

  probeRepo(terms: string[]): Promise<RepoProbeResult> {
    const validated = repoProbeRequestSchema.parse({ terms });
    return this.request("/api/repo/probe", repoProbeResultSchema, {
      method: "POST",
      body: JSON.stringify(validated),
    });
  }

  async ackRequirementChange(contractId: string, fingerprint: string): Promise<ContractRecord> {
    const validated = contractChangeAckRequestSchema.parse({ contractId, fingerprint });
    const result = await this.request("/api/contracts/requirement/ack", contractResultSchema, {
      method: "POST",
      body: JSON.stringify(validated),
    });
    return result.contract;
  }

  planWish(request: WishPlanRequest): Promise<WishPlanResult> {
    const validated = wishPlanRequestSchema.parse(request);
    return this.request(
      "/api/wish/plan",
      wishPlanResultSchema,
      {
        method: "POST",
        body: JSON.stringify(validated),
      },
      OMAC_PLAN_TIMEOUT_MS,
      OMAC_COPY.planTimeout,
    );
  }

  dispatch(
    blueprint: WishBlueprint,
    parentIssueId?: string,
    projectId?: string,
  ): Promise<DispatchResult> {
    const trimmedParent = parentIssueId?.trim();
    const trimmedProject = projectId?.trim();
    return this.request("/api/wish/dispatch", dispatchResultSchema, {
      method: "POST",
      body: JSON.stringify({
        blueprint,
        ...(trimmedParent ? { parentIssueId: trimmedParent } : {}),
        ...(trimmedProject ? { projectId: trimmedProject } : {}),
      }),
    });
  }

  injectHitl(contractId: string, taskId: string, message: string): Promise<HitlResult> {
    return this.request("/api/runtime/hitl", hitlResultSchema, {
      method: "POST",
      body: JSON.stringify({ contractId, taskId, message }),
    });
  }

  refresh(contractId: string): Promise<BridgeState> {
    return this.request("/api/multica/refresh", bridgeStateSchema, {
      method: "POST",
      body: JSON.stringify({ contractId }),
    });
  }

  async uploadAttachment(file: File): Promise<UploadResult> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return this.request("/api/attachments", uploadResultSchema, {
      method: "POST",
      body: JSON.stringify({
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        data: btoa(binary),
      }),
    });
  }

  subscribe(
    onState: (state: BridgeState) => void,
    onError: (error: Error) => void,
    onStatus?: BridgeSocketStatusListener,
  ): () => void {
    let stopped = false;
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let pongTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let errorReported = false;

    const clearHeartbeat = () => {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (pongTimer !== null) {
        clearTimeout(pongTimer);
        pongTimer = null;
      }
    };

    const clearRetry = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const reportError = (error: Error) => {
      if (stopped || errorReported) return;
      errorReported = true;
      onError(error);
    };

    const teardownSocket = () => {
      clearHeartbeat();
      const current = socket;
      socket = null;
      if (current) {
        try {
          current.close();
        } catch {
          // Already closed.
        }
      }
    };

    const startHeartbeat = (ws: WebSocket) => {
      if (stopped || heartbeatTimer !== null) return;
      heartbeatTimer = setInterval(() => {
        if (stopped || socket !== ws) return;
        try {
          ws.send(JSON.stringify({ type: "ping" }));
        } catch {
          // A send failure is handled by the watchdog timeout below.
        }
        if (pongTimer !== null) clearTimeout(pongTimer);
        pongTimer = setTimeout(() => {
          pongTimer = null;
          if (stopped || socket !== ws) return;
          scheduleReconnect("unreachable");
        }, OMAC_HEARTBEAT_TIMEOUT_MS);
      }, OMAC_HEARTBEAT_INTERVAL_MS);
    };

    const scheduleReconnect = (kind: "unreachable" | "timeout") => {
      if (stopped) return;
      teardownSocket();
      attempt += 1;
      const delay = reconnectDelayMs(attempt);
      const error = new OmacBridgeError({
        kind,
        phase: "websocket",
        target: this.baseUrl,
      });
      onStatus?.({ phase: "reconnecting", attempt, retryInMs: delay, error });
      clearRetry();
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, delay);
    };

    const handleMessage = (ws: WebSocket, event: MessageEvent) => {
      if (stopped || socket !== ws) return;
      if (pongTimer !== null) {
        clearTimeout(pongTimer);
        pongTimer = null;
      }
      let state: BridgeState;
      try {
        const payload: unknown = JSON.parse(String(event.data));
        const message = socketMessageSchema.parse(payload);
        if (message.type === "pong") return;
        state = message.state;
      } catch {
        reportError(new Error(OMAC_COPY.invalidResponse));
        return;
      }
      errorReported = false;
      startHeartbeat(ws);
      const wasReconnect = attempt > 0;
      attempt = 0;
      onStatus?.({ phase: "open", attempt: 0 });
      onState(state);
      if (wasReconnect) {
        // A reconnected socket may have missed broadcasts; reconcile with the
        // full server snapshot before declaring the view current.
        void this.getState()
          .then((fresh) => {
            if (!stopped && socket === ws) onState(fresh);
          })
          .catch(() => undefined);
      }
    };

    const connect = () => {
      if (stopped) return;
      let ws: WebSocket;
      try {
        ws = new WebSocket(webSocketUrl(this.baseUrl, this.token));
      } catch {
        scheduleReconnect("unreachable");
        return;
      }
      socket = ws;
      if (attempt === 0) {
        onStatus?.({ phase: "connecting", attempt: 0 });
      } else {
        onStatus?.({ phase: "reconnecting", attempt, error: new OmacBridgeError({
          kind: "unreachable",
          phase: "websocket",
          target: this.baseUrl,
        }) });
      }

      ws.addEventListener("open", () => {
        if (stopped || socket !== ws) return;
        startHeartbeat(ws);
      });
      ws.addEventListener("message", (event) => handleMessage(ws, event as MessageEvent));
      ws.addEventListener("error", () => {
        if (stopped || socket !== ws) return;
        scheduleReconnect("unreachable");
      });
      ws.addEventListener("close", () => {
        if (stopped || socket !== ws) return;
        scheduleReconnect("unreachable");
      });
    };

    connect();

    return () => {
      stopped = true;
      clearRetry();
      teardownSocket();
    };
  }

  private async request<T>(
    path: string,
    schema: z.ZodType<T>,
    init: RequestInit = {},
    timeoutMs: number = OMAC_HTTP_TIMEOUT_MS,
    timeoutMessage: string = OMAC_COPY.requestTimeout,
  ): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const headers = new Headers(init.headers);
    if (init.body && !(init.body instanceof FormData)) {
      headers.set("Content-Type", "application/json");
    }
    headers.set("Accept", "application/json");
    if (this.token) headers.set(OMAC_BRIDGE_TOKEN_HEADER, this.token);

    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        signal: controller.signal,
      });
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        if (!response.ok) {
          throw new OmacBridgeError({
            kind: response.status === 401
              ? "unauthorized"
              : response.status === 403
                ? "forbidden"
                : response.status >= 500
                  ? "server"
                  : "request",
            phase: "http",
            target: this.baseUrl,
            status: response.status,
            detail: response.status >= 500
              ? OMAC_COPY.requestFailed(response.status)
              : undefined,
          });
        }
        throw new OmacBridgeError({
          kind: "invalid-response",
          phase: "http",
          target: this.baseUrl,
          detail: OMAC_COPY.invalidResponse,
        });
      }
      if (!response.ok) {
        const serverError = errorResponseSchema.safeParse(payload);
        const detail = serverError.success
          ? serverError.data.error ?? serverError.data.message
          : undefined;
        if (response.status === 401 || response.status === 403 || response.status >= 500) {
          throw new OmacBridgeError({
            kind: response.status === 401
              ? "unauthorized"
              : response.status === 403
                ? "forbidden"
                : "server",
            phase: "http",
            target: this.baseUrl,
            status: response.status,
            detail: response.status >= 500 ? detail : undefined,
          });
        }
        throw new OmacBridgeError({
          kind: "request",
          phase: "http",
          target: this.baseUrl,
          status: response.status,
          detail: detail || OMAC_COPY.requestFailed(response.status),
        });
      }
      return schema.parse(payload);
    } catch (error) {
      if (error instanceof OmacBridgeError) throw error;
      if (error instanceof Error && error.name === "AbortError") {
        throw new OmacBridgeError({
          kind: "timeout",
          phase: "http",
          target: this.baseUrl,
          detail: timeoutMessage,
        });
      }
      if (error instanceof z.ZodError) {
        const detail = error.issues.map((issue) => issue.message).filter(Boolean).join("；");
        throw new OmacBridgeError({
          kind: "invalid-response",
          phase: "http",
          target: this.baseUrl,
          detail: detail ? `${OMAC_COPY.invalidResponse} ${detail}` : OMAC_COPY.invalidResponse,
        });
      }
      throw new OmacBridgeError({
        kind: "unreachable",
        phase: "http",
        target: this.baseUrl,
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      clearTimeout(timeout);
    }
  }
}
