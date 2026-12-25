import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { findMigrationCollisions, summarize } from "./check-migration-numbers.mjs";
import { utcTimestamp } from "./vertex/migration-names.mjs";

const script = fileURLToPath(new URL("./check-migration-numbers.mjs", import.meta.url));
const now = new Date("2026-12-22T15:04:05Z");

test("a number main took after the branch forked collides", () => {
  const { added, collisions } = findMigrationCollisions({
    mergeBase: ["718_a"],
    base: ["718_a", "719_main", "720_main", "721_main"],
    head: ["718_a", "719_branch"],
    now,
  });
  assert.deepEqual(added, ["719_branch"]);
  assert.deepEqual(collisions, [
    {
      stem: "719_branch",
      number: 719,
      conflictsWith: [{ stem: "719_main", addedByHead: false }],
      suggestedNumber: 20261222150405,
    },
  ]);
  assert.equal(summarize(collisions, "origin/main"), "Migration 719 is already taken on origin/main; use a new UTC timestamp");
});

test("a branch that renumbered past main is clear", () => {
  const { added, collisions } = findMigrationCollisions({
    mergeBase: ["718_a"],
    base: ["718_a", "719_main"],
    head: ["718_a", "720_branch"],
  });
  assert.deepEqual(added, ["720_branch"]);
  assert.deepEqual(collisions, []);
});

test("two migrations the branch adds with one number both collide", () => {
  const { collisions } = findMigrationCollisions({
    mergeBase: ["718_a"],
    base: ["718_a"],
    head: ["718_a", "719_x", "719_y"],
    now,
  });
  assert.deepEqual(
    collisions.map(({ stem, suggestedNumber }) => [stem, suggestedNumber]),
    [["719_x", 20261222150405], ["719_y", 20261222150406]],
  );
  assert.equal(collisions[0].conflictsWith[0].addedByHead, true);
  assert.equal(summarize(collisions, "main"), "Migration 719 is already taken on main; use a new UTC timestamp");
});

test("renaming a migration within its own number is not a collision", () => {
  const { collisions } = findMigrationCollisions({
    mergeBase: ["718_a", "719_old_name"],
    base: ["718_a", "719_old_name"],
    head: ["718_a", "719_new_name"],
  });
  assert.deepEqual(collisions, []);
});

test("historical duplicate numbers below 129 are ignored", () => {
  const { collisions } = findMigrationCollisions({
    mergeBase: [],
    base: ["100_main"],
    head: ["100_branch"],
  });
  assert.deepEqual(collisions, []);
});

test("an added migration must carry a real UTC timestamp", () => {
  const { added, collisions, misnumbered } = findMigrationCollisions({
    mergeBase: ["954_a", "90954_a"],
    base: ["954_a", "90954_a"],
    head: ["954_a", "90954_a", "128_old", "955_next", "90955_next", "20261222150405_good", "20260230000000_bad_day", "20270101000000_ahead", "nonumber"],
    now,
  });
  assert.equal(added.length, 7);
  assert.deepEqual(collisions, []);
  assert.deepEqual(
    misnumbered.map(({ stem, suggestedNumber }) => [stem, suggestedNumber]),
    [
      ["128_old", 20261222150406],
      ["20260230000000_bad_day", 20261222150407],
      ["20270101000000_ahead", 20261222150408],
      ["90955_next", 20261222150409],
      ["955_next", 20261222150410],
      ["nonumber", 20261222150411],
    ],
    "suggestions skip a timestamp that is taken",
  );
  assert.match(summarize(collisions, "main", misnumbered), /^6 new migration\(s\) not numbered by a valid UTC timestamp/);
});

test("one timestamp used twice collides", () => {
  const { collisions, misnumbered } = findMigrationCollisions({
    mergeBase: [],
    base: ["20261222120000_main"],
    head: ["20261222120000_branch"],
    now,
  });
  assert.deepEqual(collisions.map(({ stem, conflictsWith }) => [stem, conflictsWith[0].stem]), [
    ["20261222120000_branch", "20261222120000_main"],
  ]);
  assert.deepEqual(misnumbered, []);
});

test("an upstream merge accepts upstream's names and nothing else", () => {
  const refs = {
    mergeBase: ["857_a"],
    base: ["857_a", "20261222120000_fork"],
    head: ["857_a", "858_up", "1000_up", "859_fork", "860_renumbered"],
    now,
  };
  assert.equal(findMigrationCollisions(refs).misnumbered.length, 4);
  const { misnumbered } = findMigrationCollisions({ ...refs, upstream: ["857_a", "858_up", "859_renumbered", "1000_up"] });
  assert.deepEqual(misnumbered.map(({ stem }) => stem), ["859_fork", "860_renumbered"]);
});

