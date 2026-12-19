import "./env";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test("workload comparison and export keep personal spend separate, recover after failure and fit narrow screens", async ({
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
    // The weekly report dialog was replaced by a Compare mode whose two panes
    // each load their own date range, plus an "Export data" action that saves
    // the board as rendered. Fail the first ranged read once the comparison
    // is armed, so the failure lands on a compare pane rather than on the
    // board's own deferred code-volume read (which also passes from/to). The
    // spec arms it only after that read has settled (see below).
    let fail = false;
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
    // The board reads in the viewer's own time zone and counts carried work.
    await expect(page.getByText(/^Cutoff .* · Asia\/Shanghai$/)).toBeVisible();
    // The trend panel draws its lines only once it measures a non-zero box, so a
    // collapsed height (flex-basis beating `height`) silently blanks the chart.
    const trendPlot = page.locator('[data-viz="trend"] .viz-trend-plot');
    if (await trendPlot.count()) {
      expect((await trendPlot.boundingBox())?.height ?? 0).toBeGreaterThan(150);
      await expect(trendPlot.locator("svg path").first()).toBeVisible();
    }
    const plot = page.locator('[data-viz="workload"]');
    const pick = (name: string) => plot.getByRole("button", { name, exact: true });
    // The headline value is a NumberFlow whose DOM text is a stack of rolling
    // digits ("0123456789"), so a text check would match any count. Pin the
    // value as assistive tech reads it, next to its label and hint.
    await expect(pick("Completed in period")).toMatchAriaSnapshot(
      '- button "Completed in period": Completed in period 2 1 created earlier',
    );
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

    // Personal spend: the cost section splits the total by member, and one
    // member's row never absorbs another member's spend.
    const costs = page.getByRole("table").filter({ has: page.getByRole("columnheader", { name: "Reported cost" }) });
    await button("Member").click();
    const ownerCost = costs.getByRole("row").filter({ hasText: "Billing owner" });
    const peerCost = costs.getByRole("row").filter({ hasText: "Report peer" });
    await expect(ownerCost).toContainText("$1.50");
    await expect(ownerCost).not.toContainText("$6.25");
    await expect(peerCost).toContainText("$6.25");
    await expect(peerCost).not.toContainText("$1.50");
    await button("Project costs").click();

    // Recovery: a compare pane whose read fails says so and recovers on retry.
    // Export stays disabled while the board's deferred code-volume read is
    // pending, so an enabled Export proves that ranged read has settled and
    // the armed failure can only hit a compare pane (the board's read stays
    // mounted, and cached, while compare mode is open).
    await expect(button("Export data")).toBeEnabled();
    await expect(page.getByText("No connected repository answered")).toHaveCount(0);
    fail = true;
    await button("Compare").click();
    const failure = page.getByRole("alert").filter({ hasText: "Failed to load comparison data" });
    const differences = page.getByText("Data differences", { exact: true });
    await expect(failure).toHaveCount(1);
    // While one side is missing nothing is compared: no differences are shown.
    await expect(differences).toHaveCount(0);
    await failure.getByRole("button", { name: "Try again" }).click();
    await expect(failure).toHaveCount(0);
    await expect(differences).toBeVisible();
    const baseline = page.locator('[data-compare-side="left"]');
    const compared = page.locator('[data-compare-side="right"]');
    await expect(baseline).toContainText("Asia/Shanghai");
    await expect(compared).toContainText("Asia/Shanghai");
    // Last week saw none of this week's usage or deliveries. Compare panes
    // carry no cost figures (cost is not a compare metric), so the old
    // "last week has no $7.75" check is expressed through tokens and the
    // completed count, the recovered data both panes actually show.
    await expect(button("Compare this week vs last week")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("row", { name: /^Tokens 0 260 \+260 / })).toBeVisible();
    await expect(page.getByRole("row", { name: /^Completed in period 0 2 \+2 / })).toBeVisible();
    // A range ending in the future is refused instead of being read.
    await compared.locator('input[type="date"]').last().fill("2099-01-01");
    const invalid = compared.getByRole("alert");
    await expect(invalid).toContainText("ending no later than today");
    await button("Compare this week vs last week").click();
    await expect(invalid).toHaveCount(0);
    await expect(page.getByRole("row", { name: /^Tokens 0 260 \+260 / })).toBeVisible();
    await button("Exit compare").click();
    await expect(page.getByText("$7.75", { exact: true }).first()).toBeVisible();

    // Narrow screen: the cost table fits and scopes the board to one project.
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
    await expect(page.getByRole("combobox", { name: "By project" })).toContainText("Reporting project");
    await expect(pick("Tokens")).toContainText("Reported cost $1.50");

    // The export saves the project-scoped board: only this project's spend,
    // no scripts, and it still fits a phone screen offline. The roster lists
    // every member (Report peer as an all-zero row), so the peer's name may
    // appear; the peer's spend must not.
    const file = page.waitForEvent("download");
    await button("Export data").click();
    const html = await readFile(await (await file).path(), "utf8");
    for (const value of ["$1.50", "Billing owner", "Asia/Shanghai", "1 created earlier", "Reporting project"])
      expect(html).toContain(value);
    for (const value of ["$6.25", "$7.75", "<script"]) expect(html).not.toContain(value);
    const offline = await context.newPage();
    await offline.setViewportSize({ width: 390, height: 844 });
    await offline.setContent(html);
    expect(await offline.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    // Within the project scope the peer has no activity: their roster row in
    // the file carries no spend and no non-zero figure.
    const peerRow = offline.getByRole("row").filter({ hasText: "Report peer" });
    await expect(peerRow).toHaveCount(1);
    await expect(peerRow).not.toContainText("$");
    await expect(peerRow).toHaveText(/^\s*Report peer\s*Score 0 · total 0[\s0—–-]*$/);
    await offline.close();
  } finally {
    await db.end();
    await api.cleanup();
    await api.deleteWorkspace();
  }
});
