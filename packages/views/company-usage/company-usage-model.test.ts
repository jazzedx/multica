// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  companyRoleKey,
  companyWorkspaceIsOpenable,
  foldAgentUsage,
  foldMemberModels,
  foldProjectUsage,
  foldTokenComposition,
  foldUsageDaily,
  groupWorkspacesByCompany,
  modelName,
  modelTotalTokens,
  ownerEmailDomain,
} from "./company-usage-model";

describe("company usage model", () => {
  it("opens only workspaces the viewer belongs to", () => {
    expect(companyWorkspaceIsOpenable({ slug: "vertex-ai", viewer_role: "owner" })).toBe(true);
    expect(companyWorkspaceIsOpenable({ slug: "other", viewer_role: "member" })).toBe(true);
    expect(companyWorkspaceIsOpenable({ slug: "other", viewer_role: null })).toBe(false);
    expect(companyWorkspaceIsOpenable({ slug: "", viewer_role: "owner" })).toBe(false);
  });

  it("names the roles it knows and ignores others", () => {
    expect(companyRoleKey("owner")).toBe("owner");
    expect(companyRoleKey("admin")).toBe("admin");
    expect(companyRoleKey("member")).toBe("member");
    expect(companyRoleKey("guest")).toBe("guest");
    expect(companyRoleKey("robot")).toBeNull();
    expect(companyRoleKey(null)).toBeNull();
  });

  it("reads the owner email domain, lowercased, and nothing without one", () => {
    expect(ownerEmailDomain("Owner@Hustcad.COM")).toBe("hustcad.com");
    expect(ownerEmailDomain(" owner@poissonsoft.com ")).toBe("poissonsoft.com");
    expect(ownerEmailDomain("nobody")).toBe("");
    expect(ownerEmailDomain("")).toBe("");
    expect(ownerEmailDomain(null)).toBe("");
    expect(ownerEmailDomain("trailing@")).toBe("");
  });

  it("groups workspaces into companies by owner email domain", () => {
    const rows = [
      { id: "a", owner_email: "a@poissonsoft.com" },
      { id: "b", owner_email: "b@hustcad.com" },
      { id: "c", owner_email: "c@poissonsoft.com" },
      { id: "d", owner_email: "d@example.org" },
      { id: "e", owner_email: "" },
    ];
    const groups = groupWorkspacesByCompany(rows);
    expect(groups.map((group) => [group.domain, group.company, group.workspaces.map((row) => row.id)])).toEqual([
      ["hustcad.com", "hustcad", ["b"]],
      ["poissonsoft.com", "poissonsoft", ["a", "c"]],
      ["example.org", null, ["d"]],
      ["", null, ["e"]],
    ]);
  });

  it("names a model row by its model, falling back to the provider", () => {
    expect(modelName({ provider: "claude", model: "claude-opus-5-5" })).toBe("claude-opus-5-5");
    expect(modelName({ provider: "claude", model: "" })).toBe("claude");
    expect(modelName({ provider: "", model: "" })).toBe("—");
  });

  it("sums every token direction of a model row", () => {
    expect(modelTotalTokens({ input_tokens: 10, output_tokens: 5, cache_read_tokens: 2, cache_write_tokens: 1 })).toBe(18);
  });

  it("folds a workspace's member usage per person, biggest consumer first", () => {
    const usage = {
      provider: "claude", model: "opus", input_tokens: 100, output_tokens: 0,
      cache_read_tokens: 0, cache_write_tokens: 0, cost_usd_ticks: 0,
      uncosted_input_tokens: 0, uncosted_output_tokens: 0,
      uncosted_cache_read_tokens: 0, uncosted_cache_write_tokens: 0,
    };
    const rows = [
      { ...usage, user_id: "u1", user_name: "Alice", input_tokens: 40 },
      { ...usage, user_id: "u1", user_name: "Alice", model: "sonnet", input_tokens: 60 },
      { ...usage, user_id: "u2", user_name: "Bob", input_tokens: 300 },
      { ...usage, user_id: "", user_name: "", model: "haiku", input_tokens: 5 },
    ];
    const folded = foldMemberModels(rows);
    expect(folded.map((row) => [row.userId, row.userName, row.tokens, row.modelCount])).toEqual([
      ["u2", "Bob", 300, 1],
      ["u1", "Alice", 100, 2],
      ["", "", 5, 1],
    ]);
    expect(folded[1]!.models.map((model) => model.model)).toEqual(["sonnet", "opus"]);
    expect(foldMemberModels(null)).toEqual([]);
  });

  const usage = {
    provider: "claude", model: "opus", input_tokens: 100, output_tokens: 0,
    cache_read_tokens: 0, cache_write_tokens: 0, cost_usd_ticks: 0,
    uncosted_input_tokens: 0, uncosted_output_tokens: 0,
    uncosted_cache_read_tokens: 0, uncosted_cache_write_tokens: 0,
  };

  it("folds per-agent usage, naming a deleted agent and sorting by tokens", () => {
    const rows = [
      { ...usage, agent_id: "a1", agent_name: "Engineer", input_tokens: 40 },
      { ...usage, agent_id: "a1", agent_name: "Engineer", model: "sonnet", input_tokens: 60 },
      { ...usage, agent_id: "a2", agent_name: "", input_tokens: 300 },
    ];
    const folded = foldAgentUsage(rows, "Deleted agent");
    expect(folded.map((row) => [row.key, row.name, row.tokens])).toEqual([
      ["a2", "Deleted agent", 300],
      ["a1", "Engineer", 100],
    ]);
    expect(folded[1]!.models.map((model) => model.model)).toEqual(["sonnet", "opus"]);
    expect(foldAgentUsage(null, "Deleted agent")).toEqual([]);
  });

  it("folds per-project usage, grouping rows without a project together", () => {
    const rows = [
      { ...usage, project_id: "p1", project_title: "Delivery", input_tokens: 80 },
      { ...usage, project_id: "", project_title: "", input_tokens: 50 },
      { ...usage, project_id: "", project_title: "", model: "sonnet", input_tokens: 70 },
    ];
    const folded = foldProjectUsage(rows, "No project");
    expect(folded.map((row) => [row.key, row.name, row.tokens])).toEqual([
      ["", "No project", 120],
      ["p1", "Delivery", 80],
    ]);
    expect(foldProjectUsage(null, "No project")).toEqual([]);
  });

  it("folds daily usage onto the report's date axis and keeps null unavailable", () => {
    const days = foldUsageDaily(
      [
        { ...usage, date: "2026-03-18", input_tokens: 10, output_tokens: 5 },
        { ...usage, date: "2026-03-18", model: "sonnet", input_tokens: 7 },
      ],
      ["2026-03-17", "2026-03-18"],
    );
    expect(days?.map((day) => [day.date, day.tokens])).toEqual([
      ["2026-03-17", 0],
      ["2026-03-18", 22],
    ]);
    expect(foldUsageDaily(null, ["2026-03-17"])).toBeNull();
  });

  it("sums the token composition over model rows", () => {
    expect(
      foldTokenComposition([
        { ...usage, input_tokens: 10, output_tokens: 5, cache_read_tokens: 3, cache_write_tokens: 2 },
        { ...usage, model: "sonnet", input_tokens: 4 },
      ]),
    ).toEqual({ input: 14, output: 5, cacheRead: 3, cacheWrite: 2, total: 24 });
  });
});
