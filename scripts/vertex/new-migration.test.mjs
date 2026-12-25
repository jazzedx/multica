import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { MIGRATIONS_DIR, parseRenames, timestampProblem, utcTimestamp } from "./migration-names.mjs";
import { createMigration } from "./new-migration.mjs";

const SCRIPT = join(import.meta.dirname, "new-migration.mjs");
const now = new Date("2026-12-22T15:04:05.678Z");

function makeRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "new-migration-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, MIGRATIONS_DIR), { recursive: true });
  return root;
}

test("both files carry the UTC time and the reminder about order", (t) => {
  const root = makeRoot(t);
  const paths = createMigration({ root, name: "issue_label_color", now });
  assert.deepEqual(paths, [
    "server/migrations/20261222150405_issue_label_color.up.sql",
    "server/migrations/20261222150405_issue_label_color.down.sql",
  ]);
  for (const path of paths) {
    const content = readFileSync(join(root, path), "utf8");
    assert.match(content, /runs after every upstream migration/);
    assert.match(content, /must not depend on running before any of them/);
    assert.ok(content.split("\n").every((line) => line === "" || line.startsWith("--")), "only comments");
  }
});

test("a timestamp another migration has is refused and nothing is overwritten", (t) => {
  const root = makeRoot(t);
  const paths = createMigration({ root, name: "first", now });
  for (const name of ["first", "second"]) {
    assert.throws(() => createMigration({ root, name, now }), /already has this timestamp/);
  }
  assert.equal(readdirSync(join(root, MIGRATIONS_DIR)).length, paths.length);
});

test("a name that is not snake_case is refused", (t) => {
  const root = makeRoot(t);
  for (const name of ["", "Add_label", "add-label", "add label", "_add", "add_", "add__label", "955_add", "../add", "add.up.sql"]) {
    assert.throws(() => createMigration({ root, name, now }), /not a snake_case name/, name);
  }
  assert.deepEqual(readdirSync(join(root, MIGRATIONS_DIR)), []);
});

test("the CLI works from a subdirectory and prints the two paths", (t) => {
  const root = makeRoot(t);
  execFileSync("git", ["init", "-q"], { cwd: root });
  const run = (...args) => spawnSync("node", [SCRIPT, ...args], { cwd: join(root, "server"), encoding: "utf8" });

  const created = run("add_label");
  assert.equal(created.status, 0, created.stderr);
  const files = readdirSync(join(root, MIGRATIONS_DIR)).map((file) => `${MIGRATIONS_DIR}/${file}`);
  assert.deepEqual(created.stdout.trim().split("\n").sort(), files.sort());
  assert.equal(files.length, 2);
  for (const file of files) assert.equal(timestampProblem(file.slice(MIGRATIONS_DIR.length + 1)), null);

  assert.equal(run().status, 2);
  assert.equal(run("--help").status, 2);
  assert.equal(run("Bad-Name").status, 2);
  assert.equal(run("two", "names").status, 2);
});

test("a prefix must be a real UTC time no more than a day ahead", () => {
  assert.equal(utcTimestamp(now), "20261222150405");
  for (const stem of ["20261222150405_a", "20261223150405_a", "20240229000000_a", "20200101000000_a"]) {
    assert.equal(timestampProblem(stem, now), null, stem);
  }
  for (const stem of ["987_a", "1000_a", "90956_a", "202612221504_a", "202612221504050_a", "20261222150405", "20261222150405_", "a_b"]) {
    assert.match(timestampProblem(stem, now), /14-digit UTC timestamp/, stem);
  }
  for (const stem of ["20260230000000_a", "20261322000000_a", "20261222240000_a", "20261222156000_a", "00000000000000_a"]) {
    assert.match(timestampProblem(stem, now), /not a real UTC date/, stem);
  }
  assert.match(timestampProblem("20261223150406_a", now), /more than a day in the future/);
});

test("renames are read from the runner's table", () => {
  const source = [
    "// \"1_comment\": \"2_comment\",",
    "var renamedMigrations = map[string]string{",
    "\t\"799_a\":      \"763_a\",",
    "\t\"763_long_b\": \"90763_long_b\",",
    "}",
  ].join("\n");
  assert.deepEqual([...parseRenames(source)], [["799_a", "763_a"], ["763_long_b", "90763_long_b"]]);
});
