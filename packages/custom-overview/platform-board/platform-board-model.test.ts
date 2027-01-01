// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CompanyMemberActivity, CompanyUsageModel, CompanyUsageWorkspace } from "@multica/core/company-usage";
import zhHans from "./locales/zh-Hans.json";
import en from "./locales/en.json";
import {
  activePercent,
  attentionSummary,
  buildPreviousTrend,
  buildTrend,
  changeOf,
  companyOfEmail,
  completionRate,
  dateTickIndexes,
  dateTickIndexesForWidth,
  daysUntil,
  agentUsageRows,
  codeLinesText,
  codeRowState,
  formatLineCount,
  sortCodeWorkspaceRows,
  topLineWorkspace,
  isActiveMemberRow,
  isNonHumanMemberRow,
  memberDetailRows,
  splitMemberDetailRows,
  type MemberDetailRow,
  cacheHitRatePercent,
  costPerMillionNonCache,
  formatPercent1,
  formatUsdGrouped,
  modelCounts,
  modelDetailRows,
  modelShares,
  nonCacheTokens,
  parseModelFamily,
  DEFAULT_PLATFORM_BOARD_PARAMS,
  PLATFORM_BOARD_PERIODS,
  projectUsageRows,
  tokenComposition,
  usageDailyRows,
  niceAxis,
  niceStep,
  PLATFORM_BOARD_AUTO_REFRESH_MS,
  personUsageRows,
  projectProgress,
  projectSummary,
  rateChangeOf,
  runSuccessRate,
  ownerDisplayName,
  sortWorkspacesByMembers,
  splitTop,
  workspaceName,
  workspaceTitle,
  workspaceTaskOutcome,
  workspaceUsageMembers,
} from "./platform-board-model";

const model = (overrides: Partial<CompanyUsageModel> = {}): CompanyUsageModel => ({
  provider: "claude",
  model: "claude-opus-5-5",
  input_tokens: 1_000,
  output_tokens: 100,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  cost_usd_ticks: 0,
  uncosted_input_tokens: 1_000,
  uncosted_output_tokens: 100,
  uncosted_cache_read_tokens: 0,
  uncosted_cache_write_tokens: 0,
  ...overrides,
});

const workspace = (overrides: Partial<CompanyUsageWorkspace> = {}): CompanyUsageWorkspace =>
  ({
    id: "ws-1",
    name: "Vertex-AI",
    slug: "vertex-ai",
    members: 10,
    active_members: 5,
    chats_started: 1,
    messages_sent: 10,
    issues_created: 2,
    comments: 3,
    last_active_on: "2026-12-24",
    viewer_role: "owner",
    owner_email: "owner@poissonsoft.com",
    agents: { total: 1, runs: 10, runs_succeeded: 9, runs_failed: 1, runs_cancelled: 0 },
    tasks: {
      created: 10,
      done: 8,
      closed: 1,
      completed: 8,
      blocked: 1,
      daily: [],
    },
    models: [model()],
    member_models: null,
    member_stats: null,
    member_code: null,
    projects: { total: 0, active: 0, completed: 0, issues: 0, done_issues: 0 },
    code: { repositories: 1, commits: 5, additions: 100, deletions: 10 },
    project_details: null,
    usage_daily: null,
    usage_agents: null,
    usage_projects: null,
    origin: null,
    ...overrides,
  }) as CompanyUsageWorkspace;

describe("company mapping", () => {
  it("maps the two named domains and groups the rest as other", () => {
    expect(companyOfEmail("a@poissonsoft.com")).toBe("poisson");
    expect(companyOfEmail("A@HustCAD.com")).toBe("hustcad");
    expect(companyOfEmail("a@example.com")).toBe("other");
    expect(companyOfEmail("")).toBe("other");
    expect(companyOfEmail(null)).toBe("other");
    expect(companyOfEmail("no-at-sign")).toBe("other");
  });
});

describe("ranking", () => {
  it("sorts by members descending, then by name", () => {
    const rows = [
      workspace({ id: "a", name: "b", members: 5 }),
      workspace({ id: "b", name: "a", members: 5 }),
      workspace({ id: "c", name: "c", members: 9 }),
    ];
    expect(sortWorkspacesByMembers(rows).map((row) => row.id)).toEqual(["c", "b", "a"]);
  });

  it("splits top rows from the rest", () => {
    const rows = [1, 2, 3, 4].map((n) => workspace({ id: `w${n}` }));
    const { top, rest } = splitTop(rows, 2);
    expect(top.map((row) => row.id)).toEqual(["w1", "w2"]);
    expect(rest.map((row) => row.id)).toEqual(["w3", "w4"]);
  });

  it("computes the active share and handles unreadable values", () => {
    expect(activePercent(5, 10)).toBe(50);
    expect(activePercent(null, 10)).toBeNull();
    expect(activePercent(5, 0)).toBeNull();
    expect(activePercent(20, 10)).toBe(100);
  });
});

