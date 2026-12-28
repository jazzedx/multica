// @vitest-environment node

import { describe, expect, it } from "vitest";
import type {
  AgentTask,
  DashboardUsageByAgent,
  DashboardUsageDaily,
  IssueUsageSummary,
} from "@multica/core/types";
import {
  RESTRICTED_AGENTS_ROW_ID,
  agentLabel,
  buildAgentDetailRows,
  buildPersonDetailRows,
  buildProjectDetailRows,
  UNATTRIBUTED_PERSON_KEY,
  dailyTrend,
  filterUsageTable,
  foldRunsByRole,
  foldUsageByAgent,
  formatTokenCount,
  OTHER_PROJECTS_KEY,
  runCountsByAgent,
  runUsage,
  sortUsageTable,
  sumDailyUsage,
  sumIssueUsage,
  summarizeUsageRows,
  withRoleModels,
  type UsageTableRow,
} from "./usage-model";

function daily(date: string, input: number, output: number, cacheRead = 0, cacheWrite = 0, taskCount = 1): DashboardUsageDaily {
  return {
    date,
    provider: "test",
    model: "m",
    input_tokens: input,
    output_tokens: output,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
    task_count: taskCount,
  } as DashboardUsageDaily;
}

describe("usage-model", () => {
  it("sums all four token classes into one total", () => {
    const totals = sumDailyUsage([daily("2026-01-01", 100, 20, 5, 2), daily("2026-01-01", 50, 10)]);
    expect(totals).toEqual({ input: 150, output: 30, cacheRead: 5, cacheWrite: 2, tokens: 187 });
  });

  it("folds daily rows into one point per calendar day, ascending", () => {
    const trend = dailyTrend([
      daily("2026-01-02", 10, 1),
      daily("2026-01-01", 20, 2),
      daily("2026-01-02", 5, 1),
    ]);
    expect(trend.map((p) => p.date)).toEqual(["2026-01-01", "2026-01-02"]);
    expect(trend[1]!.tokens).toBe(17);
    expect(trend[1]!.bucketTaskCount).toBe(2);
  });

  it("folds per-agent rows and ranks by tokens desc", () => {
    const rows = [
      { agent_id: "a", input_tokens: 10, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, task_count: 1 },
      { agent_id: "b", input_tokens: 5, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0, task_count: 1 },
      { agent_id: "a", input_tokens: 20, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, task_count: 1 },
    ] as DashboardUsageByAgent[];
    const folded = foldUsageByAgent(rows);
    expect(folded.map((r) => r.agentId)).toEqual(["a", "b"]);
    expect(folded[0]!.tokens).toBe(30);
    expect(folded[0]!.bucketTaskCount).toBe(2);
  });

  it("reads issue totals from the summary shape", () => {
    const summary = {
      total_input_tokens: 10,
      total_output_tokens: 20,
      total_cache_read_tokens: 5,
      total_cache_write_tokens: 1,
      task_count: 2,
    } as IssueUsageSummary;
    expect(sumIssueUsage(summary).tokens).toBe(36);
    expect(sumIssueUsage(null).tokens).toBe(0);
  });

  it("distinguishes an unreported run from a zero-token run", () => {
    const unreported = runUsage({ id: "t1", agent_id: "a", usage: undefined } as unknown as AgentTask);
    const zero = runUsage({
      id: "t2",
      agent_id: "a",
      usage: [{ model: "m", input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }],
    } as unknown as AgentTask);
    expect(unreported.reported).toBe(false);
    expect(unreported.tokens).toBe(0);
    expect(zero.reported).toBe(true);
    expect(zero.tokens).toBe(0);
  });

  it("groups a task's runs by the executing agent as the role dimension", () => {
    const makeRun = (id: string, agentId: string, tokens: number, squadId?: string) =>
      ({
        id,
        agent_id: agentId,
        squad_id: squadId,
        usage: [{ model: "m", input_tokens: tokens, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }],
      }) as unknown as AgentTask;
    const tasks = [makeRun("t1", "a", 10, "s1"), makeRun("t2", "b", 5), makeRun("t3", "a", 7, "s1")];
    const roles = withRoleModels(foldRunsByRole(tasks.map(runUsage)), tasks);
    expect(roles.map((r) => r.agentId)).toEqual(["a", "b"]);
    expect(roles[0]!.tokens).toBe(17);
    expect(roles[0]!.runCount).toBe(2);
    expect(roles[0]!.reportedRunCount).toBe(2);
    expect(roles[0]!.squadIds).toEqual(["s1"]);
    expect(roles[0]!.models).toEqual(["m"]);
  });

  it("keeps model, provider and provider-priced cost when folding usage", () => {
    const facts = summarizeUsageRows([
      {
        provider: "anthropic",
        model: "claude",
        input_tokens: 10,
        output_tokens: 2,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        cost_usd_ticks: 20_000_000_000,
        uncosted_input_tokens: 0,
        uncosted_output_tokens: 0,
        uncosted_cache_read_tokens: 0,
        uncosted_cache_write_tokens: 0,
        task_count: 3,
      },
      {
        provider: "openai",
        model: "gpt",
        input_tokens: 1,
        output_tokens: 1,
        cache_read_tokens: 4,
        cache_write_tokens: 5,
        cost_usd_ticks: 10_000_000_000,
        uncosted_input_tokens: 0,
        uncosted_output_tokens: 0,
        uncosted_cache_read_tokens: 0,
        uncosted_cache_write_tokens: 0,
        task_count: 1,
      },
    ]);
    expect(facts.models).toEqual(["claude", "gpt"]);
    expect(facts.providers).toEqual(["anthropic", "openai"]);
    expect(facts.tokens).toBe(23);
    expect(facts.bucketTaskCount).toBe(4);
    expect(facts.costUsd).toBeCloseTo(3);
    expect(facts.costCoverage).toBe("reported");
  });

  it("preserves free runs and distinguishes a missing price from a paid subset", () => {
    const base = daily("2026-02-01", 1_000_000, 0);
    const known = { ...base, model: "gpt-4o-mini", provider: "openai" };
    const free = { ...known, cost_usd_ticks: 0 };
    expect(summarizeUsageRows([free])).toMatchObject({ costUsd: 0, costCoverage: "reported" });
    expect(summarizeUsageRows([base]).costCoverage).toBe("unknown");
    expect(summarizeUsageRows([]).costCoverage).toBe("unknown");
    expect(summarizeUsageRows([known])).toMatchObject({ costUsd: 0.15, costCoverage: "estimated" });
    expect(summarizeUsageRows([free, base])).toMatchObject({ costUsd: 0, costCoverage: "partial" });
    expect(summarizeUsageRows([{ ...base, cost_usd_ticks: 10_000_000_000, uncosted_input_tokens: 100 }]))
      .toMatchObject({ costUsd: 1, costCoverage: "partial" });
    expect(summarizeUsageRows([{ ...base, cost_usd_ticks: 0, uncosted_input_tokens: 1_000_000 }]).costCoverage)
      .toBe("unknown");
    expect(summarizeUsageRows([{ ...known, cost_usd_ticks: 10_000_000_000, uncosted_input_tokens: 100_000 }]))
      .toMatchObject({ costUsd: 1.015, costCoverage: "estimated" });
  });

  it("filters and sorts the usage table", () => {
    const rows: UsageTableRow[] = [
      { key: "a", label: "Alpha", models: ["claude"], providers: ["anthropic"], runs: 2, failed: 0, cancelled: 0, input: 10, output: 1, cacheRead: 0, cacheWrite: 0, tokens: 11, totalSeconds: 4, avgSeconds: 2, costUsd: 1, costCoverage: "reported" },
      { key: "b", label: "Beta", models: ["gpt"], providers: ["openai"], runs: 0, failed: 1, cancelled: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, totalSeconds: null, avgSeconds: null, costUsd: 0, costCoverage: "unknown" },
    ];
    expect(filterUsageTable(rows, { search: "cla", model: "", usage: "all" }).map((row) => row.key)).toEqual(["a"]);
    expect(filterUsageTable(rows, { search: "", model: "gpt", usage: "all" }).map((row) => row.key)).toEqual(["b"]);
    expect(filterUsageTable(rows, { search: "", model: "", usage: "with" }).map((row) => row.key)).toEqual(["a"]);
    expect(sortUsageTable(rows, "costUsd", "asc").map((row) => row.key)).toEqual(["a", "b"]);
    expect(sortUsageTable(rows, "label", "desc").map((row) => row.key)).toEqual(["b", "a"]);
    expect(sortUsageTable(rows, "avgSeconds", "asc").map((row) => row.key)).toEqual(["b", "a"]);
  });

  it("formats token counts compactly", () => {
    expect(formatTokenCount(999)).toBe("999");
    expect(formatTokenCount(1_500)).toBe("1.5k");
    expect(formatTokenCount(2_000_000)).toBe("2M");
    expect(formatTokenCount(Number.NaN)).toBe("—");
  });

  it("builds project rows that cover the workspace, with one unnamed rest", () => {
    const projects = [
      { id: "p1", title: "One" },
      { id: "p2", title: "Two" },
    ];
    const usage = (input: number) => [{ provider: "test", model: "m", input_tokens: input, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }];
    const runtime = { total_seconds: 60, task_count: 2, failed_count: 1, cancelled_count: 0 };
    const rows = buildProjectDetailRows(projects, [
      { project_id: "p2", models: usage(5), ...runtime },
      // Outside any project, and a project the list does not return.
      { project_id: "", models: usage(30), ...runtime },
      { project_id: "p9", models: usage(10), total_seconds: 0, task_count: 0, failed_count: 0, cancelled_count: 0 },
    ], "Other");
    expect(rows.map((r) => [r.key, r.label, r.tokens])).toEqual([
      [OTHER_PROJECTS_KEY, "Other", 40],
      ["p2", "Two", 5],
      ["p1", "One", 0],
    ]);
    expect(rows[1]).toMatchObject({ runs: 2, failed: 1, totalSeconds: 60, avgSeconds: 30 });
    expect(rows[2]).toMatchObject({ runs: 0, totalSeconds: null, avgSeconds: null });
    // Nothing outside the listed projects: no rest row.
    expect(buildProjectDetailRows(projects, [{ project_id: "p1", models: usage(1), ...runtime }], "Other")
      .map((r) => r.key)).toEqual(["p1", "p2"]);
  });
});

