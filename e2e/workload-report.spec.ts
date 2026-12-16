import "./env";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test("weekly reports keep personal spend separate, recover after failure and fit narrow screens", async ({
  page,
  context,
}) => {
  const api = new TestApiClient();
  const other = new TestApiClient();
  const key = "weekly-" + Date.now();
  const { user } = await api.login(key + "@localhost", "Billing owner");
  const ws = await api.ensureWorkspace("Weekly QA", key);
  await api.markUserOnboarded();
  const db = new pg.Client(process.env.DATABASE_URL);
  await db.connect();
  try {
    const email = key + "-peer@localhost";
    const peer = await other.login(email, "Report peer");
    await api.addMemberByEmail(email);
    const project = await api.createProject("Reporting project");
    const issues = await api.seedTableIssues([
      { title: "A carried delivery", status: "done" },
      { title: "New work", status: "done" },
    ]);
    await db.query(`UPDATE "user" SET timezone='Asia/Shanghai' WHERE id=$1`, [user.id]);
    await db.query(
      `UPDATE issue SET project_id=$1, requester_user_id=$2, created_at=now()-interval '14 days' WHERE id=$3`,
      [project.id, user.id, issues[0]!.id],
    );
    await db.query(`UPDATE issue SET requester_user_id=$1 WHERE id=$2`, [peer.user.id, issues[1]!.id]);
    await db.query(
      `INSERT INTO activity_log (workspace_id,issue_id,action,details)
      VALUES ($1,$2,'status_changed','{"from":"in_progress","to":"done"}')`,
      [ws.id, issues[0]!.id],
    );
    const runtime = (
      await db.query(
        `INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,owner_id)
      VALUES($1,'Usage test','local','test','offline',$2) RETURNING id`,
        [ws.id, user.id],
      )
    ).rows[0];
    const agent = (
      await db.query(
        `INSERT INTO agent(workspace_id,name,runtime_mode,runtime_id,owner_id)
      VALUES($1,'Report test','local',$2,$3) RETURNING id`,
        [ws.id, runtime.id, user.id],
      )
    ).rows[0];
    for (const [i, issue] of issues.entries()) {
      const run = (
        await db.query(
          `INSERT INTO agent_task_queue(agent_id,runtime_id,issue_id,status,started_at,completed_at)
        VALUES ($1,$2,$3,$4,now(),now()) RETURNING id`,
          [agent.id, runtime.id, issue.id, i ? "failed" : "completed"],
        )
      ).rows[0];
      await db.query(
        `INSERT INTO task_usage(task_id,provider,model,input_tokens,cost_usd_ticks)
        VALUES ($1,'test','priced',110,$2), ($1,'test','unpriced',20,NULL)`,
        [run.id, i ? 62_500_000_000 : 15_000_000_000],
      );
    }
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    const download = button("Generate & download");
    let fail = true;
    await page.route("**/api/dashboard/workload?**", async (route) => {
      const p = new URL(route.request().url()).searchParams;
      if (p.has("from") && fail) {
        fail = false;
        return route.fulfill({ status: 503, json: { error: "busy" } });
      }
      return route.continue();
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/" + ws.slug + "/overview?board=workload");
    await expect(page.getByText("$7.75", { exact: true })).toBeVisible({ timeout: 20000 });
    const contributors = page.getByText("Contributors", { exact: true });
    const completed = page.getByText("Completed in period", { exact: true }).first();
    const fy = await contributors.boundingBox();
    const cy = await completed.boundingBox();
    expect(fy?.y).toBe(cy?.y);
    await expect(page.getByText("Reported cost", { exact: true }).first()).toBeVisible();
    // The trend panel draws its lines only once it measures a non-zero box, so a
    // collapsed height (flex-basis beating `height`) silently blanks the chart.
    const trendPlot = page.locator('[data-viz="trend"] .viz-trend-plot');
    if (await trendPlot.count()) {
      expect((await trendPlot.boundingBox())?.height ?? 0).toBeGreaterThan(150);
      await expect(trendPlot.locator("svg path").first()).toBeVisible();
    }
    const plot = page.locator('[data-viz="workload"]');
    const pick = (name: string) => plot.getByRole("button", { name, exact: true });
    await pick("Completed in period").click();
    const lane = plot.getByRole("button", { name: /^Billing owner · Completed in period 1$/ });
    await lane.press("Enter");
    await expect(lane).toHaveAttribute("aria-pressed", "true");
    await pick("Tokens").click();
    await expect(pick("Tokens")).toHaveAttribute("aria-pressed", "true");
    await pick("Show details").click();
    await expect(page.getByRole("row").filter({ hasText: "Billing owner" }).last()).toBeFocused();
    await pick("Clear selection").click();
    await expect(pick("Show details")).toHaveCount(0);
    await button("Weekly report").click();
    await expect(dialog.getByRole("alert")).toContainText("Could not generate");
    await expect(download).toBeDisabled();
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(download).toBeEnabled();
    await expect(dialog).toContainText("Asia/Shanghai");
    await expect(dialog).toContainText("Completed in period 2 · 1 created earlier");
    await expect(dialog).toContainText("$7.75");
    await button("Last week").click();
    await expect(download).toBeEnabled();
    await expect(dialog).not.toContainText("$7.75");
    await dialog.locator('input[type="date"]').last().fill("2099-01-01");
    await expect(download).toBeDisabled();
    await button("Week to date").click();
    await expect(download).toBeEnabled();
    await dialog.getByRole("combobox").selectOption({ label: "Billing owner" });
    await expect(dialog).toContainText("$1.50");
    const file = page.waitForEvent("download");
    await download.click();
    const html = await readFile(await (await file).path(), "utf8");
    for (const value of ["$1.50", "Billing owner", "Asia/Shanghai", "1 created earlier"])
      expect(html).toContain(value);
    for (const value of ["Report peer", "$6.25", "$7.75", "Reporting project", "<script"])
      expect(html).not.toContain(value);
    const offline = await context.newPage();
    await offline.setViewportSize({ width: 390, height: 844 });
    await offline.setContent(html);
    expect(await offline.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await offline.close();
    await page.setViewportSize({ width: 390, height: 844 });
    const projectButton = button("Reporting project");
    await expect(projectButton).toBeVisible();
    expect(
      await projectButton.evaluate((el) => {
        const table = el.closest("table")!;
        return table.scrollWidth <= table.parentElement!.clientWidth;
      }),
    ).toBe(true);
    await projectButton.click();
    await expect(page.getByText("$7.75", { exact: true })).toHaveCount(0);
    await button("Weekly report").click();
    await expect(dialog).toContainText("Reporting project");
    await expect(dialog).toContainText("$1.50");
    await expect(dialog).not.toContainText("$7.75");
  } finally {
    await db.end();
    await api.cleanup();
    await api.deleteWorkspace();
  }
});