describe("axis rules", () => {
  it("picks 1, 2 or 5 times a power of ten", () => {
    expect(niceStep(0.8)).toBe(1);
    expect(niceStep(1.5)).toBe(2);
    expect(niceStep(3)).toBe(5);
    expect(niceStep(37.5)).toBe(50);
  });

  it("puts the top tick at or above the data maximum", () => {
    const axis = niceAxis(143);
    expect(axis.max).toBeGreaterThanOrEqual(143);
    expect(axis.ticks[axis.ticks.length - 1]).toBe(axis.max);
    expect(axis.ticks[0]).toBe(0);
    expect(axis.ticks.length).toBeGreaterThan(1);
  });

  it("keeps an empty series on a readable axis", () => {
    const axis = niceAxis(0);
    expect(axis.max).toBeGreaterThan(0);
    expect(axis.ticks.length).toBeGreaterThan(1);
  });

  it("ticks dates every 2 days over 7 and every 5 over 30", () => {
    expect(dateTickIndexes(7)).toEqual([0, 2, 4, 6]);
    expect(dateTickIndexes(30)).toEqual([0, 5, 10, 15, 20, 25, 29]);
  });

  it("keeps the design stride at the design width and adapts to wide or narrow plots", () => {
    expect(dateTickIndexesForWidth(30, 1144, 1144)).toEqual(dateTickIndexes(30));
    expect(dateTickIndexesForWidth(7, 1144, 1144)).toEqual(dateTickIndexes(7));
    const wide = dateTickIndexesForWidth(30, 2484, 1144);
    expect(wide[0]).toBe(0);
    expect(wide[wide.length - 1]).toBe(29);
    expect(wide.length).toBeGreaterThan(dateTickIndexes(30).length);
    const narrow = dateTickIndexesForWidth(30, 500, 1144);
    expect(narrow[0]).toBe(0);
    expect(narrow[narrow.length - 1]).toBe(29);
    expect(narrow.length).toBeLessThan(dateTickIndexes(30).length);
  });

  it("never crowds the final date tick", () => {
    for (const days of [7, 14, 30, 90]) {
      for (const plotWidth of [300, 500, 800, 1144, 1600, 2484]) {
        const ticks = dateTickIndexesForWidth(days, plotWidth, 1144);
        expect(ticks[0]).toBe(0);
        expect(ticks[ticks.length - 1]).toBe(days - 1);
        const step = plotWidth / Math.max(days - 1, 1);
        for (let i = 1; i < ticks.length; i += 1) {
          expect((ticks[i]! - ticks[i - 1]!) * step).toBeGreaterThanOrEqual(48);
        }
      }
    }
  });
});

describe("trend and rates", () => {
  const report = {
    daily: [
      { date: "2026-12-01", active_members: 4, chats_started: 1, messages_sent: 2, issues_created: 3, comments: 1, commits: 2 },
      { date: "2026-12-02", active_members: 5, chats_started: 1, messages_sent: 2, issues_created: 1, comments: 1, commits: 4 },
    ],
    tasks: {
      created: 10,
      done: 8,
      closed: 1,
      completed: 8,
      blocked: 1,
      daily: [
        { date: "2026-12-01", created: 3, completed: 2 },
        { date: "2026-12-02", created: 1, completed: 4 },
      ],
    },
    comparison: {
      from: "2026-11-24",
      to: "2026-11-30",
      active_members: 3,
      tasks_created: 8,
      tasks_completed: 6,
      runs: 10,
      runs_succeeded: 8,
      cost_usd_ticks: 0,
      attention_projects: 1,
      blocked_tasks: 2,
      daily: [
        { date: "2026-11-24", active_members: 2, issues_created: 1, issues_completed: 1, commits: 1 },
        { date: "2026-11-25", active_members: 3, issues_created: 2, issues_completed: 2, commits: 3 },
      ],
    },
  } as unknown as CompanyMemberActivity;

  it("builds the four current lines by date", () => {
    const trend = buildTrend(report);
    expect(trend).toHaveLength(2);
    expect(trend[0]).toMatchObject({ date: "2026-12-01", members: 4, created: 3, completed: 2, commits: 2 });
    expect(trend[1]).toMatchObject({ date: "2026-12-02", members: 5, created: 1, completed: 4, commits: 4 });
  });

  it("builds the previous period lines from the comparison block", () => {
    const previous = buildPreviousTrend(report);
    expect(previous).toHaveLength(2);
    expect(previous[1]).toMatchObject({ members: 3, created: 2, completed: 2, commits: 3 });
  });

  it("computes completion and run success rates", () => {
    expect(completionRate(report.tasks)).toBeCloseTo(0.8);
    expect(completionRate({ created: 0, done: 0 })).toBeNull();
    expect(runSuccessRate({ runs_succeeded: 9, runs_failed: 1 })).toBeCloseTo(0.9);
    expect(runSuccessRate({ runs_succeeded: 0, runs_failed: 0 })).toBeNull();
    expect(runSuccessRate({ runs_succeeded: null, runs_failed: 1 })).toBeNull();
  });

  it("reports changes in counts and in rate points", () => {
    expect(changeOf(5, 3)).toBe(2);
    expect(changeOf(null, 3)).toBeNull();
    expect(rateChangeOf(0.8, 0.75)).toBeCloseTo(5);
  });
});