describe("person detail rows", () => {
  const model = (name: string, input: number, output = 0) => ({
    provider: "anthropic", model: name, input_tokens: input, output_tokens: output,
    cache_read_tokens: 0, cache_write_tokens: 0,
  });

  it("folds each person's models with their share of that person's tokens", () => {
    const rows = buildPersonDetailRows([
      {
        user_id: "u1", user_name: "Alice", total_seconds: 60, task_count: 4, failed_count: 1, cancelled_count: 0,
        models: [model("claude-opus-5-5", 600), model("glm-5.3-flash", 200)],
      },
      {
        user_id: "u2", user_name: "Bob", total_seconds: 0, task_count: 0, failed_count: 0, cancelled_count: 0,
        models: [],
      },
      {
        user_id: "", user_name: "", total_seconds: 10, task_count: 1, failed_count: 0, cancelled_count: 0,
        models: [model("claude-opus-5-5", 100)],
      },
    ], "Unattributed");

    expect(rows.map((row) => [row.key, row.label, row.tokens])).toEqual([
      ["u1", "Alice", 800],
      [UNATTRIBUTED_PERSON_KEY, "Unattributed", 100],
      ["u2", "Bob", 0],
    ]);
    expect(rows[0]).toMatchObject({ runs: 4, failed: 1, totalSeconds: 60, avgSeconds: 15 });
    expect(rows[0]!.modelUsage).toEqual([
      { key: "anthropic\u0000claude-opus-5-5", provider: "anthropic", model: "claude-opus-5-5", tokens: 600, share: 0.75 },
      { key: "anthropic\u0000glm-5.3-flash", provider: "anthropic", model: "glm-5.3-flash", tokens: 200, share: 0.25 },
    ]);
    expect(rows[2]).toMatchObject({ runs: 0, totalSeconds: null, avgSeconds: null, modelUsage: [] });
  });

  it("gives a person with no tokens zero shares instead of dividing by zero", () => {
    const [row] = buildPersonDetailRows([{
      user_id: "u1", user_name: "Alice", total_seconds: 0, task_count: 0, failed_count: 0, cancelled_count: 0,
      models: [model("claude-opus-5-5", 0)],
    }], "Unattributed");
    expect(row!.modelUsage![0]!.share).toBe(0);
  });
});

