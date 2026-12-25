import "./env";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

// The delivery counters (all projects / my reviews / overdue / blocked) are the
// options of the "Filter projects" select, each labelled "<name> · <count>".
function focusFilter(page: Page) {
  return page.getByRole("combobox", { name: "Filter projects" });
}

// Opens the select (again, if a click landed before the page settled and the
// list stayed closed) until the counter option reads `name`.
async function expectFocusOption(page: Page, name: string, timeout = 5000) {
  await expect(focusFilter(page)).toBeVisible({ timeout });
  await expect(async () => {
    if (!(await page.getByRole("listbox").isVisible())) await focusFilter(page).click();
    await expect(page.getByRole("option", { name, exact: true })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout });
}

test("delivery shows every task, refreshes open details and never rates a cancelled task as completed", async ({
  page,
}) => {
  const api = new TestApiClient();
  const run = "delivery-" + Date.now();
  const { user } = await api.login(run + "@localhost", "Delivery reviewer");
  const workspace = await api.ensureWorkspace("Delivery QA", run);
  await api.markUserOnboarded();
  const db = new pg.Client(process.env.DATABASE_URL);
  await db.connect();
  try {
    const project = await api.createProject("Imports", { status: "in_progress" });
    const rows = await api.seedTableIssues(
      Array.from({ length: 55 }, (_, index) => ({
        title: "Import case " + (index + 1),
        status: index === 0 ? "cancelled" : index === 1 ? "done" : index === 2 ? "in_review" : "todo",
      })),
    );
    await db.query(
      `UPDATE issue SET project_id=$1, requester_user_id=$2, updated_at=now() - number * interval '1 minute'
       WHERE workspace_id=$3 AND id = ANY($4::uuid[])`,
      [project.id, user.id, workspace.id, rows.map((row) => row.id)],
    );
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    await page.goto("/" + workspace.slug + "/boards?view=delivery");
    await expectFocusOption(page, "My reviews · 1", 20000);
    await page.getByRole("option", { name: "My reviews · 1", exact: true }).click();
    await expect(focusFilter(page)).toContainText("My reviews · 1");
    await expect(page.getByText("1/54 done", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Tasks for Imports" }).click();
    const tasks = page.getByRole("region", { name: "The project's tasks" });
    await expect(tasks.getByText("Showing 50 of 55 tasks")).toBeVisible();
    await expect(tasks.getByText("Import case 55", { exact: true })).toHaveCount(0);
    const search = tasks.getByRole("searchbox", { name: "Find a task by title or number" });
    await search.fill("Import case 55");
    await expect(tasks.getByText("Showing 1 of 1 tasks")).toBeVisible();
    await expect(tasks.getByText("Import case 55", { exact: true })).toBeVisible();
    await search.fill("absent task");
    await expect(tasks.getByText("No matching tasks in this project")).toBeVisible();
    await search.clear();
    await tasks.getByRole("button", { name: "Load more" }).click();
    await expect(tasks.getByText("Showing 55 of 55 tasks")).toBeVisible();
    await expect(tasks.getByRole("listitem")).toHaveCount(55);
    await expect(tasks.getByRole("button", { name: /Import case 1\b/ })).toContainText(/cancelled/i);
    // A finished task reads as finished; a cancelled one has no progress to
    // report, so it must never be drawn as complete.
    await expect(tasks.getByRole("button", { name: /Import case 2\b/ })).toContainText("100%");
    await expect(tasks.getByRole("button", { name: /Import case 1\b/ })).not.toContainText("%");
    await expect(tasks.getByRole("button", { name: /Import case 2\b/ })).toContainText(/done/i);

    // A write outside the event stream exercises the header refresh, including page two.
    await db.query("UPDATE issue SET title = 'Renamed last task' WHERE id = $1 AND workspace_id=$2", [
      rows.find((row) => row.title === "Import case 55")!.id,
      workspace.id,
    ]);
    await page.getByRole("button", { name: /Refreshes delivery data/ }).click();
    await expect(tasks.getByText("Renamed last task")).toBeVisible();
    const live = await api.createIssue("New live task", { status: "todo", project_id: project.id });
    await expect(tasks.getByText("Showing 56 of 56 tasks")).toBeVisible({ timeout: 12000 });
    await expect(tasks.getByRole("button", { name: /New live task/ })).toBeVisible();
    await expect(page.getByText("1/55 done", { exact: true })).toBeVisible();

    const other = await api.createProject("Other work");
    await api.updateIssue(live.id, { project_id: other.id });
    await expect(tasks.getByText("Showing 55 of 55 tasks")).toBeVisible();
    await expect(tasks.getByRole("button", { name: /New live task/ })).toHaveCount(0);
    await api.updateIssue(live.id, { project_id: project.id });
    await expect(tasks.getByText("Showing 56 of 56 tasks")).toBeVisible();
    await api.deleteIssue(live.id);
    await expect(tasks.getByText("Showing 55 of 55 tasks")).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    // The delivery table section, titled "Project delivery" since the board was renamed.
    const board = page.getByRole("region", { name: "Project delivery", exact: true });
    await expect(board).toBeVisible();
    expect(await board.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(
      1,
    );
  } finally {
    await db.end();
    await api.cleanup();
    await api.deleteWorkspace();
  }
});

test("overdue labels and counters advance together at the viewer's midnight", async ({ page }) => {
  const api = new TestApiClient();
  const run = "midnight-" + Date.now();
  const { user } = await api.login(run + "@localhost", "Night reviewer");
  const workspace = await api.ensureWorkspace("Midnight QA", run);
  await api.markUserOnboarded();
  const db = new pg.Client(process.env.DATABASE_URL);
  await db.connect();
  try {
    await db.query('UPDATE "user" SET timezone = $1 WHERE id=$2', ["Asia/Shanghai", user.id]);
    const project = await api.createProject("Closing tonight", {
      due_date: "2026-12-15",
      status: "in_progress",
    });
    await api.createIssue("Check file", { project_id: project.id });
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    await page.clock.install({ time: new Date("2026-12-15T15:59:30Z") });
    await page.goto("/" + workspace.slug + "/boards?view=delivery");
    await expectFocusOption(page, "Overdue · 0", 20000);
    await page.keyboard.press("Escape");
    await expect(page.getByText("Due today", { exact: true })).toBeVisible();
    await page.clock.fastForward(31000);
    await expect(page.getByText("Due today", { exact: true })).toHaveCount(0);
    await expectFocusOption(page, "Overdue · 1");
    await page.keyboard.press("Escape");
    await expect(page.getByText(/1 day[s]? late/)).toBeVisible();
    await page.getByRole("button", { name: /Refreshes delivery data/ }).click();
    await expectFocusOption(page, "Overdue · 1");
  } finally {
    await db.end();
    await api.cleanup();
    await api.deleteWorkspace();
  }
});
