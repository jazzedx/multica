/**
 * @vitest-environment jsdom
 *
 * VTX-326: the board-only heading emphasis lives behind `tone`. Without it the
 * shared StatusHeading keeps the list / swimlane heading's original caption
 * size, 12px icon and per-status color.
 */
import { describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { StatusHeading } from "./status-heading";

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));

vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => ({
    entryOf: () => undefined,
    categoryOf: (key: string) => (key === "done" ? "done" : "started"),
    colorOf: () => null,
    iconOf: () => null,
    isParked: () => false,
    labelOf: (key: string) => key,
  }),
}));

function heading(status: "in_progress" | "in_review", tone?: "warning" | "success") {
  return renderWithI18n(<StatusHeading status={status} count={3} tone={tone} />).container;
}

const icon = (root: HTMLElement) => root.querySelector<SVGElement>('[data-mc="status-icon"]')!;
const name = (root: HTMLElement) => root.querySelector<HTMLElement>("span.inline-flex")!;

describe("StatusHeading tone gating", () => {
  it.each<["in_progress" | "in_review", string]>([
    ["in_progress", "text-status-in-progress"],
    ["in_review", "text-status-in-review"],
  ])("keeps the shared %s heading at caption size, 12px icon, own color", (status, colorClass) => {
    const root = heading(status);

    expect(name(root).className).toContain("text-caption");
    expect(name(root).className).not.toContain("text-body");
    expect(icon(root).getAttribute("class")).toContain("h-3 w-3");
    expect(icon(root).getAttribute("class")).not.toContain("h-3.5");
    expect(icon(root).getAttribute("class")).toContain(colorClass);
    expect(icon(root).getAttribute("class")).not.toContain("text-muted-foreground");
  });

  it.each<["in_progress" | "in_review", "warning" | "success", string, string]>([
    ["in_progress", "warning", "text-status-in-progress", "text-status-in-review"],
    ["in_review", "success", "text-status-in-review", "text-status-in-progress"],
  ])(
    "enlarges the %s board heading under the %s tone",
    (status, tone, toneClass, otherClass) => {
      const root = heading(status, tone);

      expect(name(root).className).toContain("text-body");
      expect(name(root).className).not.toContain("text-caption");
      expect(icon(root).getAttribute("class")).toContain("h-3.5 w-3.5");
      expect(icon(root).getAttribute("class")).toContain(toneClass);
      expect(icon(root).getAttribute("class")).not.toContain(otherClass);
    },
  );
});
