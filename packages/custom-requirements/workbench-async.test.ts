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
  isPendingWorkbenchResponse,
  requestWorkbenchEndpoint,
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
});