describe("models and people", () => {
  it("sorts model shares by tokens and computes shares", () => {
    const rows = modelShares([
      model({ model: "small", input_tokens: 100, output_tokens: 0, uncosted_input_tokens: 100, uncosted_output_tokens: 0 }),
      model({ model: "big", input_tokens: 300, output_tokens: 0, uncosted_input_tokens: 300, uncosted_output_tokens: 0 }),
    ]);
    expect(rows.map((row) => row.model)).toEqual(["big", "small"]);
    expect(rows[0]!.share).toBeCloseTo(0.75);
  });

  it("folds member usage per person and keeps unattributed runs separate", () => {
    const rows = personUsageRows(
      workspace({
        member_models: [
          { ...model({ model: "a", input_tokens: 100, output_tokens: 0, uncosted_input_tokens: 100, uncosted_output_tokens: 0 }), user_id: "u1", user_name: "Alice" },
          { ...model({ model: "b", input_tokens: 200, output_tokens: 0, uncosted_input_tokens: 200, uncosted_output_tokens: 0 }), user_id: "u1", user_name: "Alice" },
          { ...model({ model: "c", input_tokens: 50, output_tokens: 0, uncosted_input_tokens: 50, uncosted_output_tokens: 0 }), user_id: "", user_name: "" },
        ],
        member_stats: [
          { user_id: "u1", user_name: "Alice", name: "Alice", email: "", issues_created: 0, issues_done: 0, issues_completed: 0, priority_score: 0, priority_score_completed: 0, comments: 0, runs: 7, runs_succeeded: 7, runs_failed: 0 },
        ],
      }),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ name: "Alice", tokens: 300, runs: 7, unattributed: false });
    expect(rows[0]!.models).toEqual(["a", "b"]);
    expect(rows[1]).toMatchObject({ unattributed: true, tokens: 50, runs: null });
  });

  it("keeps each person's own provider/model shares, largest first", () => {
    const rows = personUsageRows(
      workspace({
        member_models: [
          { ...model({ model: "a", input_tokens: 100, output_tokens: 0, uncosted_input_tokens: 100, uncosted_output_tokens: 0 }), user_id: "u1", user_name: "Alice" },
          { ...model({ model: "b", input_tokens: 200, output_tokens: 0, uncosted_input_tokens: 200, uncosted_output_tokens: 0 }), user_id: "u1", user_name: "Alice" },
          { ...model({ model: "b", input_tokens: 50, output_tokens: 0, uncosted_input_tokens: 50, uncosted_output_tokens: 0 }), user_id: "u1", user_name: "Alice" },
          { ...model({ model: "c", input_tokens: 50, output_tokens: 0, uncosted_input_tokens: 50, uncosted_output_tokens: 0 }), user_id: "u2", user_name: "Bob" },
        ],
      }),
    );
    const alice = rows.find((row) => row.userId === "u1")!;
    expect(alice.modelUsage.map((entry) => entry.model)).toEqual(["b", "a"]);
    expect(alice.modelUsage.map((entry) => entry.tokens)).toEqual([250, 100]);
    expect(alice.modelUsage[0]!.share).toBeCloseTo(250 / 350);
    expect(alice.modelUsage[1]!.share).toBeCloseTo(100 / 350);
    const bob = rows.find((row) => row.userId === "u2")!;
    expect(bob.modelUsage).toEqual([
      { key: "claude\u0000c", provider: "claude", model: "c", tokens: 50, share: 1 },
    ]);
  });

  it("counts distinct usage members", () => {
    expect(
      workspaceUsageMembers(
        workspace({
          member_models: [
            { ...model(), user_id: "u1", user_name: "Alice" },
            { ...model(), user_id: "u1", user_name: "Alice" },
            { ...model(), user_id: "u2", user_name: "Bob" },
          ],
        }),
      ),
    ).toBe(2);
    expect(workspaceUsageMembers(workspace({ member_models: null }))).toBeNull();
  });
});