test("a listed rename is not an added migration, and a number shared before stays shared", () => {
  const refs = {
    mergeBase: ["799_up", "949_x", "949_y"],
    base: ["799_up", "949_x", "949_y"],
    renames: new Map([["799_up", "763_up"], ["949_x", "90949_x"], ["949_y", "90949_y"]]),
    now,
  };
  const { added, renamed, collisions, misnumbered } = findMigrationCollisions({
    ...refs,
    head: ["763_up", "90949_x", "90949_y", "20261222150405_new"],
  });
  assert.deepEqual(added, ["20261222150405_new"]);
  assert.deepEqual(renamed.sort(), ["763_up", "90949_x", "90949_y"]);
  assert.deepEqual([collisions, misnumbered], [[], []]);

  const third = findMigrationCollisions({ ...refs, head: ["763_up", "90949_x", "90949_y", "90949_z"] });
  assert.deepEqual(third.misnumbered.map(({ stem }) => stem), ["90949_z"]);
  assert.deepEqual(third.collisions.map(({ stem }) => stem), ["90949_z"], "a deployed one is never the one to move");

  // Two numbers that become one are a new collision, listed or not.
  const merged = findMigrationCollisions({
    mergeBase: ["1_x", "949_x", "950_y"],
    base: ["1_x", "949_x", "950_y"],
    head: ["1_x", "90949_x", "90949_y"],
    renames: new Map([["949_x", "90949_x"], ["950_y", "90949_y"]]),
  });
  assert.equal(merged.collisions.length, 2);
});

test("a rename counts only when it is listed and the old file is gone", () => {
  const refs = { mergeBase: ["949_x"], base: ["949_x"], now };
  const unlisted = findMigrationCollisions({ ...refs, head: ["90949_x"] });
  assert.deepEqual(unlisted.misnumbered.map(({ stem }) => stem), ["90949_x"]);
  const kept = findMigrationCollisions({ ...refs, head: ["949_x", "90949_x"], renames: new Map([["949_x", "90949_x"]]) });
  assert.deepEqual(kept.misnumbered.map(({ stem }) => stem), ["90949_x"]);
});

test("a merged migration may only disappear when the table of renames lists it", () => {
  const refs = { mergeBase: ["857_a", "949_x", "20261222120000_b"], base: ["857_a", "949_x", "20261222120000_b"], now };
  const { added, collisions, misnumbered, removed } = findMigrationCollisions({
    ...refs,
    head: ["857_a", "90949_x", "20261222150405_b"],
    renames: new Map([["949_x", "90949_x"]]),
  });
  assert.deepEqual([added, collisions, misnumbered], [["20261222150405_b"], [], []]);
  assert.deepEqual(removed, ["20261222120000_b"], "a valid new timestamp does not make the rename safe");
  assert.match(summarize(collisions, "main", misnumbered, removed), /^1 merged migration\(s\) renamed or removed/);

  // What the base gained or renamed since the branch forked is not its doing.
  const behind = findMigrationCollisions({ ...refs, base: ["857_a", "90949_x", "20261222120000_b", "20261222130000_c"], head: refs.mergeBase });
  assert.deepEqual(behind.removed, []);
});

test("a branch that forked before the rename is judged by its own migrations only", () => {
  const { added, collisions, misnumbered } = findMigrationCollisions({
    mergeBase: ["949_x", "949_y"],
    base: ["90949_x", "90949_y"],
    head: ["949_x", "949_y", "20261222150405_new"],
    now,
  });
  assert.deepEqual([added, collisions, misnumbered], [["20261222150405_new"], [], []]);
});

function makeRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), "migration-numbers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "CI test", GIT_AUTHOR_EMAIL: "ci@example.invalid",
    GIT_COMMITTER_NAME: "CI test", GIT_COMMITTER_EMAIL: "ci@example.invalid",
  };
  delete env.GITHUB_ACTIONS;
  const git = (...args) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const migrations = join(dir, "server", "migrations");
  const addMigration = (stem) => {
    writeFileSync(join(migrations, `${stem}.up.sql`), `-- ${stem}\n`);
    writeFileSync(join(migrations, `${stem}.down.sql`), `-- ${stem}\n`);
  };
  const renameMigration = (from, to) => {
    for (const direction of ["up", "down"]) {
      renameSync(join(migrations, `${from}.${direction}.sql`), join(migrations, `${to}.${direction}.sql`));
    }
  };
  const commit = (message) => {
    git("add", "-A");
    git("commit", "-m", message);
  };
  const run = (...args) => spawnSync("node", [script, ...args], { cwd: dir, env, encoding: "utf8" });
  mkdirSync(migrations, { recursive: true });
  git("init", "-b", "main");
  return { dir, env, git, addMigration, renameMigration, commit, run };
}

