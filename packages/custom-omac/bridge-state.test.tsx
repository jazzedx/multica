// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { OmacBridgeError, type BridgeSocketStatus, type OmacBridge } from "./bridge-client";
import {
  OMAC_POLL_FAILURE_THRESHOLD,
  OMAC_POLL_INTERVAL_MS,
  useOmacBridgeState,
} from "./bridge-state";
import type { BridgeState, ContractRecord } from "./model";

const contract: ContractRecord = {
  id: "contract-1",
  version: 1,
  wish: "实现控制台",
  attachments: [],
  createdAt: 1,
  contractPath: "/tmp/contract-1.md",
  execution: "not_configured",
  sync: "disabled",
  tasks: [],
};

function socketError(target = "http://bridge.test") {
  return new OmacBridgeError({ kind: "unreachable", phase: "websocket", target });
}

function makeBridge(getState: ReturnType<typeof vi.fn>) {
  let emitState: ((state: BridgeState) => void) | null = null;
  let emitStatus: ((status: BridgeSocketStatus) => void) | null = null;
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((
    onState: (state: BridgeState) => void,
    _onError: (error: Error) => void,
    onStatus?: (status: BridgeSocketStatus) => void,
  ) => {
    emitState = onState;
    emitStatus = onStatus ?? null;
    return unsubscribe;
  });
  const bridge = { getState, subscribe } as unknown as OmacBridge;
  return {
    bridge,
    getState,
    subscribe,
    unsubscribe,
    emitState: (state: BridgeState) => {
      act(() => emitState?.(state));
    },
    emitStatus: (status: BridgeSocketStatus) => {
      act(() => emitStatus?.(status));
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("useOmacBridgeState", () => {
  it("loads the initial server state and subscribes to live updates", async () => {
    const getState = vi.fn().mockResolvedValue({ contracts: [] });
    const { bridge, emitState } = makeBridge(getState);

    const { result } = renderHook(() => useOmacBridgeState(bridge));
    expect(result.current.connection).toBe("loading");
    await waitFor(() => expect(result.current.connection).toBe("connected"));
    expect(result.current.polling).toBe(false);

    emitState({ contracts: [contract] });
    expect(result.current.state).toEqual({ contracts: [contract] });
    expect(result.current.connection).toBe("connected");
  });

  it("enters reconnecting after a transient socket drop without going destructive", async () => {
    const getState = vi.fn().mockResolvedValue({ contracts: [] });
    const { bridge, emitStatus, emitState } = makeBridge(getState);

    const { result } = renderHook(() => useOmacBridgeState(bridge));
    await waitFor(() => expect(result.current.connection).toBe("connected"));

    emitStatus({ phase: "reconnecting", attempt: 1, retryInMs: 1000, error: socketError() });
    expect(result.current.connection).toBe("reconnecting");
    expect(result.current.polling).toBe(true);
    expect(result.current.connectionError).toContain("http://bridge.test");

    emitState({ contracts: [contract] });
    expect(result.current.connection).toBe("connected");
    expect(result.current.connectionError).toBeNull();
    expect(result.current.polling).toBe(false);
  });

  it("polls the server state while the socket is down and stops after recovery", async () => {
    vi.useFakeTimers();
    const getState = vi.fn()
      .mockResolvedValueOnce({ contracts: [] })
      .mockResolvedValueOnce({ contracts: [contract] });
    const { bridge, emitStatus, emitState } = makeBridge(getState);

    const { result } = renderHook(() => useOmacBridgeState(bridge));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.connection).toBe("connected");

    emitStatus({ phase: "reconnecting", attempt: 1, retryInMs: 1000, error: socketError() });
    expect(result.current.polling).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(OMAC_POLL_INTERVAL_MS);
    });
    expect(getState).toHaveBeenCalledTimes(2);
    expect(result.current.state).toEqual({ contracts: [contract] });
    expect(result.current.connection).toBe("reconnecting");

    emitState({ contracts: [contract] });
    expect(result.current.connection).toBe("connected");
    expect(result.current.polling).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(OMAC_POLL_INTERVAL_MS * 3);
    });
    expect(getState).toHaveBeenCalledTimes(2);
  });

  it("escalates to a destructive error only after repeated poll failures", async () => {
    vi.useFakeTimers();
    const failure = new OmacBridgeError({
      kind: "unreachable",
      phase: "http",
      target: "http://bridge.test",
      detail: "connection refused",
    });
    const getState = vi.fn()
      .mockResolvedValueOnce({ contracts: [] })
      .mockRejectedValue(failure);
    const { bridge, emitStatus } = makeBridge(getState);

    const { result } = renderHook(() => useOmacBridgeState(bridge));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    emitStatus({ phase: "reconnecting", attempt: 1, retryInMs: 1000, error: socketError() });

    for (let attempt = 1; attempt < OMAC_POLL_FAILURE_THRESHOLD; attempt += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(OMAC_POLL_INTERVAL_MS);
      });
      expect(result.current.connection).toBe("reconnecting");
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(OMAC_POLL_INTERVAL_MS);
    });
    expect(result.current.connection).toBe("error");
    expect(result.current.connectionError).toContain("http://bridge.test");
    expect(result.current.connectionError).toContain("connection refused");
  });

  it("reports classified initial connection errors", async () => {
    const failure = new OmacBridgeError({
      kind: "unauthorized",
      phase: "http",
      target: "http://bridge.test",
      status: 401,
    });
    const getState = vi.fn().mockRejectedValue(failure);
    const { bridge } = makeBridge(getState);

    const { result } = renderHook(() => useOmacBridgeState(bridge));
    await waitFor(() => expect(result.current.connection).toBe("error"));
    expect(result.current.connectionError).toContain("401");
    expect(result.current.connectionError).toContain("http://bridge.test");
  });

  it("resets the connection and manually re-subscribes on reconnect", async () => {
    const getState = vi.fn().mockResolvedValue({ contracts: [] });
    const { bridge, subscribe, unsubscribe } = makeBridge(getState);

    const { result } = renderHook(() => useOmacBridgeState(bridge));
    await waitFor(() => expect(result.current.connection).toBe("connected"));

    act(() => {
      result.current.reconnect();
    });
    await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(getState).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(result.current.connection).toBe("connected"));
  });
});