describe("task outcomes and projects", () => {
  it("derives the outcome mix from the tasks created in the period", () => {
    expect(workspaceTaskOutcome({ created: 10, done: 6, closed: 1, blocked: 2 })).toEqual({
      done: 6,
      active: 1,
      blocked: 2,
      closed: 1,
      total: 10,
    });
  });

  it("summarizes projects and sorts nothing itself (the server orders them)", () => {
    const rows = [
      { project_id: "1", status: "in_progress", risk: "overdue" as const, issues_total: 4, issues_done: 2 },
      { project_id: "2", status: "completed", risk: "none" as const, issues_total: 2, issues_done: 2 },
      { project_id: "3", status: "in_progress", risk: "blocked_or_failed" as const, issues_total: 5, issues_done: 0 },
    ] as never;
    expect(projectSummary(rows)).toEqual({ total: 3, active: 2, completed: 1, atRisk: 2, overdue: 1, blocked: 1 });
    expect(projectProgress(rows[0])).toBe(50);
    expect(projectProgress({ issues_total: 0, issues_done: 0 })).toBeNull();
  });

  it("counts days left or overdue from the report day", () => {
    expect(daysUntil("2026-12-28", "2026-12-24")).toBe(4);
    expect(daysUntil("2026-12-20", "2026-12-24")).toBe(-4);
    expect(daysUntil(null, "2026-12-24")).toBeNull();
  });
});

describe("platform board refresh cadence", () => {
  it("refreshes every three minutes by default", () => {
    expect(PLATFORM_BOARD_AUTO_REFRESH_MS).toBe(180_000);
  });
});

describe("retired overview measures (VTX-416)", () => {
  it("offers today, 7, 30 and 90 days and defaults to today", () => {
    expect([...PLATFORM_BOARD_PERIODS]).toEqual([1, 7, 30, 90]);
    expect(DEFAULT_PLATFORM_BOARD_PARAMS.days).toBe(1);
  });

  it("sums the four token kinds", () => {
    const composition = tokenComposition([
      model({ input_tokens: 100, output_tokens: 10, cache_read_tokens: 40, cache_write_tokens: 5, uncosted_input_tokens: 0, uncosted_output_tokens: 0 }),
      model({ input_tokens: 50, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, uncosted_input_tokens: 50, uncosted_output_tokens: 5 }),
    ]);
    expect(composition).toEqual({ input: 150, output: 15, cacheRead: 40, cacheWrite: 5, total: 210 });
  });

  it("lists per-model token detail largest first", () => {
    const rows = modelDetailRows([
      model({ model: "small", input_tokens: 100, output_tokens: 10, uncosted_input_tokens: 100, uncosted_output_tokens: 10 }),
      model({ model: "big", input_tokens: 300, output_tokens: 30, cache_read_tokens: 70, uncosted_input_tokens: 300, uncosted_output_tokens: 30 }),
    ]);
    expect(rows.map((row) => row.model)).toEqual(["big", "small"]);
    expect(rows[0]).toMatchObject({ input: 300, output: 30, cacheRead: 70, cacheWrite: 0, tokens: 400 });
    expect(rows[0]!.share).toBeCloseTo(400 / 510);
    expect(rows[1]!.tokens).toBe(110);
  });

  it("folds every member's stats, code and usage into one row", () => {
    const rows = memberDetailRows(
      workspace({
        member_stats: [
          { user_id: "u1", user_name: "Alice", name: "Alice", email: "", issues_created: 3, issues_done: 2, issues_completed: 2, priority_score: 1, priority_score_completed: 1, comments: 1, runs: 12, runs_succeeded: 11, runs_failed: 1 },
          { user_id: "u2", user_name: "Bob", name: "Bob", email: "", issues_created: 1, issues_done: 1, issues_completed: 1, priority_score: 1, priority_score_completed: 1, comments: 0, runs: 5, runs_succeeded: 5, runs_failed: 0 },
        ],
        member_code: [
          { user_id: "u1", commits: 4, additions: 100, deletions: 10, repositories: 2 },
        ],
        member_models: [
          { ...model({ model: "a", input_tokens: 100, output_tokens: 0, uncosted_input_tokens: 100, uncosted_output_tokens: 0 }), user_id: "u1", user_name: "Alice" },
          { ...model({ model: "b", input_tokens: 50, output_tokens: 0, uncosted_input_tokens: 50, uncosted_output_tokens: 0 }), user_id: "", user_name: "" },
        ],
      }),
    );
    expect(rows.map((row) => row.userId)).toEqual(["u1", "u2", ""]);
    expect(rows[0]).toMatchObject({ name: "Alice", tokens: 100, models: ["a"] });
    expect(rows[0]!.stat?.issues_created).toBe(3);
    expect(rows[0]!.code).toMatchObject({ commits: 4, additions: 100, repositories: 2 });
    expect(rows[1]).toMatchObject({ name: "Bob", tokens: 0 });
    expect(rows[1]!.code).toBeNull();
    expect(rows[2]).toMatchObject({ name: "", tokens: 50, models: ["b"] });
  });

  it("folds daily usage onto the report date axis", () => {
    const rows = usageDailyRows(
      [
        { date: "2026-12-02", ...model({ input_tokens: 10, output_tokens: 0, uncosted_input_tokens: 10, uncosted_output_tokens: 0 }) },
        { date: "2026-12-02", ...model({ input_tokens: 5, output_tokens: 0, uncosted_input_tokens: 5, uncosted_output_tokens: 0 }) },
      ],
      ["2026-12-01", "2026-12-02", "2026-12-03"],
    );
    expect(rows).toEqual([
      { date: "2026-12-01", tokens: 0 },
      { date: "2026-12-02", tokens: 15 },
      { date: "2026-12-03", tokens: 0 },
    ]);
    expect(usageDailyRows(null, ["2026-12-01"])).toBeNull();
  });

  it("folds consumption by agent and by project", () => {
    const agents = agentUsageRows(
      [
        { ...model({ model: "a", input_tokens: 100, output_tokens: 0, uncosted_input_tokens: 100, uncosted_output_tokens: 0 }), agent_id: "a1", agent_name: "Builder" },
        { ...model({ model: "a", input_tokens: 40, output_tokens: 0, uncosted_input_tokens: 40, uncosted_output_tokens: 0 }), agent_id: "a1", agent_name: "Builder" },
        { ...model({ model: "b", input_tokens: 10, output_tokens: 0, uncosted_input_tokens: 10, uncosted_output_tokens: 0 }), agent_id: "", agent_name: "" },
      ],
      "Deleted agent",
    );
    expect(agents.map((row) => row.key)).toEqual(["a1", ""]);
    expect(agents[0]).toMatchObject({ name: "Builder", tokens: 140, models: ["a"] });
    expect(agents[1]).toMatchObject({ name: "Deleted agent", tokens: 10 });

    const projects = projectUsageRows(
      [{ ...model({ input_tokens: 20, output_tokens: 0, uncosted_input_tokens: 20, uncosted_output_tokens: 0 }), project_id: "p1", project_title: "Platform" }],
      "No project",
    );
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ key: "p1", name: "Platform", tokens: 20 });
    expect(projectUsageRows([{ ...model(), project_id: "", project_title: "" }], "No project")[0]).toMatchObject({
      key: "",
      name: "No project",
    });
  });
});

