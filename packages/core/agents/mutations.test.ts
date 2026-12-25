// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "../api/errors";
import { workspaceKeys } from "../workspace/queries";
import { createPersonalCopy } from "./mutations";

const createAgent = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({ api: { createAgent } }));

const taken = () => new ApiError("taken", 409, "Conflict", { code: "agent_name_taken" });
const input = { source: { id: "src", name: "Reviewer" }, user: { id: "user-1234", name: "Casey" }, runtimeId: "rt", squadId: "sq" };

describe("createPersonalCopy", () => {
  beforeEach(() => {
    createAgent.mockReset();
  });

  it("creates a private copy and caches it", async () => {
    const qc = new QueryClient();
    qc.setQueryData(workspaceKeys.agents("ws"), []);
    createAgent.mockResolvedValue({ id: "copy", name: "Reviewer · Casey" });
    await createPersonalCopy(qc, "ws", input);
    expect(createAgent).toHaveBeenCalledWith({
      name: "Reviewer · Casey", permission_mode: "private", definition_source_id: "src", runtime_id: "rt", definition_squad_id: "sq",
    });
    expect(qc.getQueryData(workspaceKeys.agent("ws", "copy"))).toEqual({ id: "copy", name: "Reviewer · Casey" });
  });

  it("tries other names when the name is taken, then gives up", async () => {
    createAgent.mockImplementation(async () => { throw taken(); });
    await expect(createPersonalCopy(new QueryClient(), "ws", input)).rejects.toThrow("taken");
    expect(createAgent.mock.calls.map(([body]) => body.name)).toEqual([
      "Reviewer · Casey", "Reviewer · Casey · user", "Reviewer · Casey · 2",
    ]);
  });

  it("does not retry other conflicts", async () => {
    createAgent.mockImplementation(async () => {
      throw new ApiError("exists", 409, "Conflict", { code: "agent_personal_copy_exists" });
    });
    await expect(createPersonalCopy(new QueryClient(), "ws", input)).rejects.toThrow("exists");
    expect(createAgent).toHaveBeenCalledTimes(1);
  });
});
