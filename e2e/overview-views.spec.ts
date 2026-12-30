import "./env";
import { expect, test } from "@playwright/test";
import { TestApiClient } from "./fixtures";

test("task flows keep the selected group through search and clear without leaving the overview", async ({
  page,
}) => {
  const api = new TestApiClient();
  const slug = "flow-" + Date.now();
  await api.login(slug + "@localhost", "Overview QA");
  await api.ensureWorkspace("Overview QA", slug);
  await api.markUserOnboarded();
  try {
    const [root] = await api.seedTableIssues([{ title: "Parent activity", status: "in_progress" }]);
    await api.seedTableIssues([
      { title: "Missing design", parentIssueId: root!.id, status: "blocked" },
      { title: "Approval pending", parentIssueId: root!.id, status: "blocked" },
      ...Array.from({ length: 8 }, (_, i) => ({ title: "Done item " + i, status: "done" as const })),
    ]);
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/" + slug + "/overview");
    const flow = page.locator('[data-viz="overview"]');
    const pick = (name: string) => flow.getByRole("button", { name, exact: true });
    const issues = flow.getByRole("link");
    await expect(pick("By parent")).toBeVisible({ timeout: 20000 });
    await pick("Next page").click();
    await expect(issues).toHaveCount(5);
    await pick("By parent").click();
    const pair = pick("Parent activity → Blocked · 2");
    await pair.press("Enter");
    await expect(pair).toHaveAttribute("aria-pressed", "true");
    await expect(issues).toHaveCount(2);
    await expect(flow.locator("animateMotion")).toHaveCount(0);
    const search = flow.getByRole("textbox");
    await search.fill("DESIGN");
    await expect(issues).toHaveCount(1);
    await expect(issues.first()).toContainText("Missing design");
    await search.press("Escape");
    await expect(issues).toHaveCount(2);
    await search.press("Escape");
    await expect(issues).toHaveCount(6);
    await pick("Open issues").click();
    await expect(issues).toHaveCount(3);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await flow.evaluate((node) => node.scrollWidth - node.clientWidth)).toEqual(0);
    await pick("Blocked").click();
    await expect(issues).toHaveCount(2);
    await issues.filter({ hasText: "Missing design" }).click();
    await expect(page).toHaveURL(/\/issues\//);
  } finally {
    await api.cleanup();
    await api.deleteWorkspace();
  }
});

test("task breakdown shows dots by default, cards on zoom, and opens branch detail on click", async ({ page }) => {
  const api = new TestApiClient();
  const slug = "plans-" + Date.now();
  await api.login(slug + "@localhost", "Plan QA");
  await api.ensureWorkspace("Plan QA", slug);
  await api.markUserOnboarded();
  try {
    const [a, b] = await api.seedTableIssues([{ title: "First parent" }, { title: "Second parent" }]);
    const [child] = await api.seedTableIssues([
      { title: "Review checklist", parentIssueId: a!.id },
      { title: "Design a test", parentIssueId: b!.id },
    ]);
    await api.seedTableIssues(
      Array.from({ length: 10 }, (_, i) => ({ title: "Milestone " + i, parentIssueId: child!.id })),
    );
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/" + slug + "/overview?board=missions");
    const frame = page.locator('[data-viz="missions"]');
    await expect(frame).toBeVisible({ timeout: 25000 });
    const pick = (name: string) => frame.getByRole("button", { name, exact: true });
    await expect(frame.locator(".viz-forest-dot").first()).toBeVisible();
    await expect(frame.getByText("L1")).toBeVisible();
    await expect(frame.getByText("Breakdown depth")).toBeVisible();
    await frame.getByRole("textbox").fill("Review checklist");
    const point = frame.getByRole("button", { name: /· Review checklist ·/ });
    await expect(point).toBeInViewport();
    await expect(frame.locator(".viz-forest-node").first()).toBeVisible();
    await point.click();
    const detail = frame.getByRole("complementary", { name: "Task breakdown detail" });
    await expect(detail).toBeVisible();
    await expect(detail.getByText("Review checklist")).toBeVisible();
    await expect(detail.getByText("Direct subtasks · 10")).toBeVisible();
    await detail.getByRole("button", { name: /Milestone 9/ }).click();
    await expect(detail.getByText("Milestone 9", { exact: true })).toBeVisible();
    await detail.getByRole("button", { name: "Back to overview" }).click();
    await expect(frame.getByRole("complementary", { name: "Breakdown overview" })).toBeVisible();
    await frame.getByRole("textbox").fill("Milestone 9");
    const leaf = frame.getByRole("button", { name: /· Milestone 9 ·/ });
    await expect(leaf).toBeInViewport();
    await leaf.hover();
    await expect(frame.locator(".viz-forest-node[data-trace]").first()).toBeVisible();
    await frame.getByRole("textbox").press("Escape");
    await expect(pick("Pan using the minimap")).toBeVisible();
    await pick("Reset view").click();
    await expect(frame.locator(".viz-forest-dot").first()).toBeVisible();
    await expect(frame.getByRole("button", { name: /· Second parent ·/ })).toBeVisible();
  } finally {
    await api.cleanup();
    await api.deleteWorkspace();
  }
});
