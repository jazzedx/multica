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
 */

const REQUEST_PATH = (requestId: string) =>
  `/api/workbench/assistant/requests/${encodeURIComponent(requestId)}`;
const REQUEST_CANCEL_PATH = (requestId: string) =>
  `${REQUEST_PATH(requestId)}/cancel`;

export const WORKBENCH_POLL_INTERVAL_MS = 800;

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

export async function requestWorkbenchEndpoint(
  path: string,
  init: RequestInit,
  options: { signal?: AbortSignal; pollIntervalMs?: number } = {},
): Promise<unknown> {
  const signal = options.signal ?? (init.signal instanceof AbortSignal ? init.signal : undefined);
  let raw: unknown;
  try {
    raw = await api.request(path, { ...init, ...(signal ? { signal } : {}) });
  } catch (error) {
    if (signal?.aborted) throw abortError();
    throw error;
  }
  let requestId = pendingRequestId(raw);
  if (!requestId) return raw;

  try {
    for (;;) {
      await wait(options.pollIntervalMs ?? WORKBENCH_POLL_INTERVAL_MS, signal);
      raw = await api.request(
        REQUEST_PATH(requestId),
        signal ? { signal, cache: "no-store" } : { cache: "no-store" },
      );
      const next = pendingRequestId(raw);
      if (!next) return raw;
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
    throw error;
  }
}
