// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    request: (...args: unknown[]) => mocks.request(...args),
  },
}));

import {
  WorkbenchTransportError,
  isPendingWorkbenchResponse,
  pollWorkbenchRequest,
  requestWorkbenchEndpoint,
  submitWorkbenchRequest,
} from "./workbench-async";

describe("workbench async transport", () => {
  beforeEach(() => {
    mocks.request.mockReset();
  });

  it("returns a terminal response without polling", async () => {
    mocks.request.mockResolvedValueOnce({ available: true, reply: "好的" });

    const result = await requestWorkbenchEndpoint("/api/workbench/assistant", {
      method: "POST",
      body: "{}",
    });

    expect(result).toEqual({ available: true, reply: "好的" });
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("polls a pending request until the terminal reply arrives", async () => {
    mocks.request
      .mockResolvedValueOnce({ available: false, pending: true, requestId: "req-1" })
      .mockResolvedValueOnce({ available: false, pending: true, requestId: "req-1" })
      .mockResolvedValueOnce({ available: true, reply: "已完成" });

    const result = await requestWorkbenchEndpoint(
      "/api/workbench/assistant",
      { method: "POST", body: "{}" },
      { pollIntervalMs: 1 },
    );

    expect(result).toEqual({ available: true, reply: "已完成" });
    expect(mocks.request).toHaveBeenCalledTimes(3);
    expect(mocks.request.mock.calls[1]?.[0]).toBe(
      "/api/workbench/assistant/requests/req-1",
    );
  });

  it("polls with no-store so a cached pending response cannot stall the loop", async () => {
    mocks.request
      .mockResolvedValueOnce({ available: false, pending: true, requestId: "req-cache" })
      .mockResolvedValueOnce({ available: true, reply: "完成" });

    await requestWorkbenchEndpoint(
      "/api/workbench/assistant",
      { method: "POST", body: "{}" },
      { pollIntervalMs: 1 },
    );

    expect(mocks.request.mock.calls[1]?.[0]).toBe(
      "/api/workbench/assistant/requests/req-cache",
    );
    expect(mocks.request.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("cancels the active server request when aborted", async () => {
    const controller = new AbortController();
    mocks.request
      .mockResolvedValueOnce({ available: false, pending: true, requestId: "req-2" })
      .mockImplementationOnce(async () => {
        controller.abort();
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      })
      .mockResolvedValueOnce({ cancelled: true });

    await expect(
      requestWorkbenchEndpoint(
        "/api/workbench/assistant",
        { method: "POST", body: "{}" },
        { signal: controller.signal, pollIntervalMs: 1 },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(mocks.request).toHaveBeenLastCalledWith(
      "/api/workbench/assistant/requests/req-2/cancel",
      { method: "POST" },
    );
  });

  it("surfaces a terminal unavailable response for the caller to degrade", async () => {
    mocks.request
      .mockResolvedValueOnce({ available: false, pending: true, requestId: "req-3" })
      .mockResolvedValueOnce({
        available: false,
        reason: "助手智能体运行时离线",
        retryable: true,
      });

    const result = (await requestWorkbenchEndpoint(
      "/api/workbench/assistant",
      { method: "POST", body: "{}" },
      { pollIntervalMs: 1 },
    )) as { available: boolean; reason: string; retryable: boolean };

    expect(result).toEqual({
      available: false,
      reason: "助手智能体运行时离线",
      retryable: true,
    });
    expect(isPendingWorkbenchResponse(result)).toBe(false);
  });

  it("maps a bare 504 during submission to a retryable gateway_timeout", async () => {
    mocks.request.mockRejectedValueOnce(
      Object.assign(new Error("504 Gateway Time-out"), { status: 504 }),
    );

    const caught = await requestWorkbenchEndpoint(
      "/api/workbench/assistant",
      { method: "POST", body: "{}" },
      { pollIntervalMs: 1 },
    ).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(WorkbenchTransportError);
    expect(caught).toMatchObject({
      kind: "gateway_timeout",
      status: 504,
      retryable: true,
      unknownInFlight: true,
    });
  });

  it("aborts a POST that exceeds the submit budget as submit_timeout", async () => {
    mocks.request.mockImplementationOnce(
      (_path: string, init: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        }),
    );

    const caught = await requestWorkbenchEndpoint(
      "/api/workbench/assistant",
      { method: "POST", body: "{}" },
      { submitTimeoutMs: 5, pollIntervalMs: 1 },
    ).catch((error: unknown) => error);

    expect(caught).toMatchObject({
      name: "WorkbenchTransportError",
      kind: "submit_timeout",
      retryable: true,
      unknownInFlight: true,
    });
  });

  it("maps a network failure before any pending response to retryable network error", async () => {
    mocks.request.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await expect(
      requestWorkbenchEndpoint(
        "/api/workbench/assistant",
        { method: "POST", body: "{}" },
        { pollIntervalMs: 1 },
      ),
    ).rejects.toMatchObject({ kind: "network", retryable: true, unknownInFlight: true });
  });

  it("retries transient poll failures and eventually returns the terminal reply", async () => {
    mocks.request
      .mockResolvedValueOnce({ available: false, pending: true, requestId: "req-retry" })
      .mockRejectedValueOnce(Object.assign(new Error("503 Service Unavailable"), { status: 503 }))
      .mockRejectedValueOnce(new TypeError("socket hang up"))
      .mockResolvedValueOnce({ available: true, reply: "恢复成功" });

    const result = await requestWorkbenchEndpoint(
      "/api/workbench/assistant",
      { method: "POST", body: "{}" },
      { pollIntervalMs: 1, pollRetryDelaysMs: [1, 1] },
    );

    expect(result).toEqual({ available: true, reply: "恢复成功" });
    expect(mocks.request).toHaveBeenCalledTimes(4);
  });

  it("reports poll_timeout with the requestId when the poll budget is exhausted", async () => {    mocks.request.mockImplementation(async (path: string) =>
      path.includes("/requests/")
        ? { available: false, pending: true, requestId: "req-slow" }
        : { available: false, pending: true, requestId: "req-slow" },
    );

    const caught = await requestWorkbenchEndpoint(
      "/api/workbench/assistant",
      { method: "POST", body: "{}" },
      { pollIntervalMs: 5, pollTimeoutMs: 12 },
    ).catch((error: unknown) => error);

    expect(caught).toMatchObject({
      name: "WorkbenchTransportError",
      kind: "poll_timeout",
      requestId: "req-slow",
      retryable: true,
      unknownInFlight: true,
    });
  });

  it("submit returns pending immediately without polling", async () => {
    mocks.request.mockResolvedValueOnce({ available: false, pending: true, requestId: "req-split" });
    const phases: string[] = [];

    const result = await submitWorkbenchRequest(
      "/api/workbench/assistant",
      { method: "POST", body: "{}" },
      { onPhase: (phase) => phases.push(phase) },
    );

    expect(result).toEqual({ kind: "pending", requestId: "req-split" });
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(phases).toEqual(["submitting", "pending"]);
  });

  it("submit returns a terminal payload without polling", async () => {
    mocks.request.mockResolvedValueOnce({ available: true, reply: "同步完成" });
    const phases: string[] = [];

    const result = await submitWorkbenchRequest(
      "/api/workbench/assistant",
      { method: "POST", body: "{}" },
      { onPhase: (phase) => phases.push(phase) },
    );

    expect(result).toEqual({ kind: "terminal", raw: { available: true, reply: "同步完成" } });
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(phases).toEqual(["submitting", "completed"]);
  });

  it("poll fetches the terminal payload for an already accepted request", async () => {
    mocks.request
      .mockResolvedValueOnce({ available: false, pending: true, requestId: "req-ok" })
      .mockResolvedValueOnce({ available: true, reply: "轮询完成" });
    const phases: string[] = [];

    const raw = await pollWorkbenchRequest("req-ok", {
      pollIntervalMs: 1,
      onPhase: (phase) => phases.push(phase),
    });

    expect(raw).toEqual({ available: true, reply: "轮询完成" });
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.request.mock.calls[0]?.[0]).toBe("/api/workbench/assistant/requests/req-ok");
    expect(phases).toEqual(["pending", "completed"]);
  });

  it("poll abort posts the cancel endpoint and rejects with AbortError", async () => {
    const controller = new AbortController();
    mocks.request
      .mockImplementationOnce(async (_path: string, init?: { signal?: AbortSignal }) => {
        controller.abort();
        const error = new Error("aborted");
        error.name = "AbortError";
        void init;
        throw error;
      })
      .mockResolvedValueOnce({ cancelled: true });

    await expect(
      pollWorkbenchRequest("req-cancel", { signal: controller.signal, pollIntervalMs: 1 }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(mocks.request).toHaveBeenLastCalledWith(
      "/api/workbench/assistant/requests/req-cancel/cancel",
      { method: "POST" },
    );
  });
});
