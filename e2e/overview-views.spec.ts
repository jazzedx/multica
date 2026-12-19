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

test("parent task diagrams switch from the current plan to the actual hierarchy", async ({ page }) => {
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
    await page.goto("/" + slug + "/overview?board=missions");
    const frame = page.locator('[data-viz="missions"]');
    const pick = (name: string) => frame.getByRole("button", { name, exact: true });
    const root = page.getByRole("combobox", { name: "Parent tasks" });
    // The parent-task picker is the app Select (Base UI), not a native <select>:
    // open the trigger, choose the option, and confirm the trigger shows it.
    const chooseRoot = async (title: string) => {
      await root.click();
      await page.getByRole("option", { name: new RegExp("· " + title + "$") }).click();
      await expect(root).toContainText(title);
    };
    await expect(frame).toBeVisible({ timeout: 25000 });
    await chooseRoot("First parent");
    await pick("Hierarchy").click();
    const parent = frame.getByRole("button", { name: /· First parent ·/ });
    await expect(parent).toBeInViewport();
    await pick("Next step").click();
    const playback = frame.getByRole("slider", { name: "Plan preview" });
    await expect(playback).toHaveValue("1");
    await playback.press("End");
    await expect(playback).toHaveValue("3");
    await pick("Show all").click();
    await pick("Dependencies").click();
    await expect(parent).toHaveCount(0);
    await pick("Zoom in").click();
    await expect(pick("Pan using the minimap")).toBeVisible();
    await pick("Reset view").click();
    await frame.getByRole("textbox").fill("Milestone 9");
    const point = frame.getByRole("button", { name: /· Milestone 9 ·/ });
    await expect(point).toHaveAttribute("aria-pressed", "true");
    await expect(point).toBeInViewport();
    await page.getByRole("button", { name: "Task cards", exact: true }).click();
    await expect(page.getByRole("link", { name: "Review checklist", exact: true })).toBeVisible();
    await chooseRoot("Second parent");
    await page.getByRole("button", { name: "Graph", exact: true }).click();
    await expect(frame.getByRole("textbox")).toHaveValue("");
    await expect(frame.getByRole("button", { name: /· Design a test ·/ })).toBeVisible();
  } finally {
    await api.cleanup();
    await api.deleteWorkspace();
  }
});
