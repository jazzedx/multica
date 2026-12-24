/**
 * @vitest-environment jsdom
 *
 * VTX-326: board heading scale and tone are independent. `size="board"` gives
 * the board column heading its body-size name and 14px icon (custom statuses
 * included, still in their own color); without it the shared StatusHeading
 * keeps the list / swimlane heading's caption size, 12px icon and per-status
 * color. `tone` only ever overrides the icon color.
 */
import { describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { StatusHeading } from "./status-heading";

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));

vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => ({
    entryOf: () => undefined,
    categoryOf: (key: string) => (key === "done" ? "done" : "started"),
    colorOf: (key: string) => (key === "waiting_update" ? "#8b5cf6" : null),
    iconOf: () => null,
    isParked: () => false,
    labelOf: (key: string) => key,
  }),
}));

function render(status: string, props: { tone?: "warning" | "success"; size?: "board" } = {}) {
  return renderWithI18n(<StatusHeading status={status} count={3} {...props} />).container;
}

const icon = (root: HTMLElement) => root.querySelector<SVGElement>('[data-mc="status-icon"]')!;
const name = (root: HTMLElement) => root.querySelector<HTMLElement>("span.inline-flex")!;

describe("StatusHeading size gating", () => {
  it.each<[string, string]>([
    ["in_progress", "text-status-in-progress"],
    ["in_review", "text-status-in-review"],
  ])("keeps the shared %s heading at caption size, 12px icon, own color", (status, colorClass) => {
    const root = render(status);

    expect(name(root).className).toContain("text-caption");
    expect(name(root).className).not.toContain("text-body");
    expect(icon(root).getAttribute("class")).toContain("h-3 w-3");
    expect(icon(root).getAttribute("class")).not.toContain("h-3.5");
    expect(icon(root).getAttribute("class")).toContain(colorClass);
  });

  it.each<[string, "warning" | "success", string, string]>([
    ["in_progress", "warning", "text-status-in-progress", "text-status-in-review"],
    ["in_review", "success", "text-status-in-review", "text-status-in-progress"],
  ])("enlarges the %s board heading under the %s tone", (status, tone, toneClass, otherClass) => {
    const root = render(status, { size: "board", tone });

    expect(name(root).className).toContain("text-body");
    expect(name(root).className).not.toContain("text-caption");
    expect(icon(root).getAttribute("class")).toContain("h-3.5 w-3.5");
    expect(icon(root).getAttribute("class")).toContain(toneClass);
    expect(icon(root).getAttribute("class")).not.toContain(otherClass);
  });

  it("keeps a custom status board heading at board size in its own color", () => {
    const root = render("waiting_update", { size: "board" });

    expect(name(root).className).toContain("text-body");
    expect(icon(root).getAttribute("class")).toContain("h-3.5 w-3.5");
    expect(icon(root).getAttribute("class")).not.toContain("text-status-");
    expect(icon(root).getAttribute("class")).not.toContain("text-muted-foreground");
    expect(icon(root)).toHaveAttribute("data-color", "#8b5cf6");
  });
});