test("the CLI catches a collision the branch's own base never had", (t) => {
  const { dir, env, git, addMigration, renameMigration, commit, run } = makeRepo(t);
  addMigration("718_existing");
  commit("base");

  git("checkout", "-b", "feature");
  addMigration("20261222120000_feature");
  commit("feature migration");
  assert.equal(run("--base", "main").status, 0, "clear while main has not moved");

  git("checkout", "main");
  addMigration("20261222120000_other");
  addMigration("20261222120001_other");
  commit("another PR lands first");
  assert.equal(spawnSync("git", ["merge-tree", "--write-tree", "main", "feature"], { cwd: dir, env }).status, 0,
    "no textual conflict, so nothing else stops the merge");

  git("checkout", "feature");
  const stale = run("--base", "main");
  assert.equal(stale.status, 1);
  const suggestion = /20261222120000_feature uses migration number 20261222120000, already taken by 20261222120000_other; rename it to (\d{14}_feature)/.exec(stale.stdout);
  assert.ok(suggestion, stale.stdout);
  assert.match(stale.stderr, /node scripts\/vertex\/new-migration\.mjs/);

  renameMigration("20261222120000_feature", suggestion[1]);
  commit("renumber");
  const fixed = run("--base", "main", "--json");
  assert.equal(fixed.status, 0);
  const report = JSON.parse(fixed.stdout);
  assert.deepEqual(report.added, [suggestion[1]]);
  assert.deepEqual(report.collisions, []);
  assert.equal(report.summary, "Migration numbers are free on main");

  assert.equal(run("--base", "missing-ref").status, 2);
});

test("the CLI refuses to rename or remove a merged migration, also in an upstream merge", (t) => {
  const { dir, git, addMigration, renameMigration, commit, run } = makeRepo(t);
  addMigration("857_upstream");
  addMigration("20261222120000_fork");
  commit("base");

  git("checkout", "-b", "rename");
  renameMigration("20261222120000_fork", "20261222130000_fork");
  commit("rename a merged migration");
  const renamed = run("--base", "main");
  assert.equal(renamed.status, 1, renamed.stdout);
  assert.match(renamed.stdout, /20261222120000_fork was already merged .* never renamed or removed\. Restore it and add a new migration instead/);
  assert.doesNotMatch(renamed.stderr, /numbered by the UTC time/, "the number is not what is wrong");
  assert.equal(run("--base", "main", "--upstream", "main").status, 1);
  const report = JSON.parse(run("--base", "main", "--json").stdout);
  assert.deepEqual(report.removed, ["20261222120000_fork"]);
  assert.match(report.summary, /renamed or removed/);

  git("checkout", "-b", "remove", "main");
  for (const direction of ["up", "down"]) rmSync(join(dir, "server", "migrations", `857_upstream.${direction}.sql`));
  commit("remove a merged migration");
  assert.deepEqual(JSON.parse(run("--base", "main", "--json").stdout).removed, ["857_upstream"]);
});

test("AGENTS.md sends a collision to the generator", () => {
  // The sentence is upstream's, so taking its side in a merge brings back a
  // branch this repository does not have and the advice to renumber.
  const agents = readFileSync(fileURLToPath(new URL("../AGENTS.md", import.meta.url)), "utf8");
  const sentence = /Before merging any migration PR[^\n]*/.exec(agents)?.[0] ?? "";
  assert.match(sentence, /fetch `origin\/vertex-dev`.*new timestamp with the generator/);
  assert.doesNotMatch(sentence, /origin\/main|renumber/);
});

test("the CLI refuses the next number unless the merged upstream ref has the file", (t) => {
  const { git, addMigration, commit, run } = makeRepo(t);
  addMigration("857_existing");
  commit("base");
  git("checkout", "-b", "upstream");
  addMigration("858_upstream");
  commit("upstream release");
  git("checkout", "-b", "merge", "main");
  git("merge", "--no-ff", "--no-edit", "upstream");

  const refused = run("--base", "main");
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /858_upstream does not start with a 14-digit UTC timestamp .*; rename it to \d{14}_upstream/);
  assert.match(refused.stderr, /--upstream <ref>/);
  assert.equal(run("--base", "main", "--upstream", "upstream").status, 0);

  addMigration("859_fork");
  commit("fork takes the next number");
  const next = run("--base", "main", "--upstream", "upstream", "--json");
  assert.equal(next.status, 1);
  assert.deepEqual(JSON.parse(next.stdout).misnumbered.map(({ stem }) => stem), ["859_fork"]);

  assert.equal(run("--base", "main", "--upstream", "missing-ref").status, 2);
  assert.equal(run("--base", "main", "--upstream").status, 2);
});

test("the CLI reads renames from the runner's table at the head", (t) => {
  const { dir, git, addMigration, renameMigration, commit, run } = makeRepo(t);
  addMigration("949_x");
  addMigration("949_y");
  commit("base");
  git("checkout", "-b", "rename");
  renameMigration("949_x", "90949_x");
  renameMigration("949_y", "90949_y");
  commit("rename without the table");
  assert.equal(run("--base", "main").status, 1);

  mkdirSync(join(dir, "server", "cmd", "migrate"), { recursive: true });
  writeFileSync(
    join(dir, "server", "cmd", "migrate", "renamed_migrations_fork.go"),
    'package main\n\nvar renamedMigrations = map[string]string{\n\t"949_x": "90949_x",\n\t"949_y": "90949_y",\n}\n',
  );
  commit("list the renames");
  const listed = run("--base", "main", "--json");
  assert.equal(listed.status, 0, listed.stdout);
  assert.deepEqual(JSON.parse(listed.stdout).renamed, ["90949_x", "90949_y"]);
});
