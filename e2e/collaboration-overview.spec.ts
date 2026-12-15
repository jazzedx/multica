import "./env";
import { expect, test } from "@playwright/test";
import { TestApiClient } from "./fixtures";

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
    const frame = page.locator('iframe[title="Task view"]');
    const contents = frame.contentFrame();
    const snapshot = async () =>
      JSON.parse((await contents.locator("#snapshot").textContent())!).issues as {
        key: string;
        n: number;
        title: string;
      }[];
    let breakOnce = true;
    await page.route("**/boards/task-river?**", async (route) => {
      if (breakOnce) {
        breakOnce = false;
        return route.fulfill({ status: 503, body: "unavailable" });
      }
      await route.continue();
    });
    await page.reload();
    const alert = page.getByRole("alert").filter({ hasText: "Could not load collaboration activity" });
    await expect(alert).toBeVisible();
    await expect(frame).toHaveCount(0);
    await alert.getByRole("button", { name: "Try again" }).click();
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
    await second.removeMember(membership);
    await page.reload();
    await expect(contents.locator("#tstage")).toBeVisible({ timeout: 20000 });
    expect((await snapshot()).map((x) => x.title)).not.toContain("Beta item");
    for (const slug of ["agent-relations", "squad-roundtable", "task-river"]) {
      for (const suffix of ["", ".html"]) {
        const response = await request.get("/boards/" + slug + suffix + "?ws=" + a.id);
        expect(response.status()).toBe(401);
        expect(await response.text()).not.toContain("snapshot");
      }
    }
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
