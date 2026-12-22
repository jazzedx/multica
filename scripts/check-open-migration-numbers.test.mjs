import assert from "node:assert/strict";
import test from "node:test";

import { HeadMovedError, sweep } from "./check-open-migration-numbers.mjs";

const base = "vertex-dev";
const runUrl = "https://example.test/runs/5";
const pull = (number, ref = base) => ({ number, head: { sha: String(number).repeat(40) }, base: { ref } });

test("checks open PRs across pages and only publishes changes to existing migration results or new conflicts", async () => {
  const posts = [];
  const checked = [];
  const inspect = (number) => {
    checked.push(number);
    if (number === 2) return;
    return { added: ["200_example"], collisions: number === 3 ? [{ number: 200 }] : [] };
  };
  const request = async (path, body) => {
    if (path.endsWith("page=1")) return [pull(1, "other"), pull(2), pull(3)];
    if (path.endsWith("page=2")) return [pull(4), pull(5)];
    if (path.endsWith("page=3")) return [];
    if (body) return posts.push({ path, body });
    return { statuses: path.includes(pull(4).head.sha) ? [{ context: "Migration numbers vs latest main", state: "failure" }] : [] };
  };
  await sweep({ base, runUrl, request, inspect });
  assert.deepEqual(checked, [2, 3, 4, 5]);
  assert.deepEqual(posts.map(({ path, body }) => [path, body.state, body.target_url]), [
    [`statuses/${pull(3).head.sha}`, "failure", runUrl],
    [`statuses/${pull(4).head.sha}`, "success", runUrl],
  ]);
});

test("rejects a malformed PR identity before fetching any git ref", async () => {
  await assert.rejects(sweep({ base, runUrl, request: async () => [pull("--help")], inspect: assert.fail }), /identity/);
});

test("a previously reported collision does not generate duplicate status updates", async () => {
  const inspect = () => ({ added: ["220_new"], collisions: [{ number: 220 }] });
  const request = async (path, body) => {
    assert.equal(body, undefined);
    if (path.endsWith("page=1")) return [pull(1)];
    if (path.endsWith("page=2")) return [];
    return { statuses: [{
      context: "Migration numbers vs latest main",
      state: "failure",
      description: "Migration 220 is already taken on origin/vertex-dev; use a new UTC timestamp",
    }] };
  };
  await sweep({ base, runUrl, request, inspect });
});

test("a PR that cannot be checked does not stop later PRs from getting statuses", async () => {
  const posts = [];
  const warnings = [];
  const inspect = (number) => {
    if (number === 1) throw new HeadMovedError("PR #1 changed during the check");
    if (number === 2) throw new Error("fetch failed");
    return { added: ["230_new"], collisions: [{ number: 230 }] };
  };
  const request = async (path, body) => {
    if (path.endsWith("page=1")) return [pull(1), pull(2), pull(3)];
    if (path.endsWith("page=2")) return [];
    if (body) return posts.push(path);
    return { statuses: [] };
  };
  await assert.rejects(sweep({ base, runUrl, request, inspect, warn: (line) => warnings.push(line) }), /#2\b/);
  assert.deepEqual(posts, [`statuses/${pull(3).head.sha}`]);
  assert.equal(warnings.length, 2);
});

test("a PR updated during the sweep is skipped without failing the job", async () => {
  const inspect = (number) => {
    if (number === 1) throw new HeadMovedError("PR #1 changed during the check");
    return { added: ["240_new"], collisions: [] };
  };
  const request = async (path) => {
    if (path.endsWith("page=1")) return [pull(1), pull(2)];
    if (path.endsWith("page=2")) return [];
    return { statuses: [] };
  };
  const message = await sweep({ base, runUrl, request, inspect, warn: () => {} });
  assert.match(message, /Checked 1 .* skipped 1 /);
});

test("a PR that only renames or removes a merged migration fails", async () => {
  const posts = [];
  const inspect = () => ({ added: [], renamed: [], collisions: [], misnumbered: [], removed: ["857_a"] });
  const request = async (path, body) => {
    if (path.endsWith("page=1")) return [pull(1)];
    if (path.endsWith("page=2")) return [];
    if (body) return posts.push(body);
    return { statuses: [] };
  };
  await sweep({ base, runUrl, request, inspect });
  assert.deepEqual(posts.map(({ state }) => state), ["failure"]);
  assert.match(posts[0].description, /^1 merged migration\(s\) renamed or removed/);
});

test("a migration without a timestamp and a collision between renamed ones both fail", async () => {
  const posts = [];
  const inspect = (number) =>
    number === 1
      ? { added: ["956_next"], renamed: [], collisions: [], misnumbered: [{ stem: "956_next" }] }
      : { added: [], renamed: ["90250_a"], collisions: [{ number: 90250 }], misnumbered: [] };
  const request = async (path, body) => {
    if (path.endsWith("page=1")) return [pull(1), pull(2)];
    if (path.endsWith("page=2")) return [];
    if (body) return posts.push(body);
    return { statuses: [] };
  };
  await sweep({ base, runUrl, request, inspect });
  assert.deepEqual(posts.map(({ state }) => state), ["failure", "failure"]);
  assert.match(posts[0].description, /UTC timestamp; use scripts\/vertex\/new-migration\.mjs$/);
});
