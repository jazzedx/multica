import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  RAIL_WIDTH_MIN,
  RAIL_WIDTH_STORAGE_KEY,
  clampRailWidth,
  railBounds,
  useRailWidth,
} from "./rail-width";

function setViewport(viewport: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: viewport,
    writable: true,
  });
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

beforeEach(() => {
  window.localStorage.clear();
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 1440,
    writable: true,
  });
});

describe("railBounds", () => {
  it("starts at 72 and allows up to 96 on wide windows", () => {
    expect(railBounds(1440)).toEqual({ min: 56, default: 72, max: 96 });
    expect(railBounds(1280)).toEqual({ min: 56, default: 72, max: 96 });
  });

  it("keeps the compact default and caps at 72 on laptops", () => {
    expect(railBounds(1279)).toEqual({ min: 56, default: 56, max: 72 });
    expect(railBounds(1024)).toEqual({ min: 56, default: 56, max: 72 });
  });

  it("keeps the rail fixed at 56 below 1024", () => {
    expect(railBounds(1023)).toEqual({ min: 56, default: 56, max: 56 });
    expect(railBounds(768)).toEqual({ min: 56, default: 56, max: 56 });
    expect(railBounds(390)).toEqual({ min: 56, default: 56, max: 56 });
  });
});

describe("clampRailWidth", () => {
  it("keeps widths already on the 4px step", () => {
    expect(clampRailWidth(60, 1440)).toBe(60);
    expect(clampRailWidth(72, 1440)).toBe(72);
    expect(clampRailWidth(96, 1440)).toBe(96);
  });

  it("snaps to the nearest 4px step", () => {
    expect(clampRailWidth(61, 1440)).toBe(60);
    expect(clampRailWidth(63, 1440)).toBe(64);
  });

  it("clamps to the minimum and the viewport maximum", () => {
    expect(clampRailWidth(40, 1440)).toBe(RAIL_WIDTH_MIN);
    expect(clampRailWidth(120, 1440)).toBe(96);
    expect(clampRailWidth(96, 1024)).toBe(72);
    expect(clampRailWidth(72, 1023)).toBe(56);
  });

  it("falls back to the minimum for a non-numeric width", () => {
    expect(clampRailWidth(Number.NaN, 1440)).toBe(RAIL_WIDTH_MIN);
  });
});

describe("useRailWidth", () => {
  it("defaults to 72 on a 1440 window with no saved preference", async () => {
    const { result } = renderHook(() => useRailWidth());
    await waitFor(() => expect(result.current.width).toBe(72));
    expect(result.current.resolvedMax).toBe(96);
  });

  it("reads a saved width back after a reload", async () => {
    window.localStorage.setItem(RAIL_WIDTH_STORAGE_KEY, "88");
    const { result } = renderHook(() => useRailWidth());
    await waitFor(() => expect(result.current.width).toBe(88));
  });

  it("clamps a saved width to the current viewport without rewriting it", async () => {
    window.localStorage.setItem(RAIL_WIDTH_STORAGE_KEY, "96");
    setViewport(1024);
    const { result } = renderHook(() => useRailWidth());
    await waitFor(() => expect(result.current.width).toBe(72));
    expect(window.localStorage.getItem(RAIL_WIDTH_STORAGE_KEY)).toBe("96");
  });

  it("restores the wider saved width when the viewport grows again", async () => {
    window.localStorage.setItem(RAIL_WIDTH_STORAGE_KEY, "96");
    setViewport(1024);
    const { result } = renderHook(() => useRailWidth());
    await waitFor(() => expect(result.current.width).toBe(72));
    setViewport(1600);
    await waitFor(() => expect(result.current.width).toBe(96));
  });

  it("commits a width to the preference and clamps it before saving", async () => {
    const { result } = renderHook(() => useRailWidth());
    await waitFor(() => expect(result.current.width).toBe(72));
    act(() => result.current.commit(76));
    expect(result.current.width).toBe(76);
    expect(window.localStorage.getItem(RAIL_WIDTH_STORAGE_KEY)).toBe("76");
    act(() => result.current.commit(200));
    expect(window.localStorage.getItem(RAIL_WIDTH_STORAGE_KEY)).toBe("96");
  });

  it("ignores a malformed saved width", async () => {
    window.localStorage.setItem(RAIL_WIDTH_STORAGE_KEY, "wide");
    const { result } = renderHook(() => useRailWidth());
    await waitFor(() => expect(result.current.width).toBe(72));
  });

  it("resets to the viewport default and clears the preference", async () => {
    window.localStorage.setItem(RAIL_WIDTH_STORAGE_KEY, "88");
    const { result } = renderHook(() => useRailWidth());
    await waitFor(() => expect(result.current.width).toBe(88));
    act(() => result.current.reset());
    expect(result.current.width).toBe(72);
    expect(window.localStorage.getItem(RAIL_WIDTH_STORAGE_KEY)).toBeNull();
  });

  it("stays at the minimum and writes nothing when disabled", async () => {
    const { result } = renderHook(() => useRailWidth(false));
    await waitFor(() => expect(result.current.resolvedMax).toBe(56));
    expect(result.current.width).toBe(56);
    act(() => result.current.commit(96));
    expect(window.localStorage.getItem(RAIL_WIDTH_STORAGE_KEY)).toBeNull();
  });
});
