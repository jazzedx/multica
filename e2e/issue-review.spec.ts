import "./env";
import { test, expect, type Page } from "@playwright/test";
import pg from "pg";
import { TestApiClient } from "./fixtures";

async function openReview(page: Page, api: TestApiClient, slug: string, title: string) {
  await page.addInitScript((token) => {
    localStorage.setItem("multica_token", token!);
    localStorage.setItem("multica:chat:isOpen", "false");
  }, api.getToken());
  await page.goto("/" + slug + "/boards?view=workbench&scope=review");
  await page.getByRole("button", { name: title, exact: true }).click({ timeout: 20000 });
  await expect(page.getByRole("dialog")).toContainText(title);
}

test("a return needs a reason, a resubmission needs new evidence, and approval is recorded", async ({
  page,
}) => {
  const api = new TestApiClient();
  const key = "review-" + Date.now();
  const { user } = await api.login(key + "@localhost", "Review owner");
  const workspace = await api.ensureWorkspace("Review QA", key);
  await api.markUserOnboarded();
  const db = new pg.Client(process.env.DATABASE_URL);
  await db.connect();
  try {
    const issue = await api.createIssue("Review import changes", {
      status: "in_review",
      assignee_type: "member",
      assignee_id: user.id,
    });
    const runtime = (
      await db.query(
        `INSERT INTO agent_runtime(workspace_id,name,runtime_mode,provider,status,device_info,metadata,owner_id)
       VALUES ($1,'Test runner','cloud','test','offline','Test','{}',$2) RETURNING id`,
        [workspace.id, user.id],
      )
    ).rows[0];
    const agent = (
      await db.query(
        `INSERT INTO agent (workspace_id,name,description,instructions,runtime_mode,runtime_config,runtime_id,visibility,permission_mode,max_concurrent_tasks,owner_id)
       VALUES ($1,'Test author','','','cloud','{}',$2,'private','private',1,$3) RETURNING id`,
        [workspace.id, runtime.id, user.id],
      )
    ).rows[0];
    const reply = async (message: string) =>
      (
        await db.query(
          `INSERT INTO comment(workspace_id,issue_id,author_type,author_id,content,type)
       VALUES ($1,$2,'agent',$3,$4,'comment') RETURNING id`,
          [workspace.id, issue.id, agent.id, message],
        )
      ).rows[0].id;
    const first = await reply("10 of 12 examples matched.");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await openReview(page, api, workspace.slug, issue.title);
    await expect(page.getByText("10 of 12 examples matched.")).toBeVisible();
    await expect(page.getByRole("link", { name: "View original" })).toHaveAttribute(
      "href",
      new RegExp("#comment-" + first + "$"),
    );
    await button("Send back").click();
    const field = page.getByRole("textbox", { name: "Requested changes (required)" });
    await expect(button("Confirm")).toBeDisabled();
    await field.fill("     ");
    await expect(button("Confirm")).toBeDisabled();
    const note = "Check the last two examples and submit the comparison.";
    await field.fill(note);
    await button("Confirm").click();
    await expect(page.getByText("Sent back", { exact: true })).toBeVisible();
    await expect(page.getByText(note, { exact: true })).toBeVisible();
    await expect(button("Approve")).toHaveCount(0);
    expect(await api.getIssue(issue.id)).toMatchObject({ status: "in_progress" });
    await page.keyboard.press("Escape");
    await api.updateIssue(issue.id, { status: "in_review" });
    await button(issue.title).click();
    await expect(page.getByText(/No new agent reply/)).toBeVisible();
    await expect(page.getByText("10 of 12 examples matched.")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await reply("All 12 samples now match.");
    await button(issue.title).click();
    await expect(page.getByText("All 12 samples now match.")).toBeVisible();
    await button("Approve").click();
    await button("Confirm").click();
    await expect(page.getByText("Approved", { exact: true })).toBeVisible();
    await expect(page.getByText(note, { exact: true })).toBeVisible();
    expect(await api.getIssue(issue.id)).toMatchObject({ status: "done" });
    await page.getByRole("link", { name: "Open issue", exact: true }).click();
    await expect(page.getByText(/sent it back in review · Check the last two examples/).first()).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByText("approved it in review", { exact: false }).first()).toBeVisible();
    await page.goto("/" + workspace.slug + "/boards?view=workbench&scope=review");
    await expect(button("My reviews 0")).toBeVisible();
    const log = await db.query(
      "SELECT details->>'decision' AS decision FROM activity_log WHERE issue_id=$1 AND action='issue_reviewed' ORDER BY created_at",
      [issue.id],
    );
    expect(log.rows.map((row) => row.decision)).toEqual(["return", "approve"]);
  } finally {
    await db.end();
    await api.cleanup();
    await api.deleteWorkspace();
  }
});

test("stale confirmation cannot overwrite another person's update", async ({ page }) => {
  const api = new TestApiClient();
  const teammate = new TestApiClient();
  const key = "review-race-" + Date.now();
  await api.login(key + "@localhost", "Reviewer");
  const workspace = await api.ensureWorkspace("Concurrent review", key);
  await api.markUserOnboarded();
  try {
    const email = key + "-other@localhost";
    await teammate.login(email, "Colleague");
    await api.addMemberByEmail(email);
    teammate.setWorkspaceSlug(workspace.slug);
    const issue = await api.createIssue("Review while editing", { status: "in_review" });
    const endpoint = "**/api/issues/" + issue.id + "/review";
    await page.route(
      endpoint,
      (route) => route.fulfill({ status: 503, json: { error: "Preview unavailable" } }),
      { times: 1 },
    );
    await openReview(page, api, workspace.slug, issue.title);
    await expect(page.getByText("Could not load the review")).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /Retry|Try again/ })
      .click();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Approve").click();
    await page.route("**/api/issues/" + issue.id + "/review", async (route) => {
      if (route.request().method() === "POST")
        await teammate.updateIssue(issue.id, { status: "in_progress" });
      await route.continue();
    });
    const saved = page.waitForResponse(
      (res) => res.request().method() === "POST" && res.url().endsWith("/issues/" + issue.id + "/review"),
    );
    await button("Confirm").click();
    expect((await saved).status()).toBe(409);
    await expect(page.getByText(/The task or reply changed/)).toBeVisible();
    await expect(button("Confirm")).toBeDisabled();
    expect(await api.getIssue(issue.id)).toMatchObject({ status: "in_progress" });
  } finally {
    await api.cleanup();
    await api.deleteWorkspace();
  }
});
