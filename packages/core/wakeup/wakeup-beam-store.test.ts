// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { MAX_ACKED_ENTRIES, useWakeupBeamStore } from "./wakeup-beam-store";
import { useWakeupBeam } from "./use-wakeup-beam";

beforeAll(() => {
  if (typeof globalThis.localStorage?.setItem !== "function") {
    const values = new Map<string, string>();
    const storage: Storage = {
      get length() { return values.size; },
      clear: () => values.clear(),
      getItem: (k) => values.get(k) ?? null,
      key: (i) => Array.from(values.keys())[i] ?? null,
      removeItem: (k) => { values.delete(k); },
      setItem: (k, v) => { values.set(k, v); },
    };
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
    Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
  }
});

describe("wakeup beam store", () => {
  beforeEach(() => {
    useWakeupBeamStore.setState({ acked: {} });
  });

  it("records the acknowledged fire id per key", () => {
    useWakeupBeamStore.getState().acknowledge("issue:issue-1", "task-1");
    expect(useWakeupBeamStore.getState().acked["issue:issue-1"]?.fireId).toBe("task-1");
  });

  it("is a no-op when the same fire id is acknowledged again", () => {
    const { acknowledge } = useWakeupBeamStore.getState();
    acknowledge("issue:issue-1", "task-1");
    const before = useWakeupBeamStore.getState().acked;
    acknowledge("issue:issue-1", "task-1");
    expect(useWakeupBeamStore.getState().acked).toBe(before);
  });

  it("replaces the stored fire id when a newer wakeup is acknowledged", () => {
    const { acknowledge } = useWakeupBeamStore.getState();
    acknowledge("chat:session-1", "task-1");
    acknowledge("chat:session-1", "task-2");
    expect(useWakeupBeamStore.getState().acked["chat:session-1"]?.fireId).toBe("task-2");
  });

  it("ignores empty keys and fire ids", () => {
    const { acknowledge } = useWakeupBeamStore.getState();
    acknowledge("", "task-1");
    acknowledge("issue:issue-1", "");
    expect(useWakeupBeamStore.getState().acked).toEqual({});
  });

  it("prunes the oldest entries beyond the cap", () => {
    const now = vi.spyOn(Date, "now");
    try {
      for (let i = 0; i < MAX_ACKED_ENTRIES + 1; i++) {
        now.mockReturnValue(1_000 + i);
        useWakeupBeamStore.getState().acknowledge(`issue:issue-${i}`, `task-${i}`);
      }
    } finally {
      now.mockRestore();
    }
    const acked = useWakeupBeamStore.getState().acked;
    expect(Object.keys(acked)).toHaveLength(MAX_ACKED_ENTRIES);
    expect(acked["issue:issue-0"]).toBeUndefined();
    expect(acked[`issue:issue-${MAX_ACKED_ENTRIES}`]).toBeDefined();
  });

  it("records the baseline on first sight without lighting up", () => {
    const { result } = renderHook(() =>
      useWakeupBeam({ scope: "issue", id: "issue-1", fireId: "task-1" }),
    );
    expect(result.current.lit).toBe(false);
    expect(useWakeupBeamStore.getState().acked["issue:issue-1"]?.fireId).toBe("task-1");
  });

  it("lights up on a new fire id and goes dark after acknowledge", () => {
    const { result, rerender } = renderHook(
      ({ fireId }: { fireId: string | null }) => useWakeupBeam({ scope: "chat", id: "session-1", fireId }),
      { initialProps: { fireId: "task-1" as string | null } },
    );
    expect(result.current.lit).toBe(false);

    rerender({ fireId: "task-2" });
    expect(result.current.lit).toBe(true);

    act(() => result.current.acknowledge());
    expect(result.current.lit).toBe(false);

    rerender({ fireId: "task-3" });
    expect(result.current.lit).toBe(true);
    act(() => result.current.dismiss());
    expect(result.current.lit).toBe(false);
  });

  it("records a null baseline and lights up on the first wakeup fire", () => {
    const { result, rerender } = renderHook(
      ({ fireId }: { fireId: string | null }) =>
        useWakeupBeam({ scope: "chat", id: "session-new", fireId }),
      { initialProps: { fireId: null as string | null } },
    );
    expect(result.current.lit).toBe(false);
    expect(useWakeupBeamStore.getState().acked["chat:session-new"]?.fireId).toBe("");

    rerender({ fireId: "task-first-fire" });
    expect(result.current.lit).toBe(true);
  });

  it("stays dark while the fire id remains null", () => {
    const { result, rerender } = renderHook(
      ({ fireId }: { fireId: string | null }) =>
        useWakeupBeam({ scope: "issue", id: "issue-new", fireId }),
      { initialProps: { fireId: null as string | null } },
    );
    expect(result.current.lit).toBe(false);
    rerender({ fireId: null });
    expect(result.current.lit).toBe(false);
  });

  it("does not light up when opened with a historical fire id", () => {
    const { result, rerender } = renderHook(
      ({ fireId }: { fireId: string | null }) =>
        useWakeupBeam({ scope: "issue", id: "issue-historic", fireId }),
      { initialProps: { fireId: "task-old" as string | null } },
    );
    expect(result.current.lit).toBe(false);
    rerender({ fireId: "task-old" });
    expect(result.current.lit).toBe(false);
    rerender({ fireId: "task-new" });
    expect(result.current.lit).toBe(true);
  });

  it("waits for loaded data so an async historical wakeup stays dark", () => {
    const { result, rerender } = renderHook(
      ({ fireId, loaded }: { fireId: string | null; loaded: boolean }) =>
        useWakeupBeam({ scope: "issue", id: "issue-async", fireId, loaded }),
      { initialProps: { fireId: null as string | null, loaded: false } },
    );
    // Still loading: no baseline recorded yet.
    expect(result.current.lit).toBe(false);
    expect(useWakeupBeamStore.getState().acked["issue:issue-async"]).toBeUndefined();

    rerender({ fireId: "task-old", loaded: true });
    expect(result.current.lit).toBe(false);
    expect(useWakeupBeamStore.getState().acked["issue:issue-async"]?.fireId).toBe("task-old");
  });

  it("lights up for a wakeup that fires after loaded data shows none", () => {
    const { result, rerender } = renderHook(
      ({ fireId, loaded }: { fireId: string | null; loaded: boolean }) =>
        useWakeupBeam({ scope: "chat", id: "session-async", fireId, loaded }),
      { initialProps: { fireId: null as string | null, loaded: false } },
    );
    expect(result.current.lit).toBe(false);
    expect(useWakeupBeamStore.getState().acked["chat:session-async"]).toBeUndefined();

    rerender({ fireId: null, loaded: true });
    expect(result.current.lit).toBe(false);
    expect(useWakeupBeamStore.getState().acked["chat:session-async"]?.fireId).toBe("");

    rerender({ fireId: "task-first", loaded: true });
    expect(result.current.lit).toBe(true);
  });

  it("stays dark and records nothing when no object id is known", () => {
    const { result, rerender } = renderHook(
      ({ id, fireId }: { id: string; fireId: string | null }) =>
        useWakeupBeam({ scope: "chat", id, fireId }),
      { initialProps: { id: "", fireId: "task-1" as string | null } },
    );
    expect(result.current.lit).toBe(false);
    rerender({ id: "", fireId: "task-2" });
    expect(result.current.lit).toBe(false);
    expect(useWakeupBeamStore.getState().acked).toEqual({});
  });
});
