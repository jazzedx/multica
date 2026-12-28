import { api } from "@multica/core/api";

/**
 * Client-side transport for the workbench assistant endpoints.
 *
 * The server now runs the assistant on a workspace agent, so a submission
 * answers `{ pending: true, requestId }` while the run is still queued or
 * running. This helper polls the request endpoint until a terminal reply
 * arrives and returns that final payload unchanged; callers keep their existing
 * parsing/validation. A response that is already terminal (or a mocked direct
 * reply) is returned as-is. Aborting the supplied signal cancels the active
 * server request best-effort.
 *
 * Submission and polling carry independent budgets so a gateway cut (504) or a
 * local timeout never surfaces as a bare HTTP error: callers receive a typed
 * `WorkbenchTransportError` that tells them whether the request may still be in
 * flight on the server and whether retrying can recover it.
 */

const REQUEST_PATH = (requestId: string) =>
  `/api/workbench/assistant/requests/${encodeURIComponent(requestId)}`;
const REQUEST_CANCEL_PATH = (requestId: string) =>
  `${REQUEST_PATH(requestId)}/cancel`;

export const WORKBENCH_POLL_INTERVAL_MS = 800;
/** Bounds the POST phase only; the agent run keeps running server-side. */
export const DEFAULT_SUBMIT_TIMEOUT_MS = 20_000;
/** Slightly above the server's 5-minute run budget so its structured timeout arrives first. */
export const DEFAULT_POLL_TIMEOUT_MS = 330_000;
/** Short backoff between failed poll attempts (non-abort transport failures). */
export const DEFAULT_POLL_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000];

export type WorkbenchTransportErrorKind =
  | "submit_timeout" // POST exceeded submitTimeoutMs and was aborted locally
  | "gateway_timeout" // 502/503/504 from a proxy/gateway
  | "network" // connection reset / offline
  | "server_error" // other 4xx/5xx, or a request the server no longer knows
  | "poll_timeout"; // total polling budget exhausted while queued/running

export type WorkbenchTransportPhase = "submitting" | "pending" | "completed";

export class WorkbenchTransportError extends Error {
  readonly kind: WorkbenchTransportErrorKind;
  readonly status?: number;
  readonly requestId?: string;
  readonly retryable: boolean;
  /** The server may still have accepted the submission (ambiguous timeout/504). */
  readonly unknownInFlight: boolean;