describe("workspace identity labels", () => {
  it("prefers the name, falls back to the slug, then to an empty string", () => {
    expect(workspaceName({ name: "Vertex-AI", slug: "vertex-ai" })).toBe("Vertex-AI");
    expect(workspaceName({ name: "  ", slug: "vertex-ai" })).toBe("vertex-ai");
    expect(workspaceName({ name: "", slug: "" })).toBe("");
    expect(workspaceName({ name: "  ", slug: "  " })).toBe("");
  });

  it("prefers the owner name, falls back to the email prefix, then to an empty string", () => {
    expect(ownerDisplayName({ owner_name: "赵磊", owner_email: "zhaolei@poissonsoft.com" })).toBe("赵磊");
    expect(ownerDisplayName({ owner_name: "", owner_email: "fallback@poissonsoft.com" })).toBe("fallback");
    expect(ownerDisplayName({ owner_name: "  ", owner_email: "owner" })).toBe("");
    expect(ownerDisplayName({ owner_name: "", owner_email: "" })).toBe("");
  });

  it("joins the name, company and owner with the middle dot, skipping empty parts", () => {
    expect(workspaceTitle("泊松协作", "赵磊", "泊松软件")).toBe("泊松协作 · 泊松软件 · 赵磊");
    expect(workspaceTitle("泊松协作", "赵磊", null)).toBe("泊松协作 · 赵磊");
    expect(workspaceTitle("泊松协作", "", "泊松软件")).toBe("泊松协作 · 泊松软件");
    expect(workspaceTitle("泊松协作", "", null)).toBe("泊松协作");
    expect(workspaceTitle("", "", null)).toBe("");
  });
});

