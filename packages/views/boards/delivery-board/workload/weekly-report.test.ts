// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DashboardWorkloadPerson } from "@multica/core/types";
import { summarizeWorkload, workloadRows, type WorkloadRow } from "./workload-model";
import { buildWeeklyReportHtml, type WeeklyReportLabels } from "./weekly-report";

const LABELS: WeeklyReportLabels = {
  title: "Workload weekly report",
  subtitle: "Workspace workload weekly report",
  generated: "Generated",
  range: "Range",
  outputByPerson: "Task output",
  tokenShare: "Token split",
  detail: "Member detail",
  highlights: "Highlights",
  noActivity: "No output to report in this window.",
  footer: "Data from the pipeline",
  member: "Member",
  created: "Tasks raised",
  done: "Completed",
  completion: "Completion",
  comments: "Comments",
  runs: "Agent runs",
  successRate: "Success",
  noResult: "No result",
  tokens: "Tokens",
  code: "Code",
  cost: "Cost",
  kpiMembers: "Contributors",
  kpiCreated: "Tasks raised",
  kpiDone: "Completed",
  kpiRuns: "Agent runs",
  kpiTokens: "Tokens",
  kpiLines: "Lines",
  statusDone: "Completed",
  statusActive: "In progress",
  statusClosed: "Closed",
  other: "Other",
  statusTitle: "New task status",
  deliveryTitle: "Project delivery",
  riskTitle: "Risks and blockers",
  trendTitle: "Trend analysis",
  noProjects: "No projects",
  noRisks: "No risks",
  noChanges: "No notable change",
  project: "Project",
  owner: "Owner",
  dueDate: "Due date",
  progress: "Progress",
  risk: "Risk",
  blocked: "{{count}} blocked",
  overdue: "Overdue",
  dueSoon: "Due soon",
  failed: "{{count}} failed",
  unplanned: "No tasks yet",
  finished: "Done",
  task: "Task",
  kind: "Kind",
  priority: "Priority",
  priorityScore: "Score",
  trendCreated: "Created",
  trendCompleted: "Completed",
  trendReopened: "Reopened",
  trendBlocked: "Newly blocked",
  trendRemaining: "Open",
};

function person(over: Partial<DashboardWorkloadPerson> = {}): DashboardWorkloadPerson {
  return {
    member_id: "m1",
    user_id: "u1",
    name: "Ada",
    avatar_url: null,
    role: "member",
    issues_created: 0,
    issues_done: 0,
    issues_active: 0,
    issues_assigned: 0,
    comments: 0,
    runs: 0,
    runs_failed: 0,
    agents: 0,
    run_seconds: 0,
    tokens: 0,
    cost_usd_ticks: 0,
    prs_merged: 0,
    additions: 0,
    deletions: 0,
    ...over,
  };
}

function render(rows: WorkloadRow[], generatedAt = new Date(2026, 2, 8, 9, 30)): string {
  return buildWeeklyReportHtml({
    workspaceName: "Vertex AI",
    rangeLabel: "2026-03-02 — 2026-03-08",
    generatedAt,
    timeZone: "Asia/Shanghai",
    cutoff: "Cutoff 2026-03-09 00:00:00 · Asia/Shanghai",
    details: {
      title: "Cost and usage", amount: "$0.00", hint: "Missing prices are excluded.",
      headers: ["Reported"], project: "Project", member: "Member",
      memberCosts: [], projectCosts: [{ id: "1", name: "<img src=x>", values: ["<$0.01"] }],
      observations: [],
      highlights: ["Check returns <script>"],
    },
    rows,
    summary: summarizeWorkload(rows),
    labels: LABELS,
  });
}

describe("buildWeeklyReportHtml", () => {
  it("emits one standalone document with no external references", () => {
    const html = render(workloadRows([person({ issues_created: 2, issues_done: 1, tokens: 1000 })]));
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('<meta charset="utf-8">');
    // A forwarded report must render offline and cannot be tracked: no scripts,
    // no remote stylesheets, no external images, no http(s) references at all.
    expect(html).not.toContain("<script");
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toContain("@import");
  });

  it("states the range, the workspace and the highlights", () => {
    const html = render(workloadRows([
      person({ member_id: "m1", user_id: "u1", name: "Ada", issues_created: 4, issues_done: 3, tokens: 900 }),
      person({ member_id: "m2", user_id: "u2", name: "Bo", issues_created: 1, issues_done: 0, tokens: 100 }),
    ]));
    expect(html).toContain("Vertex AI");
    expect(html).toContain("2026-03-02 — 2026-03-08");
    expect(html).toContain("75%");
    expect(html).toContain("Cutoff 2026-03-09 00:00:00 · Asia/Shanghai");
    expect(html).toContain("Check returns &lt;script&gt;");
    expect(html).toContain("&lt;img src=x&gt;");
    expect(html).toContain("&lt;$0.01");
    expect(html).toContain("Ada");
    expect(html).toContain("Bo");
  });

  it("labels the remainder slice when more than five people have usage", () => {
    const rows = Array.from({ length: 7 }, (_, i) =>
      person({ member_id: String(i), tokens: i + 1, name: "User " + i }));
    const html = render(workloadRows(rows));
    expect(html).toMatch(/class="legend-label">Other<\/span>\s*<span class="legend-value">3</);
    expect(render(workloadRows(rows.slice(0, 5)))).not.toContain('class="legend-label">Other');
  });

  it("escapes member names so markup cannot break out", () => {
    const html = render(workloadRows([
      person({ name: `<img src=x onerror="alert(1)">`, issues_created: 1 }),
    ]));
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("says so when nobody produced anything", () => {
    const html = render(workloadRows([person({ name: "Quiet" })]));
    expect(html).toContain(LABELS.noActivity);
    expect(html).toContain("Quiet");
  });

  it("keeps the success rate consistent in the heading and member rows", () => {
    const cancelled = render(workloadRows([person({ runs: 1, runs_succeeded: 0, runs_cancelled: 1 })]));
    expect(cancelled).toContain("Success No result");
    expect(cancelled).toContain('class="num">No result</td>');
    const mixed = render(workloadRows([person({ runs: 6, runs_succeeded: 2, runs_failed: 1 })]));
    expect(mixed).toContain("Success 67%");
    expect(mixed).toContain('class="num">67%</td>');
  });

  it("hides the code column when no merged code exists", () => {
    const withoutCode = render(workloadRows([person({ issues_created: 1 })]));
    expect(withoutCode).not.toContain(`<th>${LABELS.code}</th>`);
    const withCode = render(workloadRows([
      person({ issues_created: 1, prs_merged: 1, additions: 120, deletions: 40 }),
    ]));
    expect(withCode).toContain(`<th>${LABELS.code}</th>`);
    expect(withCode).toContain("+120 / −40");
  });

  it("renders counts, not estimates, for a zero-activity roster", () => {
    const html = render([]);
    expect(html).toContain("0");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("undefined");
  });
});
