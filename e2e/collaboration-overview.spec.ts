import "./env";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { API_BASE, TestApiClient } from "./fixtures";

test("the run graph opens the selected squad and never silently switches to another squad", async ({
  page,
  request,
}) => {
  const api = new TestApiClient();
  const key = "roundtable-" + Date.now();
  const email = key + "@localhost";
  await api.login(email, "Team owner");
  const ws = await api.ensureWorkspace("Team workspace", key);
  await api.markUserOnboarded();
  const db = new pg.Client(process.env.DATABASE_URL);
  await db.connect();
  try {
    const runtime = await api.seedRuntime("Test machine");
    const leader = await db.query<{ id: string }>(
      `INSERT INTO agent (workspace_id, name, description, runtime_mode, runtime_config,
                          runtime_id, visibility, permission_mode, max_concurrent_tasks, owner_id)
       SELECT $1, 'Test leader', '', 'local', '{}', $2, 'private', 'private', 1, id
       FROM "user" WHERE email = $3 RETURNING id`,
      [ws.id, runtime, email],
    );
    const createSquad = async (name: string) => {
      const response = await request.post(API_BASE + "/api/squads", {
        headers: { Authorization: "Bearer " + api.getToken(), "X-Workspace-ID": ws.id },
        data: { name, leader_id: leader.rows[0]!.id },
      });
      expect(response.status()).toBe(201);
      const result: { id: string } = await response.json();
      return result.id;
    };
    await createSquad("First team");
    const target = await createSquad("Inspection team");
    await page.addInitScript((token) => {
      if (window.top !== window) return;
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    await page.goto("/" + ws.slug + "/squads/" + target);
    await page.getByRole("link", { name: "Run graph", exact: true }).click();
    const path = "/" + ws.slug + "/overview?board=squads&squad=";
    await expect(page).toHaveURL((url) => url.pathname + url.search === path + target);
    const frame = page.locator('iframe[title="Squad activity"]');
    const panel = page.locator('[data-viz="squads"]');
    const chosen = panel.getByRole("button", { name: "Inspection team", exact: true });
    await expect(chosen).toHaveAttribute("aria-pressed", "true");
    await expect(panel.getByRole("button", { name: "Test leader", exact: true })).toBeVisible();
    await expect(panel.getByRole("slider")).toHaveCount(0);
    await expect(frame).toHaveCount(0);
    await page.getByRole("button", { name: "Detailed replay", exact: true }).click();
    await expect(frame.contentFrame().locator("#pick b").first()).toHaveText("Inspection team");
    await page.goto(path + "00000000-0000-4000-8000-000000000000");
    await expect(page.getByText("This squad is unavailable or you do not have access.")).toBeVisible();
    await expect(frame).toHaveCount(0);
  } finally {
    await db.end();
    await api.cleanup();
    await api.deleteWorkspace();
  }
});

test("collaboration diagrams stay with the viewer, page beyond 100 issues and handle empty workspaces", async ({
  page,
  request,
}) => {
  const first = new TestApiClient(),
    second = new TestApiClient();
  const key = "maps-" + Date.now();
  const email = key + "@localhost";
  await first.login(email, "One member");
  const a = await first.ensureWorkspace("Alpha", key);
  await first.markUserOnboarded();
  await second.login(key + "-b@localhost", "Another member");
  const b = await second.ensureWorkspace("Beta", key + "-b");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.addInitScript((token) => {
      if (window.top !== window) return;
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, first.getToken());
    const boardPath = "/" + a.slug + "/overview?board=tasks";
    const graph = "/boards/task-river?ws=" + a.id;
    const login = { Authorization: "Bearer " + first.getToken() };
    await page.goto(boardPath);
    await expect(page.getByText("No activity to show in this view yet.", { exact: true })).toBeVisible({
      timeout: 15000,
    });
    const [issues, other] = await Promise.all([
      first.seedTableIssues(Array.from({ length: 101 }, (_, i) => ({ title: "Alpha item " + i }))),
      second.seedTableIssues([{ title: "Beta item" }]),
    ]);
    expect(issues[0]!.number).toBe(other[0]!.number);
    const frame = page.locator('iframe[title="Task timeline"]');
    const contents = frame.contentFrame();
    const snapshot = async () =>
      JSON.parse((await contents.locator("#snapshot").textContent())!).issues as {
        key: string;
        n: number;
        title: string;
      }[];
    let offline = true;
    await page.route("**/boards/task-river?**", async (route) => {
      if (offline) {
        return route.fulfill({ status: 503, body: "unavailable" });
      }
      await route.continue();
    });
    await page.reload();
    const alert = page.getByRole("alert").filter({ hasText: "Could not load collaboration activity" });
    await expect(alert).toBeVisible();
    await expect(frame).toHaveCount(0);
    offline = false;
    await alert.getByRole("button", { name: "Try again" }).click();
    const timeline = page.locator('[data-viz="tasks"]');
    const search = timeline.getByRole("textbox", { name: "Search ID or title" });
    const openDetail = page.getByRole("button", { name: "Detailed replay", exact: true });
    await expect(search).toBeVisible();
    await expect(frame).toHaveCount(0);
    await search.fill("Alpha item 100");
    const item = timeline.getByRole("button", { name: / · Alpha item 100$/ });
    await expect(item).toBeVisible();
    await item.click();
    await timeline.getByRole("button", { name: "Expand task" }).click();
    await expect(timeline.getByRole("button", { name: "Back to timeline" })).toBeVisible();
    await timeline.getByRole("button", { name: "Back to timeline" }).click();
    await expect(search).toHaveValue("Alpha item 100");
    await openDetail.click();
    await expect(contents.locator("#tstage")).toBeVisible({ timeout: 20000 });
    const rows = await snapshot();
    expect(rows).toHaveLength(101);
    expect(rows.map((x) => x.title)).toContain("Alpha item 100");
    expect(rows.map((x) => x.title)).not.toContain("Beta item");
    const membership = await second.addMemberByEmail(email);
    await page.getByRole("button", { name: "All workspaces", exact: true }).click();
    await expect
      .poll(async () => (await snapshot()).some((x) => x.title === "Beta item"), { timeout: 15000 })
      .toBe(true);
    const all = await snapshot();
    expect(new Set(all.map((x) => x.n)).size).toEqual(102);
    expect(all.find((x) => x.title === "Alpha item 0")?.n).not.toBe(
      all.find((x) => x.title === "Beta item")?.n,
    );
    await page.getByRole("button", { name: "Interactive map", exact: true }).click();
    await search.fill("Beta item");
    await timeline.getByRole("button", { name: / · Beta item$/ }).click();
    await expect(timeline.getByRole("link", { name: /Beta item/ }).first()).toHaveAttribute(
      "href",
      new RegExp("^/" + b.slug + "/"),
    );
    await second.removeMember(membership);
    await page.reload();
    await search.fill("Beta item");
    await expect(timeline.getByText("No matching tasks")).toBeVisible();
    await expect(timeline.getByText("Beta item")).toHaveCount(0);
    await openDetail.click();
    await expect(contents.locator("#tstage")).toBeVisible({ timeout: 20000 });
    expect((await snapshot()).map((x) => x.title)).not.toContain("Beta item");
    for (const slug of ["agent-relations", "squad-roundtable", "task-river"]) {
      for (const suffix of ["", ".html"]) {
        const response = await request.get("/boards/" + slug + suffix + "?ws=" + a.id);
        expect(response.status()).toBe(401);
        expect(await response.text()).not.toContain("snapshot");
        const data = await request.get("/boards/" + slug + suffix + "?ws=" + a.id + "&format=graph");
        expect(data.status()).toBe(401);
        expect(await data.text()).not.toContain("Alpha item");
      }
    }
    const privateGraph = await request.get(graph + "&format=graph", { headers: login });
    expect(privateGraph.status()).toBe(200);
    expect(privateGraph.headers()["cache-control"]).toContain("no-store");
    const payload = await privateGraph.text();
    expect(payload).toContain("Alpha item 100");
    expect(payload).not.toContain("Beta item");
    expect(payload.includes(first.getToken()!)).toBe(false);
    const noAccess = await request.get("/boards/task-river?ws=" + b.id, { headers: login });
    expect(noAccess.ok()).toBe(false);
    expect(await noAccess.text()).not.toContain("Beta item");
    const cookieView = await request.get(graph, { headers: { Cookie: "multica_auth=" + first.getToken() } });
    expect(cookieView.status()).toBe(200);
    expect(cookieView.headers()["cache-control"]).toContain("no-store");
    const html = await cookieView.text();
    expect(html).toContain("Alpha item 100");
    expect(html).not.toContain("Beta item");
    expect(html.includes(first.getToken()!)).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    for (const user of [first, second]) {
      await user.cleanup();
      await user.deleteWorkspace();
    }
  }
});