describe("member detail activity split", () => {
  const stat = (overrides: Record<string, unknown> = {}) => ({
    user_id: "u1",
    user_name: "Alice",
    issues_created: 0,
    issues_done: 0,
    issues_completed: 0,
    priority_score: 0,
    priority_score_completed: 0,
    comments: 0,
    runs: 0,
    runs_succeeded: 0,
    runs_failed: 0,
    ...overrides,
  });
  const row = (overrides: Partial<MemberDetailRow> = {}): MemberDetailRow => ({
    userId: "u1",
    name: "Alice",
    stat: stat() as MemberDetailRow["stat"],
    code: null,
    models: [],
    tokens: 0,
    cost: 0,
    ...overrides,
  });

  it("formats line counts in ten-thousands and hundred-millions", () => {
    expect(formatLineCount(0)).toBe("0");
    expect(formatLineCount(9_999)).toBe("9,999");
    expect(formatLineCount(10_000)).toBe("1万");
    expect(formatLineCount(52_000)).toBe("5.2万");
    expect(formatLineCount(296_000)).toBe("29.6万");
    expect(formatLineCount(100_000_000)).toBe("1亿");
    expect(formatLineCount(120_000_000)).toBe("1.2亿");
    expect(formatLineCount(-52_000)).toBe("-5.2万");
    expect(formatLineCount(Number.NaN)).toBe("—");
  });

  it("sorts code workspace rows by commits descending with null last", () => {
    const row = (name: string, commits: number | null) =>
      workspace({ name, code: { repositories: 1, commits, additions: 0, deletions: 0, refreshed_at: null } });
    const sorted = sortCodeWorkspaceRows([
      row("Beta", 10),
      row("Alpha", 10),
      row("Unreadable", null),
      row("Geoshape", 327),
      row("Zero", 0),
    ]);
    expect(sorted.map((r) => r.name)).toEqual(["Geoshape", "Alpha", "Beta", "Zero", "Unreadable"]);
  });

  it("classifies code workspace rows into four states", () => {
    const base = workspace();
    const origin = { total: 20, multica: 12, multica_inferred: 0, ai_outside: 2, other: 6, agent_share: 0.6 };
    expect(
      codeRowState({ ...base, code: { ...base.code, commits: null } }),
    ).toBe("unreadable");
    expect(
      codeRowState({ ...base, code: { ...base.code, commits: 0 }, origin }),
    ).toBe("zero");
    expect(
      codeRowState({ ...base, code: { ...base.code, commits: 327 }, origin: null }),
    ).toBe("unclassified");
    expect(
      codeRowState({ ...base, code: { ...base.code, commits: 327 }, origin: { ...origin, total: 0 } }),
    ).toBe("unclassified");
    expect(
      codeRowState({ ...base, code: { ...base.code, commits: 20 }, origin }),
    ).toBe("classified");
  });

  it("formats code line deltas in ten-thousands with an em dash for unreadable sides", () => {
    expect(codeLinesText(25_910_000, 1_610_000)).toEqual({
      additions: "+2,591万",
      deletions: "−161万",
    });
    expect(codeLinesText(120_000_000, null)).toEqual({ additions: "+1.2亿", deletions: "—" });
    expect(codeLinesText(null, null)).toEqual({ additions: "—", deletions: "—" });
  });

  it("finds the top line-contributing workspace and its share", () => {
    const rows = [
      workspace({ name: "Vertex-AI", code: { repositories: 1, commits: 1, additions: 920, deletions: 0, refreshed_at: null } }),
      workspace({ name: "Geoshape", code: { repositories: 1, commits: 1, additions: 80, deletions: 0, refreshed_at: null } }),
      workspace({ name: "Unreadable", code: { repositories: 0, commits: null, additions: null, deletions: null, refreshed_at: null } }),
    ];
    expect(topLineWorkspace(rows)).toEqual({ name: "Vertex-AI", share: 92 });
    expect(topLineWorkspace([rows[2]!])).toBeNull();
  });

  it("treats tasks, runs, comments, tokens or commits as activity", () => {
    expect(isActiveMemberRow(row({ stat: stat({ issues_created: 1 }) as MemberDetailRow["stat"] }))).toBe(true);
    expect(isActiveMemberRow(row({ stat: stat({ issues_completed: 1 }) as MemberDetailRow["stat"] }))).toBe(true);
    expect(isActiveMemberRow(row({ stat: stat({ runs: 1 }) as MemberDetailRow["stat"] }))).toBe(true);
    expect(isActiveMemberRow(row({ stat: stat({ comments: 1 }) as MemberDetailRow["stat"] }))).toBe(true);
    expect(isActiveMemberRow(row({ tokens: 1 }))).toBe(true);
    expect(isActiveMemberRow(row({ code: { user_id: "u1", commits: 1, additions: 0, deletions: 0, repositories: 0 } }))).toBe(true);
    expect(isActiveMemberRow(row())).toBe(false);
    expect(isActiveMemberRow(row({ stat: null, code: null, tokens: 0 }))).toBe(false);
  });

  it("folds service and test accounts and users outside the member roster", () => {
    expect(isNonHumanMemberRow(row({ stat: stat({ kind: "service", runs: 5 }) as MemberDetailRow["stat"] }), true)).toBe(true);
    expect(isNonHumanMemberRow(row({ stat: stat({ kind: "test", runs: 5 }) as MemberDetailRow["stat"] }), true)).toBe(true);
    expect(isNonHumanMemberRow(row({ stat: stat({ kind: "human" }) as MemberDetailRow["stat"] }), true)).toBe(false);
    expect(isNonHumanMemberRow(row({ stat: null }), true)).toBe(true);
    expect(isNonHumanMemberRow(row({ stat: null }), false)).toBe(false);
    expect(isNonHumanMemberRow(row({ userId: "", stat: null }), true)).toBe(false);
  });

  it("splits active and folded rows while keeping their order", () => {
    const rows = [
      row({ userId: "u1", name: "Alice", stat: stat({ issues_created: 3 }) as MemberDetailRow["stat"] }),
      row({ userId: "u2", name: "Bob", tokens: 10 }),
      row({ userId: "u3", name: "Zed" }),
      row({ userId: "u-svc", name: "test-bot", stat: stat({ kind: "service", runs: 5 }) as MemberDetailRow["stat"] }),
      row({ userId: "u4", name: "Carol", stat: null, tokens: 5 }),
    ];
    const { active, folded } = splitMemberDetailRows(rows, true);
    expect(active.map((entry) => entry.userId)).toEqual(["u1", "u2"]);
    expect(folded.map((entry) => entry.userId)).toEqual(["u3", "u-svc", "u4"]);
    const unreadable = splitMemberDetailRows(rows, false);
    expect(unreadable.active.map((entry) => entry.userId)).toEqual(["u1", "u2", "u4"]);
    expect(unreadable.folded.map((entry) => entry.userId)).toEqual(["u3", "u-svc"]);
  });
});

