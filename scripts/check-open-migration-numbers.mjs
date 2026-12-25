import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { checkRefs, summarize } from "./check-migration-numbers.mjs";

const context = "Migration numbers vs latest main";

// A PR pushed while the sweep runs is re-checked by its own pull_request job.
export class HeadMovedError extends Error {
  code = "PR_HEAD_MOVED";
}

// Only the trusted base branch runs code. A PR contributes a commit id and
// a tree, never a checkout, a command line, or a URL for the job token.
export async function sweep({ request, inspect, base, runUrl, warn = (line) => console.log(line) }) {
  let checked = 0;
  let posted = 0;
  let skipped = 0;
  const failed = [];
  for (let page = 1; ; page++) {
    const pulls = await request(`pulls?state=open&limit=50&page=${page}`);
    if (!Array.isArray(pulls)) throw new Error("Invalid pull request list");
    if (!pulls.length) break;
    for (const pr of pulls) {
      if (pr.base.ref !== base) continue;
      const head = pr.head.sha;
      if (!Number.isSafeInteger(pr.number) || pr.number <= 0 || !/^[a-f0-9]{40}$/.test(head)) {
        throw new Error("Invalid pull request identity");
      }
      // One PR must not leave every later PR with a stale status.
      try {
        const result = inspect(pr.number, head);
        if (!result?.added.length && !result?.renamed?.length && !result?.removed?.length) continue;
        checked++;
        const state = result.collisions.length || result.misnumbered?.length || result.removed?.length ? "failure" : "success";
        const description = summarize(result.collisions, `origin/${base}`, result.misnumbered, result.removed).slice(0, 140);
        const { statuses } = await request(`commits/${head}/status`);
        const current = (statuses ?? []).find((s) => s.context === context);
        if (!current && state === "success") continue;
        if (current?.state === state && current.description === description) continue;
        await request(`statuses/${head}`, { state, context, description, target_url: runUrl });
        posted++;
      } catch (error) {
        warn(`::warning::PR #${pr.number} skipped: ${error.message}`);
        if (error?.code === "PR_HEAD_MOVED") skipped++;
        else failed.push(pr.number);
      }
    }
  }
  const message = `Checked ${checked} open PR(s) changing migrations, posted ${posted} status change(s), skipped ${skipped} updated PR(s).`;
  if (failed.length) throw new Error(`${message} Could not check PR(s) ${failed.map((n) => `#${n}`).join(", ")}.`);
  return message;
}

async function main() {
  const { SERVER_URL, REPOSITORY, JOB_TOKEN, RUN_URL, GITHUB_STEP_SUMMARY } = process.env;
  if (!SERVER_URL || !REPOSITORY || !JOB_TOKEN) throw new Error("Missing Gitea job configuration");
  const url = SERVER_URL.replace(/\/$/, "") + "/api/v1/repos/" + REPOSITORY;
  async function request(path, data) {
    const response = await fetch(`${url}/${path}`, {
      method: data ? "POST" : "GET",
      headers: { Authorization: `token ${JOB_TOKEN}`, "Content-Type": "application/json" },
      body: data && JSON.stringify(data),
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`Gitea ${path} returned HTTP ${response.status}`);
    return response.json();
  }
  const base = "vertex-dev";
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const target = git("rev-parse", `origin/${base}`);
  function inspect(number, head) {
    const ref = `refs/remotes/pull/${number}`;
    git("fetch", "--no-tags", "--filter=blob:none", "origin", `+refs/pull/${number}/head:${ref}`);
    if (git("rev-parse", ref) !== head) throw new HeadMovedError(`PR #${number} changed during the check`);
    if (!git("diff", "--name-only", "--no-renames", `${target}...${head}`, "--", "server/migrations/")) return;
    return checkRefs({ base: target, head });
  }
  const message = await sweep({ request, inspect, base, runUrl: RUN_URL });
  console.log(message);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, message + "\n");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
