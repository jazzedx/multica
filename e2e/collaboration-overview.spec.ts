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
    const panel = page.locator('[data-viz="squads"]');
    const chosen = panel.getByRole("button", { name: "Inspection team", exact: true });
    await expect(chosen).toHaveAttribute("aria-pressed", "true");
    await expect(panel.getByRole("button", { name: "Test leader", exact: true })).toBeVisible();
    await expect(panel.getByRole("slider")).toHaveCount(0);
    const login = { Authorization: "Bearer " + api.getToken() };
    // The squad is chosen on the client: the graph is the same for any squad.
    const selected = await request.get("/boards/squad-roundtable?ws=" + ws.id + "&format=graph", {
      headers: login,
    });
    expect(selected.status()).toBe(200);
    const { teams }: { teams: { id: string }[] } = await selected.json();
    expect(teams.map((team) => team.id)).toContain(target);
    const unknown = "00000000-0000-4000-8000-000000000000";
    expect(teams.map((team) => team.id)).not.toContain(unknown);
    // Picking another squad rewrites ?squad= in place.
    await panel.getByRole("button", { name: "First team", exact: true }).click();
    await expect(panel.getByRole("button", { name: "First team", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page).not.toHaveURL((url) => url.search.includes(target));
    await page.goto(path + unknown);
    await expect(page.getByText("This squad is unavailable or you do not have access.")).toBeVisible();
    await expect(panel).toHaveCount(0);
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
    // The graph JSON is what every board draws; read it directly for checks
    // that would need hundreds of rows on screen.
    const graphTasks = async (query: string) => {
      const response = await request.get("/boards/task-river?" + query + "&format=graph", { headers: login });
      expect(response.status()).toBe(200);
      return ((await response.json()) as { tasks: { title: string; workspace?: string }[] }).tasks;
    };
    await page.goto(boardPath);
    await expect(page.getByText("No activity to show in this view yet.", { exact: true })).toBeVisible({
      timeout: 15000,
    });
    const [issues, other] = await Promise.all([
      first.seedTableIssues(Array.from({ length: 101 }, (_, i) => ({ title: "Alpha item " + i }))),
      second.seedTableIssues([{ title: "Beta item" }]),
    ]);
    expect(issues[0]!.number).toBe(other[0]!.number);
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
    offline = false;
    await alert.getByRole("button", { name: "Try again" }).click();
    const timeline = page.locator('[data-viz="tasks"]');
    const search = timeline.getByRole("textbox", { name: "Search ID or title" });
    await expect(search).toBeVisible();
    await search.fill("Alpha item 100");
    const item = timeline.getByRole("button", { name: / · Alpha item 100$/ });
    await expect(item).toBeVisible();
    await item.click();
    await timeline.getByRole("button", { name: "Expand task" }).click();
    await expect(timeline.getByRole("button", { name: "Back to timeline" })).toBeVisible();
    await timeline.getByRole("button", { name: "Back to timeline" }).click();
    await expect(search).toHaveValue("Alpha item 100");
    const rows = await graphTasks("ws=" + a.id);
    expect(rows).toHaveLength(101);
    expect(rows.map((x) => x.title)).toContain("Alpha item 100");
    expect(rows.map((x) => x.title)).not.toContain("Beta item");
    const membership = await second.addMemberByEmail(email);
    await page.getByRole("button", { name: "All workspaces", exact: true }).click();
    await expect
      .poll(async () => (await graphTasks("scope=global")).some((x) => x.title === "Beta item"), {
        timeout: 15000,
      })
      .toBe(true);
    // Equal issue numbers in two workspaces stay two tasks, each with its own workspace.
    const all = await graphTasks("scope=global");
    expect(all).toHaveLength(102);
    expect(all.find((x) => x.title === "Alpha item 0")?.workspace).toBe(a.id);
    expect(all.find((x) => x.title === "Beta item")?.workspace).toBe(b.id);
    await search.fill("Beta item");
    await timeline.getByRole("button", { name: / · Beta item$/ }).click({ timeout: 15000 });
    await expect(timeline.getByRole("link", { name: /Beta item/ }).first()).toHaveAttribute(
      "href",
      new RegExp("^/" + b.slug + "/"),
    );
    await second.removeMember(membership);
    await page.reload();
    await search.fill("Beta item");
    await expect(timeline.getByText("No matching tasks")).toBeVisible();
    await expect(timeline.getByText("Beta item")).toHaveCount(0);
    expect((await graphTasks("scope=global")).map((x) => x.title)).not.toContain("Beta item");
    for (const slug of ["agent-relations", "squad-roundtable", "task-river"]) {
      for (const format of ["", "&format=graph"]) {
        const response = await request.get("/boards/" + slug + "?ws=" + a.id + format);
        expect(response.status()).toBe(401);
        expect(await response.text()).not.toContain("Alpha item");
      }
      // The retired HTML documents are gone, even for a signed-in viewer.
      const retired = await request.get("/boards/" + slug + ".html?ws=" + a.id, { headers: login });
      expect(retired.status()).toBe(404);
      expect(await retired.text()).not.toContain("Alpha item");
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
    // Without format=graph the route answers with the same graph JSON.
    const cookieView = await request.get(graph, { headers: { Cookie: "multica_auth=" + first.getToken() } });
    expect(cookieView.status()).toBe(200);
    expect(cookieView.headers()["cache-control"]).toContain("no-store");
    expect(cookieView.headers()["content-type"]).toContain("application/json");
    const body = await cookieView.text();
    expect(body).toContain("Alpha item 100");
    expect(body).not.toContain("Beta item");
    expect(body.includes(first.getToken()!)).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    for (const user of [first, second]) {
      await user.cleanup();
      await user.deleteWorkspace();
    }
  }
});