describe("model families and cost ratios (VTX-481)", () => {
  it("splits a route prefix from the model family", () => {
    expect(parseModelFamily("wei-s/claude-opus-5-5")).toEqual({ family: "claude-opus-5-5", route: "wei-s/" });
    expect(parseModelFamily("claude-opus-5-5")).toEqual({ family: "claude-opus-5-5", route: "" });
    expect(parseModelFamily("a/b/c")).toEqual({ family: "b/c", route: "a/" });
    expect(parseModelFamily("trailing/")).toEqual({ family: "trailing/", route: "" });
    expect(parseModelFamily("")).toEqual({ family: "", route: "" });
  });

  it("merges routed and direct rows of the same model family", () => {
    const models = [
      model({ model: "claude-opus-5-5", input_tokens: 390, output_tokens: 0, uncosted_input_tokens: 390, uncosted_output_tokens: 0 }),
      model({ model: "wei-s/claude-opus-5-5", input_tokens: 190, output_tokens: 0, uncosted_input_tokens: 190, uncosted_output_tokens: 0 }),
      model({ provider: "other", model: "claude-opus-5-5", input_tokens: 420, output_tokens: 0, uncosted_input_tokens: 420, uncosted_output_tokens: 0 }),
    ];
    const shares = modelShares(models);
    expect(shares).toHaveLength(2);
    const claude = shares.find((row) => row.provider === "claude")!;
    expect(claude.model).toBe("claude-opus-5-5");
    expect(claude.tokens).toBe(580);
    expect(claude.share).toBeCloseTo(0.58);
    expect(claude.routes).toEqual(["wei-s/"]);
    expect(shares.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1);

    const details = modelDetailRows(models);
    const detail = details.find((row) => row.provider === "claude")!;
    expect(detail).toMatchObject({ model: "claude-opus-5-5", input: 580, routes: ["wei-s/"] });
    expect(details.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1);

    expect(modelCounts(models)).toEqual({ models: 2, providers: 2 });
    expect(modelCounts([model({ provider: "", model: "wei-s/m" }), model({ provider: "", model: "m" })])).toEqual({
      models: 1,
      providers: 0,
    });
  });

  it("computes non-cached tokens and the cache hit rate", () => {
    const composition = { input: 100, output: 10, cacheRead: 40, cacheWrite: 5, total: 155 };
    expect(nonCacheTokens(composition)).toBe(110);
    expect(cacheHitRatePercent(composition)).toBeCloseTo(40 / 155);
    expect(cacheHitRatePercent({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 })).toBeNull();
    expect(formatPercent1(0.947)).toBe("94.7%");
  });

  it("computes cost per million non-cached tokens and handles missing data", () => {
    const comp = tokenComposition([
      model({ input_tokens: 900, output_tokens: 100, cache_read_tokens: 9_000, cache_write_tokens: 0 }),
    ]);
    expect(costPerMillionNonCache(null, comp)).toBeNull();
    expect(costPerMillionNonCache(10, null)).toBeNull();
    // Denominator is input + output (1,000), cache reads (9,000) must not dilute it.
    expect(costPerMillionNonCache(10, comp)).toBe(10_000);
    expect(costPerMillionNonCache(10, tokenComposition([]))).toBeNull();
  });

  it("formats USD with thousands separators", () => {
    expect(formatUsdGrouped(35_019)).toBe("$35,019");
    expect(formatUsdGrouped(17_135)).toBe("$17,135");
    expect(formatUsdGrouped(140)).toBe("$140");
    expect(formatUsdGrouped(12.5)).toBe("$12.50");
    expect(formatUsdGrouped(0)).toBe("$0.00");
  });
});

