/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { summarizeWorkload, toWorkloadRow } from "./workload-model";
import { WorkloadPlot } from "./workload-plot";

vi.mock("@multica/core/appearance", () => ({ useReducedMotion: () => true }));
vi.mock("../../../i18n", async () => {
  const overview = (await import("../../../locales/en/overview.json")).default;
  const boards = (await import("../../locales/en.json")).default;
  const translate = (dict: unknown) => (selector: (dict: unknown) => string, vars?: Record<string, string>) => {
    let out = selector(dict) ?? "";
    for (const [key, value] of Object.entries(vars ?? {})) out = out.replaceAll(`{{${key}}}`, String(value));
    return out;
  };
  return {
    useT: (ns: string) => ({ t: translate(ns === "boards" ? boards : overview), i18n: {} }),
    useLocale: () => "en",
  };
});

afterEach(cleanup);

const rows = [
  toWorkloadRow({
    member_id: "m1", user_id: "u1", name: "Ada", avatar_url: null, role: "member", agents: 1,
    issues_created: 2, issues_done: 1, issues_active: 1, issues_assigned: 0, comments: 0,
    runs: 5, runs_failed: 0, run_seconds: 0, tokens: 9, cost_usd_ticks: 0,
    prs_merged: 0, additions: 0, deletions: 0,
  }),
];

it("shows the project section beside the gauge instead of the member lanes", () => {
  render(
    <WorkloadPlot
      rows={rows}
      summary={summarizeWorkload(rows)}
      codeStatus="none"
      selected={undefined}
      onSelect={() => {}}
      onDetails={() => {}}
      projects={<div data-testid="projects">Projects</div>}
    />,
  );
  const projects = screen.getByTestId("projects");
  expect(projects).toBeVisible();
  expect(projects.parentElement).toHaveClass("viz-work-projects");
  expect(screen.queryByRole("button", { name: /Ada · Tasks created/ })).not.toBeInTheDocument();
});

it("keeps the project section live while the overview loads", () => {
  render(
    <WorkloadPlot
      loading
      rows={[]}
      summary={summarizeWorkload([])}
      selected={undefined}
      onSelect={() => {}}
      onDetails={() => {}}
      projects={<div data-testid="projects">Projects</div>}
    />,
  );
  expect(screen.getByTestId("projects")).toBeVisible();
  expect(screen.getByText("Select a member below to pin them in view")).toBeInTheDocument();
});
