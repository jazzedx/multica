// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { RAIL_SPACES } from "../paths/spaces";
import { resolveRailOrder, useRailOrderStore } from "./rail-order-store";

describe("resolveRailOrder", () => {
  it("uses the default order until the user reorders", () => {
    expect(resolveRailOrder(null)).toEqual(RAIL_SPACES);
  });

  it("inserts Boards and Docs into a saved layout from before they existed", () => {
    expect(
      resolveRailOrder(["chat", "inbox", "work", "team", "autopilots"]),
    ).toEqual(["chat", "work", "boards", "docs", "team", "autopilots", "cockpit"]);
  });

  it("inserts Boards after Work into a saved layout from before Boards existed", () => {
    expect(
      resolveRailOrder(["work", "docs", "team", "chat", "autopilots"]),
    ).toEqual(["work", "boards", "docs", "team", "chat", "autopilots", "cockpit"]);
  });


  it("preserves a custom board position and migrates pre-board layouts", () => {
    const order = ["team", "boards", "chat", "work", "docs", "autopilots", "cockpit"];
    expect(resolveRailOrder(order)).toEqual(order);
    expect(resolveRailOrder(["chat", "docs", "work", "team", "autopilots"]))
      .toEqual(["chat", "docs", "work", "boards", "team", "autopilots", "cockpit"]);
  });

  it("drops the retired Repositories and Servers spaces from a saved order", () => {
    expect(
      resolveRailOrder(["servers", "chat", "work", "boards", "repositories", "docs", "team", "autopilots"]),
    ).toEqual(["chat", "work", "boards", "docs", "team", "autopilots", "cockpit"]);
  });

  it("keeps a saved order", () => {
    const saved = ["chat", "work", "boards", "docs", "team", "autopilots", "cockpit"];
    expect(resolveRailOrder(saved)).toEqual(saved);
  });

  it("appends Cockpit after Autopilots in a layout saved before it existed", () => {
    expect(
      resolveRailOrder(["chat", "work", "boards", "docs", "team", "autopilots"]),
    ).toEqual(["chat", "work", "boards", "docs", "team", "autopilots", "cockpit"]);
  });

  it("drops the retired Requirements space from a saved order", () => {
    expect(
      resolveRailOrder(["chat", "work", "boards", "docs", "team", "autopilots", "cockpit", "requirements"]),
    ).toEqual(["chat", "work", "boards", "docs", "team", "autopilots", "cockpit"]);
  });

  it("filters a legacy saved order containing requirements and keeps the other positions", () => {
    expect(
      resolveRailOrder(["requirements", "chat", "work", "boards", "docs", "team", "autopilots", "cockpit"]),
    ).toEqual(["chat", "work", "boards", "docs", "team", "autopilots", "cockpit"]);
    expect(
      resolveRailOrder(["team", "requirements", "chat", "work", "docs", "cockpit"]),
    ).toEqual(["team", "chat", "autopilots", "work", "boards", "docs", "cockpit"]);
    expect(resolveRailOrder(["chat", "work", "boards", "docs", "team", "autopilots", "cockpit", "requirements"]))
      .toEqual(resolveRailOrder(["chat", "work", "boards", "docs", "team", "autopilots", "cockpit"]));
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
    ).toEqual(["chat", "work", "boards", "docs", "team", "autopilots", "cockpit"]);
  });

  it("drops the retired Inbox space from an order saved before it moved into Work", () => {
    expect(
      resolveRailOrder(["chat", "inbox", "work", "docs", "team", "autopilots"]),
    ).toEqual(["chat", "work", "boards", "docs", "team", "autopilots", "cockpit"]);
  });

  it("puts a space missing from the saved order after its default neighbour", () => {
    expect(resolveRailOrder(["chat", "autopilots", "work"])).toEqual([
      "chat",
      "autopilots",
      "cockpit",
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
      "cockpit",
    ]);
  });
});

describe("useRailOrderStore", () => {
  beforeEach(() => {
    useRailOrderStore.setState({ order: null });
  });

  it("saves a custom order", () => {
    const order = ["chat", "work", "boards", "docs", "team", "autopilots", "cockpit"] as const;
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
