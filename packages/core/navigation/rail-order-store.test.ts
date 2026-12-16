// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { RAIL_SPACES } from "../paths/spaces";
import { resolveRailOrder, useRailOrderStore } from "./rail-order-store";

describe("resolveRailOrder", () => {
  it("uses the default order until the user reorders", () => {
    expect(resolveRailOrder(null)).toEqual(RAIL_SPACES);
  });

  it("inserts Docs into a saved layout from before Docs existed", () => {
    expect(
      resolveRailOrder(["chat", "inbox", "work", "team", "autopilots"]),
    ).toEqual(["chat", "work", "boards", "docs", "team", "autopilots", "repositories", "servers"]);
  });

  it("preserves a custom board position and migrates pre-board layouts", () => {
    const order = ["team", "boards", "chat", "work", "docs", "autopilots", "repositories", "servers"];
    expect(resolveRailOrder(order)).toEqual(order);
    expect(resolveRailOrder(["chat", "docs", "work", "team", "autopilots", "repositories", "servers"]))
      .toEqual(["chat", "docs", "work", "boards", "team", "autopilots", "repositories", "servers"]);
  });

  it("keeps a saved order", () => {
    const saved = ["chat", "work", "boards", "docs", "team", "autopilots", "repositories", "servers"];
    expect(resolveRailOrder(saved)).toEqual(saved);
  });

  it("drops unknown and repeated ids", () => {
    expect(
      resolveRailOrder([
        "chat",
        "settings",
        3,
        "chat",
        "work",
        "docs",
        "team",
        "autopilots",
      ]),
    ).toEqual(["chat", "work", "boards", "docs", "team", "autopilots", "repositories", "servers"]);
  });

  it("drops the retired Inbox space from an order saved before it moved into Work", () => {
    expect(
      resolveRailOrder(["chat", "inbox", "work", "docs", "team", "autopilots"]),
    ).toEqual(["chat", "work", "boards", "docs", "team", "autopilots", "repositories", "servers"]);
  });

  it("puts a space missing from the saved order after its default neighbour", () => {
    expect(resolveRailOrder(["chat", "autopilots", "work"])).toEqual([
      "chat",
      "autopilots",
      "repositories",
      "servers",
      "work",
      "boards",
      "docs",
      "team",
    ]);
    expect(resolveRailOrder(["chat", "team", "autopilots"])).toEqual([
      "work",
      "boards",
      "docs",
      "chat",
      "team",
      "autopilots",
      "repositories",
      "servers",
    ]);
  });
});

describe("useRailOrderStore", () => {
  beforeEach(() => {
    useRailOrderStore.setState({ order: null });
  });

  it("saves a custom order", () => {
    const order = ["chat", "work", "boards", "docs", "team", "autopilots", "repositories", "servers"] as const;
    useRailOrderStore.getState().setOrder(order);
    expect(useRailOrderStore.getState().order).toEqual(order);
  });

  it("forgets the order once it is back to the default", () => {
    useRailOrderStore
      .getState()
      .setOrder(["team", "work", "docs", "chat", "autopilots"]);
    useRailOrderStore.getState().setOrder(RAIL_SPACES);
    expect(useRailOrderStore.getState().order).toBeNull();
  });
});
