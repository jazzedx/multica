import assert from "node:assert/strict";
import test from "node:test";

import { sweep } from "./check-open-migration-numbers.mjs";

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
      description: "Migration 220 is already taken; renumber above the highest on origin/vertex-dev",
    }] };
  };
  await sweep({ base, runUrl, request, inspect });
});
