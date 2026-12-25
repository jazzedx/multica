import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("export-ssh-activity.py", import.meta.url));
const id = "abcd".repeat(8);

test("SSH activity exports complete default-branch metadata from a bare Git repository", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "activity-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const git = (...args) => execFileSync("git", args, {
    cwd: dir,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    encoding: "utf8",
  }).trim();
  git("init", "-qb", "main");
  git("config", "user.name", "Example Author");
  git("config", "user.email", "author@example.invalid");
  const file = join(dir, "private-file.txt");
  writeFileSync(file, "private text\nline 2\n");
  git("add", ".");
  git("commit", "-qm", "First", "-m", "private message body");
  writeFileSync(file, "line 2\n");
  git("commit", "-qam", "Remove line", "-m", "Co-authored-by: vertex-agent <dev@vertex-ai>");
  git("commit", "--allow-empty", "-qm", "Empty");
  const head = git("rev-parse", "HEAD");
  const bare = join(dir, "bare.git");
  git("clone", "-q", "--bare", ".", bare);
  const args = (path, key) => [script, "--repository", path, "--id", key];
  const text = execFileSync("python3", args(bare, id), { encoding: "utf8" });
  assert.doesNotMatch(text, /private|example\.invalid|dev@vertex-ai/);
  const { repository_id, commits } = JSON.parse(text);
  assert.equal(repository_id, id);
  assert.equal(commits[0].sha, head);
  assert.equal(commits[1].author, "Example Author");
  assert.equal(commits[1].attribution, "unknown_agent");
  assert.deepEqual(commits.map((c) => [c.subject, c.additions, c.deletions]), [
    ["Empty", 0, 0], ["Remove line", 0, 1], ["First", 2, 0],
  ]);
  const shallow = join(dir, "shallow");
  git("clone", "-q", "--no-local", "--depth=1", bare, shallow);
  for (const input of [args(shallow, id), args(bare, "../other"), args("ssh://host/repo", id)]) {
    const result = spawnSync("python3", input, { encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
  }
});
