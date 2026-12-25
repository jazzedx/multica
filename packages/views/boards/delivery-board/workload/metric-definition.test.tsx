/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BOARDS_BUNDLES } from "../../i18n";
import { DEFINED_METRICS } from "./metric-definition";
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

const definitions = BOARDS_BUNDLES.en.delivery.workload.definitions;

it("has one definition per metric and none left over, in both languages", () => {
  for (const bundle of Object.values(BOARDS_BUNDLES)) {
    expect(Object.keys(bundle.delivery.workload.definitions).sort()).toEqual([...DEFINED_METRICS].sort());
  }
});

// The query counts any move to done in the period, whatever happened to the task later.
it("says a task cancelled after it was done still counts as completed", () => {
  expect(BOARDS_BUNDLES.en.delivery.workload.definitions.issues_completed).toMatch(/even if it was reopened or cancelled afterwards/);
  expect(BOARDS_BUNDLES["zh-Hans"].delivery.workload.definitions.issues_completed).toMatch(/之后重新打开或取消也仍算在内/);
});

it("lets the keyboard reach the definition of every headline card", async () => {
  const rows = [toWorkloadRow({
    member_id: "m1", user_id: "u1", name: "Ada", avatar_url: null, role: "member", agents: 1,
    issues_created: 2, issues_done: 1, issues_active: 1, issues_assigned: 0, comments: 0,
    runs: 5, runs_failed: 0, run_seconds: 0, tokens: 9, cost_usd_ticks: 0,
    prs_merged: 0, additions: 0, deletions: 0,
  })];
  render(
    <WorkloadPlot
      rows={rows}
      summary={summarizeWorkload(rows)}
      codeStatus="none"
      selected={undefined}
      onSelect={() => {}}
      onDetails={() => {}}
    />,
  );
  const cards = [
    ["group", "Contributors", definitions.people],
    ["button", "Tasks created", definitions.issues_created],
    ["button", "Tasks completed", definitions.issues_completed],
    ["button", "Agent runs", definitions.runs],
    ["button", "Tokens", definitions.tokens],
    ["group", "Repository code volume", definitions.code],
  ] as const;
  for (const [role, name, definition] of cards) {
    const card = screen.getByRole(role, { name });
    expect(card).toHaveAccessibleDescription(expect.stringContaining(definition));
    await act(async () => card.focus());
    expect(card).toHaveFocus();
  }
  // The selected metric is explained in the plot itself as well.
  expect(screen.getByText(definitions.issues_created, { selector: "p" })).toBeVisible();
});
