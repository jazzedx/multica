import "./env";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

test("ops uses stored readings, retries only one failure, and picks up later changes", async ({ page }) => {
  const api = new TestApiClient();
  const key = "ops-" + Date.now();
  await api.login(key + "@localhost", "Ops owner");
  const ws = await api.ensureWorkspace("Ops QA", key);
  await api.markUserOnboarded();
  const db = new pg.Client(process.env.DATABASE_URL);
  await db.connect();
  const readings = (cpu: number) => ({
    status: "available",
    sampled_at: new Date().toISOString(),
    cpu_percent: cpu,
  });
  const hosts = ["Builder", "Renderer", "Archive"].map((name) => ({ name, id: randomUUID() }));
  try {
    for (const [index, host] of hosts.entries()) {
      const target = {
        name: host.name,
        protocol: "ssh",
        username: "qa",
        auth_type: "password",
        host: "sample.invalid",
        port: 22,
      };
      await db.query(
        `INSERT INTO workspace_server(workspace_id,id,target,credential,sample,next_sample_at)
        VALUES($1,$2,$3,$4,$5,now()+interval '1 day')`,
        [
          ws.id,
          host.id,
          target,
          Buffer.from("test-only"),
          index === 1 ? null : readings(index === 0 ? 98 : 11),
        ],
      );
    }
    await page.addInitScript((token) => {
      localStorage.setItem("multica_token", token!);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken());
    const hostReads: string[] = [];
    let listCount = 0;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith("/servers") && url.searchParams.get("include_samples") === "true")
        listCount++;
    });
    // Never contact a host, even if the test fails before a sample is populated.
    await page.route("**/servers/*/sample", (route) => {
      hostReads.push(new URL(route.request().url()).pathname.split("/").at(-2)!);
      return hostReads.length === 1
        ? route.fulfill({ status: 503, json: { error: "temporary" } })
        : route.fulfill({ json: readings(15) });
    });
    await page.goto("/" + ws.slug + "/boards?view=ops");
    const retry = page.getByRole("button", { name: "Retry Renderer" });
    await expect(retry).toBeVisible({ timeout: 20000 });
    const alert = page.getByText(/CPU.*98%/).first();
    await expect(alert).toBeVisible();
    expect(hostReads).toEqual([hosts[1]!.id]);
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expect(page.getByText("3/3 hosts OK", { exact: true })).toBeVisible();
    await expect(alert).toBeVisible();
    await page.locator("#ops-server-" + hosts[0]!.id).click();
    await expect(page.getByRole("dialog")).toContainText("Builder");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await db.query("UPDATE workspace_server SET sample=$2 WHERE workspace_id=$1", [ws.id, readings(15)]);
    await page.getByRole("button", { name: /click to refresh now/ }).click();
    await expect(alert).toHaveCount(0);
    await expect(page.getByText("All hosts sampled", { exact: false })).toBeVisible();
    expect(listCount).toBe(2);
    expect(hostReads).toEqual([hosts[1]!.id, hosts[1]!.id]);
  } finally {
    await db.query("DELETE FROM workspace_server WHERE workspace_id=$1", [ws.id]);
    await db.end();
    await api.cleanup();
    await api.deleteWorkspace();
  }
});
