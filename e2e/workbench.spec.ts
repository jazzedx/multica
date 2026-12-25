import "./env";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test("personal queue includes manual work, separates idle tasks and updates on reassignment", async ({
  page,
}) => {
  const api = new TestApiClient();
  const run = "workbench-" + Date.now();
  const { user } = await api.login(run + "@localhost", "Bench owner");
  const workspace = await api.ensureWorkspace("Workbench QA", run);
  await api.markUserOnboarded();
  const db = new pg.Client(process.env.DATABASE_URL);
  await db.connect();
  try {
    const project = await api.createProject("Review queue");
    const rows = await api.seedTableIssues(
      Array.from({ length: 33 }, (_, i) => ({
        title: "Bench case " + (i + 1),
        status: i === 0 ? "in_review" : i === 1 ? "in_progress" : i === 32 ? "cancelled" : "todo",
      })),
    );
    await db.query(
      `UPDATE issue SET project_id=$1,
     assignee_type=CASE WHEN status IN ('in_review','in_progress') THEN 'member' END,
     assignee_id=CASE WHEN status IN ('in_review','in_progress') THEN $2::uuid END,
     updated_at=now()-interval '50 hours',last_activity_at=now()-interval '50 hours',created_at=now()-interval '52 hours'
     WHERE workspace_id=$3 AND id=ANY($4::uuid[])`,
      [project.id, user.id, workspace.id, rows.map((r) => r.id)],
    );
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    const btn = (name: string) => page.getByRole("button", { name, exact: true });
    const link = (name: string) => page.getByRole("link", { name, exact: true });
    await page.goto("/" + workspace.slug + "/boards");
    await expect(page.getByRole("heading", { name: "Agent collaboration analysis", exact: true })).toBeVisible({
      timeout: 20000,
    });
    await expect(link("All project tasks")).toBeVisible();
    await expect(btn("Bench case 1")).toBeVisible();
    await link("See my actions (2)").click();
    await expect(btn("My actions 2")).toHaveAttribute("aria-pressed", "true");
    await expect(btn("My reviews 1")).toBeVisible();
    await btn("Waiting over 24h 1").click();
    await expect(btn("Bench case 1")).toBeVisible();
    await expect(btn("Bench case 2")).toHaveCount(0);
    await btn("Inactive for 2d 1").click();
    await expect(btn("Bench case 2")).toBeVisible();
    await btn("Unassigned 30").click();
    await expect(btn("Bench case 22")).toBeVisible();
    await expect(btn("Bench case 32")).toHaveCount(0);
    await btn("Next page").click();
    await expect(btn("Bench case 32")).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search by task or ID" });
    await search.fill("Bench case 31");
    await expect(btn("Bench case 31")).toBeVisible();
    await expect(btn("Bench case 3")).toHaveCount(0);
    await search.fill("Bench case 33");
    await expect(page.getByText("No tasks match these filters")).toBeVisible();
    await search.clear();
    await btn("All open 32").click();
    await btn("People").click();
    await expect(btn("All open 2")).toBeVisible();
    await page.reload();
    await expect(btn("All open 2")).toHaveAttribute("aria-pressed", "true");
    await btn("Everyone").click();
    await btn("My actions 2").click();
    const live = await api.createIssue("Independent work", { status: "todo" });
    await expect(btn("Unassigned 31")).toBeVisible({ timeout: 12000 });
    await api.updateIssue(live.id, { assignee_type: "member", assignee_id: user.id });
    await expect(btn("My actions 3")).toBeVisible({ timeout: 12000 });
    await expect(btn("Independent work")).toBeVisible();
    await api.deleteIssue(live.id);
    await expect(btn("My actions 2")).toBeVisible({ timeout: 12000 });
    await btn("Bench case 1").click();
    await expect(page.getByRole("dialog")).toContainText("Bench case 1");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    const panel = page.getByRole("region", { name: "My actions" });
    await expect(panel).toBeVisible();
    expect(await panel.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  } finally {
    await db.end();
    await api.cleanup();
    await api.deleteWorkspace();
  }
});

test("a late claim cannot overwrite the member who already took the task", async ({ page }) => {
  const api = new TestApiClient();
  const teammate = new TestApiClient();
  const run = "take-" + Date.now();
  const { user } = await api.login(run + "@localhost", "Reviewer");
  const workspace = await api.ensureWorkspace("Take QA", run);
  await api.markUserOnboarded();
  try {
    const email = run + "-second@localhost";
    const { user: other } = await teammate.login(email, "Second reviewer");
    await api.addMemberByEmail(email);
    teammate.setWorkspaceSlug(workspace.slug);
    const first = await api.createIssue("First task", { status: "todo" });
    const second = await api.createIssue("Concurrent task", { status: "todo" });
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    const btn = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto("/" + workspace.slug + "/boards?view=workbench&scope=unassigned");
    await expect(btn("Unassigned 2")).toBeVisible({ timeout: 20000 });
    await btn("First task").click();
    await btn("Claim task").click();
    await expect(btn("Unassigned 1")).toBeVisible({ timeout: 12000 });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await api.getIssue(first.id)).toMatchObject({ assignee_id: user.id });
    await btn("Concurrent task").click();
    await expect(btn("Claim task")).toBeVisible();
    // Hold the first browser's in-flight edit until a real second member
    // commits the same assignment. Both writes go to the normal API.
    await page.route("**/api/issues/" + second.id, async (route) => {
      if (route.request().method() === "PUT") {
        await teammate.updateIssue(second.id, { assignee_type: "member", assignee_id: other.id });
      }
      await route.continue();
    });
    const late = page.waitForResponse(
      (res) => res.request().method() === "PUT" && res.url().endsWith("/api/issues/" + second.id),
    );
    await btn("Claim task").click();
    expect((await late).status()).toBe(409);
    expect(await api.getIssue(second.id)).toMatchObject({ assignee_type: "member", assignee_id: other.id });
    await expect(page.getByRole("dialog")).toContainText("Owner Second reviewer");
    await expect(btn("Claim task")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(btn("Unassigned 0")).toBeVisible({ timeout: 12000 });
  } finally {
    await api.cleanup();
    await api.deleteWorkspace();
  }
});

test("deadline warnings follow the viewer's midnight and exclude resolved tasks", async ({ page }) => {
  const api = new TestApiClient();
  const run = "risk-" + Date.now();
  const { user } = await api.login(run + "@localhost", "Duty reviewer");
  const workspace = await api.ensureWorkspace("Risk QA", run);
  await api.markUserOnboarded();
  const db = new pg.Client(process.env.DATABASE_URL);
  await db.connect();
  try {
    await db.query('UPDATE "user" SET timezone = $1 WHERE id=$2', ["Asia/Shanghai", user.id]);
    await api.createIssue("End of the month", { status: "in_progress", due_date: "2028-02-28" });
    await api.createIssue("Check leap day", { status: "todo", due_date: "2028-02-29" });
    await api.createIssue("Start next month", { status: "todo", due_date: "2028-03-01" });
    await api.createIssue("Archived item", { status: "done", due_date: "2028-02-25" });
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    await page.clock.install({ time: new Date("2028-02-28T15:59:30Z") });
    await page.goto("/" + workspace.slug + "/boards?view=workbench");
    const warning = page.getByRole("button", { name: /At risk 2 Overdue 0 Due today or tomorrow 2/ });
    await expect(warning).toBeVisible({ timeout: 20000 });
    await warning.click();
    const tasks = page.getByRole("region", { name: "At risk" });
    await expect(tasks.getByRole("listitem")).toHaveCount(2);
    await expect(tasks).not.toContainText("Archived item");
    await page.clock.fastForward(31000);
    await expect(
      page.getByRole("button", { name: /At risk 3 Overdue 1 Due today or tomorrow 2/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(tasks.getByRole("listitem")).toHaveCount(3);
    await expect(tasks).toContainText("Overdue · 2028-02-28");
    await expect(tasks).toContainText("Start next month");
    await page.reload();
    await expect(tasks.getByRole("listitem")).toHaveCount(3);
  } finally {
    await db.end();
    await api.cleanup();
    await api.deleteWorkspace();
  }
});