describe("agentLabel", () => {
  const names = new Map([["a1", "Builder"]]);
  const labels = { other: "Other agents", unavailable: "Deleted or hidden agent" };

  it("names a listed agent", () => {
    expect(agentLabel("a1", names, labels)).toBe("Builder");
  });

  it("labels the server's restricted bucket instead of showing its sentinel", () => {
    expect(RESTRICTED_AGENTS_ROW_ID).toBe("__restricted_agents__");
    expect(agentLabel(RESTRICTED_AGENTS_ROW_ID, names, labels)).toBe("Other agents");
  });

  it("never shows a raw id for an agent the viewer cannot list", () => {
    expect(agentLabel("5f1e0c7a-0000-4000-8000-000000000000", names, labels)).toBe("Deleted or hidden agent");
  });
});

describe("agent detail rows", () => {
  const usage = foldUsageByAgent([
    { agent_id: "a1", provider: "anthropic", model: "claude", input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, task_count: 11 } as DashboardUsageByAgent,
  ]);
  const runtime = [
    { agent_id: "a1", total_seconds: 30, task_count: 3, failed_count: 0, cancelled_count: 1 },
    { agent_id: "a2", total_seconds: 20, task_count: 2, failed_count: 2, cancelled_count: 0 },
  ];
  const label = (id: string) => "name-" + id;

  it("keeps agents whose runs reported no tokens, with their failures", () => {
    const rows = buildAgentDetailRows(usage, runtime, label);
    expect(rows.map((row) => row.key)).toEqual(["a1", "a2"]);
    expect(rows[1]).toMatchObject({ label: "name-a2", runs: 2, failed: 2, tokens: 0, totalSeconds: 20, avgSeconds: 10 });
    expect(filterUsageTable(rows, { search: "", model: "", usage: "without" }).map((row) => row.key)).toEqual(["a2"]);
    expect(filterUsageTable(rows, { search: "", model: "", usage: "with" }).map((row) => row.key)).toEqual(["a1"]);
  });

  it("counts runs from the run-time rollup, never from hourly buckets", () => {
    const [row] = buildAgentDetailRows(usage, runtime, label);
    expect(row).toMatchObject({ runs: 3, cancelled: 1 });
    expect(buildAgentDetailRows(usage, [], label)[0]?.runs).toBeNull();
    expect(runCountsByAgent(runtime).get("a1")).toBe(3);
    expect(runCountsByAgent(runtime).has("a3")).toBe(false);
  });
});