  constructor(
    kind: WorkbenchTransportErrorKind,
    message: string,
    options: {
      status?: number;
      requestId?: string;
      retryable?: boolean;
      unknownInFlight?: boolean;
      cause?: unknown;
    } = {},
  ) {
    super(message);
    this.name = "WorkbenchTransportError";
    this.kind = kind;
    this.status = options.status;
    this.requestId = options.requestId;
    this.retryable = options.retryable ?? kind !== "server_error";
    this.unknownInFlight = options.unknownInFlight ?? false;
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export function isWorkbenchTransportError(error: unknown): error is WorkbenchTransportError {
  return error instanceof WorkbenchTransportError;
}

interface PendingResponse {
  pending: true;
  requestId: string;
}

function pendingRequestId(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record.pending !== true) return null;
  const requestId = typeof record.requestId === "string" ? record.requestId.trim() : "";
  return requestId || null;
}

export function isPendingWorkbenchResponse(raw: unknown): raw is PendingResponse {
  return pendingRequestId(raw) !== null;
}

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function statusOf(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null) {
    const record = error as { status?: unknown; statusCode?: unknown };
    if (typeof record.status === "number") return record.status;
    if (typeof record.statusCode === "number") return record.statusCode;
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  const match = /\b(502|503|504|404|500)\b/.exec(message);
  return match ? Number(match[1]) : undefined;
}

function transportErrorFrom(
  error: unknown,
  phase: "submit" | "poll",
  requestId?: string,
): WorkbenchTransportError {
  if (error instanceof WorkbenchTransportError) return error;
  const status = statusOf(error);
  const message = error instanceof Error && error.message ? error.message : String(error ?? "");
  if (status === 502 || status === 503 || status === 504) {
    return new WorkbenchTransportError("gateway_timeout", message || `HTTP ${status}`, {
      status,
      requestId,
      retryable: true,
      unknownInFlight: phase === "submit" || requestId !== undefined,
      cause: error,
    });
  }
  if (status === 404 && phase === "poll") {
    return new WorkbenchTransportError("poll_timeout", "助手请求已失效，可刷新后回看会话", {
      status,
      requestId,
      retryable: true,
      cause: error,
    });
  }
  if (status !== undefined && status >= 400) {
    return new WorkbenchTransportError("server_error", message || `HTTP ${status}`, {
      status,
      requestId,
      retryable: false,
      cause: error,
    });
  }
  return new WorkbenchTransportError("network", message || "网络连接中断", {
    requestId,
    retryable: true,
    unknownInFlight: phase === "submit" || requestId !== undefined,
    cause: error,
  });
}

export interface WorkbenchRequestOptions {
  signal?: AbortSignal;
  pollIntervalMs?: number;
  submitTimeoutMs?: number;
  pollTimeoutMs?: number;
  pollRetryDelaysMs?: readonly number[];
  onPhase?: (phase: WorkbenchTransportPhase) => void;
}

export type WorkbenchSubmitResult =
  | { kind: "terminal"; raw: unknown }
  | { kind: "pending"; requestId: string };

export interface WorkbenchSubmitOptions {
  signal?: AbortSignal;
  submitTimeoutMs?: number;
  onPhase?: (phase: WorkbenchTransportPhase) => void;
}

function resolveSignal(signal: AbortSignal | undefined, init: RequestInit): AbortSignal | undefined {
  if (signal) return signal;
  return init.signal instanceof AbortSignal ? init.signal : undefined;
}

/**
 * POST once and report whether the server accepted the run as pending or
 * answered with a terminal payload. Never polls: callers decide when (and
 * whether) to await the terminal result via {@link pollWorkbenchRequest}.
 */
export async function submitWorkbenchRequest(
  path: string,
  init: RequestInit,
  options: WorkbenchSubmitOptions = {},
): Promise<WorkbenchSubmitResult> {
  const signal = resolveSignal(options.signal, init);
  const submitTimeoutMs = options.submitTimeoutMs ?? DEFAULT_SUBMIT_TIMEOUT_MS;
  const submitController = new AbortController();
  let submitTimedOut = false;
  const onExternalAbort = () => submitController.abort();
  if (signal?.aborted) submitController.abort();
  else signal?.addEventListener("abort", onExternalAbort, { once: true });
  const submitTimer =
    submitTimeoutMs > 0
      ? setTimeout(() => {
          submitTimedOut = true;
          submitController.abort();
        }, submitTimeoutMs)
      : null;

  options.onPhase?.("submitting");
  let raw: unknown;
  try {
    raw = await api.request(path, { ...init, signal: submitController.signal });
  } catch (error) {
    if (submitTimedOut) {
      throw new WorkbenchTransportError("submit_timeout", "助手提交超时，请求可能仍在处理中", {
        retryable: true,
        unknownInFlight: true,
        cause: error,
      });
    }
    if (signal?.aborted) throw abortError();
    throw transportErrorFrom(error, "submit");
  } finally {
    if (submitTimer !== null) clearTimeout(submitTimer);
    signal?.removeEventListener("abort", onExternalAbort);
  }

  const requestId = pendingRequestId(raw);
  if (!requestId) {
    options.onPhase?.("completed");
    return { kind: "terminal", raw };
  }
  options.onPhase?.("pending");
  return { kind: "pending", requestId };
}

export interface WorkbenchPollOptions {
  signal?: AbortSignal;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  pollRetryDelaysMs?: readonly number[];
  onPhase?: (phase: "pending" | "completed") => void;
}

/**
 * Poll a server-accepted request until its terminal payload arrives. Aborting
 * the signal cancels the active server request best-effort before rejecting
 * with an AbortError.
 */
export async function pollWorkbenchRequest(
  initialRequestId: string,
  options: WorkbenchPollOptions = {},
): Promise<unknown> {
  const signal = options.signal;
  const pollTimeoutMs = options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
  const pollRetryDelays = options.pollRetryDelaysMs ?? DEFAULT_POLL_RETRY_DELAYS_MS;
  let requestId = initialRequestId;
  options.onPhase?.("pending");
  const pollDeadline = Date.now() + pollTimeoutMs;
  try {
    for (;;) {
      const remaining = pollDeadline - Date.now();
      if (remaining <= 0) {
        throw new WorkbenchTransportError("poll_timeout", "助手仍在分析，可稍后回看", {
          requestId,
          retryable: true,
          unknownInFlight: true,
        });
      }
      await wait(Math.min(options.pollIntervalMs ?? WORKBENCH_POLL_INTERVAL_MS, remaining), signal);

      let nextRaw: unknown;
      let attempt = 0;
      for (;;) {
        try {
          nextRaw = await api.request(
            REQUEST_PATH(requestId),
            signal ? { signal, cache: "no-store" } : { cache: "no-store" },
          );
          break;
        } catch (error) {
          if (signal?.aborted) throw abortError();
          const delay = pollRetryDelays[attempt];
          attempt += 1;
          if (delay === undefined) {
            const transport = transportErrorFrom(error, "poll", requestId);
            if (transport.kind === "server_error") {
              throw new WorkbenchTransportError("poll_timeout", "助手请求已失效，可稍后回看", {
                ...(transport.status !== undefined ? { status: transport.status } : {}),
                requestId,
                retryable: true,
                unknownInFlight: true,
                cause: error,
              });
            }
            throw transport;
          }
          const budget = pollDeadline - Date.now();
          if (budget <= 0) {
            throw new WorkbenchTransportError("poll_timeout", "助手仍在分析，可稍后回看", {
              requestId,
              retryable: true,
              unknownInFlight: true,
            });
          }
          await wait(Math.min(delay, budget), signal);
        }
      }
      const next = pendingRequestId(nextRaw);
      if (!next) {
        options.onPhase?.("completed");
        return nextRaw;
      }
      requestId = next;
    }
  } catch (error) {
    if (signal?.aborted) {
      try {
        await api.request(REQUEST_CANCEL_PATH(requestId), { method: "POST" });
      } catch {
        // Cancellation is best-effort; the surface already shows the abort.
      }
      throw abortError();
    }
    if (error instanceof WorkbenchTransportError) {
      throw new WorkbenchTransportError(error.kind, error.message, {
        ...(error.status !== undefined ? { status: error.status } : {}),
        requestId: error.requestId ?? requestId,
        retryable: error.retryable,
        unknownInFlight: error.unknownInFlight,
        cause: error,
      });
    }
    throw transportErrorFrom(error, "poll", requestId);
  }
}

export async function requestWorkbenchEndpoint(
  path: string,
  init: RequestInit,
  options: WorkbenchRequestOptions = {},
): Promise<unknown> {
  const signal = resolveSignal(options.signal, init);
  const submitted = await submitWorkbenchRequest(path, init, {
    ...(signal ? { signal } : {}),
    ...(options.submitTimeoutMs !== undefined ? { submitTimeoutMs: options.submitTimeoutMs } : {}),
    ...(options.onPhase ? { onPhase: options.onPhase } : {}),
  });
  if (submitted.kind === "terminal") return submitted.raw;
  return pollWorkbenchRequest(submitted.requestId, {
    ...(signal ? { signal } : {}),
    ...(options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : {}),
    ...(options.pollTimeoutMs !== undefined ? { pollTimeoutMs: options.pollTimeoutMs } : {}),
    ...(options.pollRetryDelaysMs !== undefined
      ? { pollRetryDelaysMs: options.pollRetryDelaysMs }
      : {}),
    ...(options.onPhase
      ? {
          onPhase: (phase) => {
            if (phase === "completed") options.onPhase?.("completed");
          },
        }
      : {}),
  });
}
