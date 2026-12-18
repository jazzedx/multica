// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "./client";

afterEach(() => vi.unstubAllGlobals());

describe("squad personal setup", () => {
  const get = (data: unknown) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(data)));
    return new ApiClient("https://api.example.test").getSquadPersonalSetup("squad");
  };
  it("accepts a complete plan and ignores unknown fields", async () => {
    const plan = { user_id: "me", workspace_id: "ws", missing: [{ id: "id", name: "Planner" }] };
    await expect(get({ ...plan, extra: true })).resolves.toEqual({ ...plan, unavailable: [] });
  });
  it("reads unavailable roles and tolerates a malformed list", async () => {
    const plan = { user_id: "me", workspace_id: "ws", missing: [] };
    await expect(get({ ...plan, unavailable: [{ id: "a", name: "Reviewer" }] })).resolves.toEqual({ ...plan, unavailable: [{ id: "a", name: "Reviewer" }] });
    await expect(get({ ...plan, unavailable: "x" })).resolves.toEqual({ ...plan, unavailable: [] });
  });
  it.each([{}, { user_id: "me", workspace_id: "ws", missing: [{ name: "Planner" }] }])("fails closed for incomplete plans", async (value) => {
    await expect(get(value)).rejects.toThrow(/Malformed/);
  });
});
