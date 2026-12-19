import "./env";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test("usage loads projects on demand, isolates a missing result and drills into later pages", async ({
  page,
}) => {
  const api = new TestApiClient();
  const key = "usage-" + Date.now();
  const { user } = await api.login(key + "@localhost", "Usage owner");
  const ws = await api.ensureWorkspace("Usage QA", key);
  await api.markUserOnboarded();
  const db = new pg.Client(process.env.DATABASE_URL);
  await db.connect();
  try {
    const project = await api.createProject("Quarterly review");
    const other = await api.createProject("Other available project");
    const issues = await api.seedTableIssues(
      Array.from({ length: 21 }, (_, i) => ({ title: "Quarterly item " + i })),
    );
    await db.query("UPDATE \"user\" SET timezone='UTC' WHERE id=$1", [user.id]);
    await db.query("UPDATE issue SET project_id=$1 WHERE id=ANY($2::uuid[])", [
      project.id,
      issues.map((i) => i.id),
    ]);
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const issuePages: URLSearchParams[] = [];
    const dailyProjects: string[] = [];
    const dailyTiming: URLSearchParams[] = [];
    await page.route("**/api/dashboard/runtime/daily?**", async (route) => {
      dailyTiming.push(new URL(route.request().url()).searchParams);
      return route.fulfill({
        json: [
          {
            date: new Date().toISOString().slice(0, 10),
            total_seconds: 27,
            task_count: 3,
            failed_count: 0,
            cancelled_count: 0,
          },
        ],
      });
    });
    let fail = true;
    page.on("request", (req) => {
      const url = new URL(req.url());
      if (url.pathname === "/api/issues") issuePages.push(url.searchParams);
    });
    await page.route("**/api/dashboard/usage/daily?**", async (route) => {
      const query = new URL(route.request().url()).searchParams;
      const projectId = query.get("project_id");
      if (projectId) {
        dailyProjects.push(projectId);
        if (projectId === project.id && fail) return route.fulfill({ status: 503, json: { error: "busy" } });
        return route.continue();
      }
      const date = new Date().toISOString().slice(0, 10);
      const row = {
        date,
        provider: "test",
        model: "unknown",
        input_tokens: 100,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        cost_usd_ticks: 0,
        uncosted_input_tokens: 100,
        task_count: 1,
      };
      return route.fulfill({
        json: [
          row,
          { ...row, model: "paid", cost_usd_ticks: 12500000000, uncosted_input_tokens: 0 },
          { ...row, date: "2000-01-01", cost_usd_ticks: 40000000000, uncosted_input_tokens: 0 },
        ],
      });
    });
    await page.goto("/" + ws.slug + "/overview?board=usage");
    await expect(page.getByText("$1.25", { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(page.getByText("Unpriced usage excluded", { exact: true })).toBeVisible();
    const plot = page.locator('[data-viz="usage"]');
    const trend = plot.getByRole("slider");
    expect(dailyTiming).toHaveLength(0);
    await trend.press("End");
    await expect(trend).toHaveAttribute("aria-valuenow", "30");
    await expect(plot.getByText("9.0s", { exact: true })).toBeVisible();
    await trend.press("ArrowLeft");
    await expect(trend).toHaveAttribute("aria-valuetext", /No usage reported/);
    await expect(plot.getByText("$1.25", { exact: true })).toHaveCount(0);
    await trend.press("Shift+End");
    await expect(plot.getByText("$1.25", { exact: true })).toBeVisible();
    await button("Bars").click();
    await expect(button("Bars")).toHaveAttribute("aria-pressed", "true");
    await button("Input").click();
    await expect(trend).toHaveAccessibleName("Input");
    await trend.press("Escape");
    await expect(button("Clear selection")).toHaveCount(0);
    await button("Full screen").click();
    await expect(button("Exit full screen")).toBeVisible();
    await expect(trend).toHaveAccessibleName("Input");
    await button("Exit full screen").click();
    await expect(button("Full screen")).toBeVisible();
    // The canvas follows the (light) app theme; the toggle overrides it for this panel.
    await expect(plot).toHaveAttribute("data-palette", "day");
    await button("Dark canvas").click();
    await expect(plot).toHaveAttribute("data-palette", "night");
    await button("Light canvas").click();
    await expect(plot).toHaveAttribute("data-palette", "day");
    expect(dailyTiming.map((q) => [q.get("days"), q.get("tz")])).toEqual([["30", "UTC"]]);
    expect(dailyProjects).toHaveLength(0);
    expect(issuePages.filter((q) => q.get("limit") === "100" && q.has("workspace_id"))).toHaveLength(0);
    await button("By project").click();
    const warning = page.getByRole("alert").filter({ hasText: "Usage is unavailable" });
    await expect(warning).toBeVisible({ timeout: 15000 });
    await expect(button(other.title)).toBeVisible();
    await expect(button(project.title)).toHaveCount(0);
    const loaded = dailyProjects.filter((id) => id === other.id).length;
    fail = false;
    await warning.getByRole("button", { name: "Try again" }).click();
    await expect(warning).toHaveCount(0);
    await button(project.title).press("Enter");
    expect(dailyProjects.filter((id) => id === other.id)).toHaveLength(loaded);
    await expect(page.getByText("1 / 2", { exact: true })).toBeVisible();
    await button("Next page").click();
    await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();
    await expect(button("Next page")).toBeDisabled();
    await expect(page.getByRole("button").filter({ hasText: "Quarterly item" })).toHaveCount(1);
    const pages = issuePages.filter((q) => q.get("project_id") === project.id);
    expect(pages.map((q) => q.get("offset") ?? "0")).toEqual(["0", "20"]);
    expect(pages.every((q) => q.get("limit") === "20")).toBe(true);
    await page.getByRole("button").filter({ hasText: "Quarterly item" }).click();
    await expect(button("Split by role")).toBeVisible();
    await expect(page.getByText("Price unavailable", { exact: true })).toBeVisible();
    await button("Back to project").click();
    await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();
  } finally {
    await db.end();
    await api.cleanup();
    await api.deleteWorkspace();
  }
});
