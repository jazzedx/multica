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

const socketMessageSchema = z.object({
  type: z.literal("state"),
  state: bridgeStateSchema,
});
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
  ): () => void;
}

function configuredBridgeUrl(): string {
  return process.env.NEXT_PUBLIC_OMAC_BRIDGE_URL?.trim() || DEFAULT_OMAC_BRIDGE_URL;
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
  ): () => void {
    const socket = new WebSocket(webSocketUrl(this.baseUrl, this.token));
    let closed = false;
    let errorReported = false;

    const reportError = (error: Error) => {
      if (closed || errorReported) return;
      errorReported = true;
      onError(error);
    };

    socket.addEventListener("message", (event) => {
      if (closed) return;
      try {
        const payload: unknown = JSON.parse(String(event.data));
        const message = socketMessageSchema.parse(payload);
        errorReported = false;
        onState(message.state);
      } catch {
        reportError(new Error(OMAC_COPY.invalidResponse));
      }
    });
    socket.addEventListener("error", () => {
      reportError(new Error(OMAC_COPY.websocketFailed));
    });
    socket.addEventListener("close", () => {
      reportError(new Error(OMAC_COPY.websocketFailed));
    });

    return () => {
      closed = true;
      socket.close();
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
        if (!response.ok) throw new Error(OMAC_COPY.requestFailed(response.status));
        throw new Error(OMAC_COPY.invalidResponse);
      }
      if (!response.ok) {
        const serverError = errorResponseSchema.safeParse(payload);
        const detail = serverError.success
          ? serverError.data.error ?? serverError.data.message
          : undefined;
        throw new Error(detail || OMAC_COPY.requestFailed(response.status));
      }
      return schema.parse(payload);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(timeoutMessage);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}