describe("model and cost locale copy (VTX-481)", () => {
  it("names the new metrics in both languages", () => {
    expect(zhHans.models.kpi.cache_hit_rate).toContain("缓存命中率");
    expect(zhHans.models.detail.non_cache).toBe("非缓存");
    expect(zhHans.models.detail.cache).toBe("缓存");
    expect(zhHans.models.highlight).toContain("非缓存");
    expect(zhHans.models.highlight).toContain("费用估算");
    expect(zhHans.models.kpi.tokens_help).toContain("不含缓存读与缓存写");
    expect(en.models.kpi.cache_hit_rate).toBe("Cache hit rate");
    expect(en.models.detail.non_cache).toBe("Non-cached");
    expect(en.models.detail.cache).toBe("Cached");
  });

  it("drops the cost coverage metric and names unit cost instead", () => {
    expect(zhHans.models.kpi).not.toHaveProperty("cost_coverage");
    expect(zhHans.kpi).not.toHaveProperty("cost_coverage");
    expect(zhHans.models.kpi).not.toHaveProperty("uncosted");
    expect(zhHans.models.kpi.unit_cost).toBe("单位成本");
    expect(zhHans.kpi.cost_per_million).toContain("每百万非缓存 Token");
    expect(zhHans.kpi.cost_help).toContain("费率表");
    expect(en.models.kpi.unit_cost).toBe("Unit cost");
    expect(en.models.kpi).not.toHaveProperty("cost_coverage");
  });
});

describe("attentionSummary (VTX-482)", () => {
  it("takes the largest metric and breaks ties in fixed order", () => {
    expect(attentionSummary({ blocked: 0, runsFailed: 1563, atRisk: 2 })).toEqual({
      value: 1563,
      source: "failedRuns",
      previous: null,
    });
    expect(attentionSummary({ blocked: 5, runsFailed: 1563, atRisk: 2 }).source).toBe("failedRuns");
    expect(attentionSummary({ blocked: 7, runsFailed: 3, atRisk: 2 })).toEqual({
      value: 7,
      source: "blocked",
      previous: null,
    });
    expect(attentionSummary({ blocked: 0, runsFailed: 0, atRisk: 0 })).toEqual({
      value: 0,
      source: "blocked",
      previous: null,
    });
    expect(attentionSummary({ blocked: null, runsFailed: undefined, atRisk: Number.NaN })).toEqual({
      value: 0,
      source: "blocked",
      previous: null,
    });
    expect(attentionSummary({ blocked: 5, runsFailed: 5, atRisk: 5 }).source).toBe("blocked");
    expect(attentionSummary({ blocked: 2, runsFailed: 5, atRisk: 5 }).source).toBe("failedRuns");
    expect(attentionSummary({ blocked: -3, runsFailed: 4, atRisk: 1 }).value).toBe(4);
  });

  it("follows the winning source for the previous period", () => {
    expect(
      attentionSummary({
        blocked: 5,
        runsFailed: 1563,
        atRisk: 2,
        previousBlocked: 3,
        previousRunsFailed: 1400,
        previousAtRisk: 1,
      }),
    ).toEqual({ value: 1563, source: "failedRuns", previous: 1400 });
    expect(
      attentionSummary({ blocked: 7, runsFailed: 3, atRisk: 2, previousBlocked: 4, previousRunsFailed: 5 }),
    ).toEqual({ value: 7, source: "blocked", previous: 4 });
  });
});

describe("page order and aggregate copy (VTX-482)", () => {
  it("names the attention source and moves the members subtitle in both languages", () => {
    expect(zhHans.kpi.attention_source).toEqual({
      blocked: "阻塞任务",
      failedRuns: "失败运行",
      atRisk: "有风险项目",
    });
    expect(en.kpi.attention_source).toEqual({
      blocked: "Blocked tasks",
      failedRuns: "Failed runs",
      atRisk: "At-risk projects",
    });
    expect(zhHans.members.by_workspace).toBe("按工作区 · 点行看成员明细（页面末尾）");
    expect(en.members.by_workspace).toBe("By workspace · select a row for member detail (end of page)");
  });
});
