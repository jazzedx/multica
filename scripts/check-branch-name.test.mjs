// The remote pre-receive hook rejects a branch that breaks its naming spec, and
// it says nothing about the rule when it does -- so the only way to learn a name
// is wrong is a failed push. These fixtures pin the spec down locally: a name
// that passes here passes there, and a rejection names the clause it broke.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";
import { checkBranchName, suggestBranchName } from "./check-branch-name.mjs";

const script = resolve(import.meta.dirname, "check-branch-name.mjs");

const USER = "xuhaibo";

const problems = (name, user = USER) => checkBranchName(name, user);

function accepts(name, user = USER) {
  assert.deepEqual(problems(name, user), [], `${name} should be accepted`);
}

function rejects(name, clause, user = USER) {
  const found = problems(name, user);
  assert.ok(found.length > 0, `${name} should be rejected`);
  assert.ok(
    found.some((problem) => problem.includes(clause)),
    `${name} should be rejected for "${clause}", got: ${found.join(" | ")}`,
  );
}

test("a spec-shaped name is accepted", () => {
  accepts("xuhaibo/fea_5");
  accepts("xuhaibo/fea_10");
  // A shorter user name buys a longer identifier: budget is 10 - 2 = 8.
  accepts("ab/fea_abcdefgh", "ab");
});

test("uppercase is rejected anywhere, including the user segment", () => {
  rejects("Xuhaibo/fea_5", "lowercase");
  rejects("xuhaibo/fea_MULT5", "lowercase");
});

test("a hyphen is rejected anywhere, including the user segment", () => {
  rejects("xu-hai-bo/fea_5", "hyphen");
  rejects("xuhaibo/fea_mult-5", "hyphen");
});

test("the whole name is capped at 15 characters", () => {
  // 7 + 1 + 4 + 3 = 15, the longest legal name for this user.
  accepts("xuhaibo/fea_abc");
  rejects("xuhaibo/fea_abcd", "15");
});

test("underscores are capped at 6 in the whole name", () => {
  // `fea_` already spends one, so 6 more in the identifier is the 7th.
  // Budget for user `a` is 9, which is exactly what this identifier uses.
  rejects("a/fea__a_b_c___", "underscore", "a");
  // One underscore fewer is the legal boundary: 1 + 5 = 6.
  accepts("a/fea__a_b_c__", "a");
});

test("the user segment must be git config user.name verbatim", () => {
  rejects("xhb/fea_5", "user.name");
  rejects("someoneelse/fea_5", "user.name");
  accepts("xhb/fea_5", "xhb");
});

test("the fea_ prefix and a non-empty identifier are required", () => {
  rejects("xuhaibo/5", "fea_");
  rejects("xuhaibo/fix_5", "fea_");
  rejects("xuhaibo/fea_", "identifier");
});

test("the identifier may not exceed its budget", () => {
  // Budget is 10 - len(user.name): the 10 already covers `user/` and `fea_`.
  assert.deepEqual(problems("xuhaibo/fea_abc", USER), []);
  rejects("xuhaibo/fea_abcd", "budget");
  // A shorter user name buys a longer identifier: 10 - 2 = 8.
  accepts("ab/fea_abcdefgh", "ab");
  rejects("ab/fea_abcdefghi", "budget", "ab");
});

test("characters outside lowercase, digits and underscore are rejected", () => {
  rejects("xuhaibo/fea_5.1", "may only use");
  rejects("xuhaibo/fea_a b", "may only use");
  rejects("xuhaibo/fea_a/b", "slash");
});

test("an identifier that fits is used as-is once lowercased and de-hyphenated", () => {
  assert.equal(suggestBranchName("CODE-10", "ab"), "ab/fea_code10");
  assert.equal(suggestBranchName("code10", "ab"), "ab/fea_code10");
});

test("an over-budget identifier degrades to the bare issue number", () => {
  assert.equal(suggestBranchName("MULT-5", USER), "xuhaibo/fea_5");
  assert.equal(suggestBranchName("CODE-10", USER), "xuhaibo/fea_10");
});

test("an over-budget issue number degrades to a truncation plus a 2-character hash", () => {
  const name = suggestBranchName("CODE-12345", USER);
  assert.ok(name.startsWith("xuhaibo/fea_"), name);
  assert.deepEqual(problems(name, USER), [], `${name} must itself be legal`);
  // 3-character budget: one truncated character plus the 2-character hash.
  assert.equal(name.slice("xuhaibo/fea_".length).length, 3);
  // The hash keeps two different long identifiers from colliding.
  assert.notEqual(suggestBranchName("CODE-12345", USER), suggestBranchName("CODE-54321", USER));
});

test("a taken name gets a _2 / _3 suffix and stays legal", () => {
  const taken = new Set(["xuhaibo/fea_5", "xuhaibo/fea_5_2"]);
  const name = suggestBranchName("MULT-5", USER, taken);
  assert.equal(name, "xuhaibo/fea_5_3");
  assert.deepEqual(problems(name, USER), []);
});

test("a user name that leaves no budget is reported instead of guessed at", () => {
  assert.equal(suggestBranchName("MULT-5", "averylongusername"), null);
  assert.ok(problems("averylongusername/fea_5", "averylongusername").length > 0);
});

test("the CLI rejects a bad name and explains the rule", () => {
  const result = spawnSync(process.execPath, [script, "fix/MULT-5-vitest-timeouts", "--user", USER], {
    encoding: "utf8",
  });
  const output = result.stdout + result.stderr;
  assert.equal(result.status, 1, output);
  assert.ok(output.includes("fea_"), `the rule must be readable from the failure\n${output}`);
  assert.ok(output.includes("xuhaibo/fea_5"), `a legal example must be readable from the failure\n${output}`);
});

test("the CLI accepts a good name and suggests one on demand", () => {
  const ok = spawnSync(process.execPath, [script, "xuhaibo/fea_5", "--user", USER], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);

  const suggest = spawnSync(process.execPath, [script, "--suggest", "MULT-5", "--user", USER], {
    encoding: "utf8",
  });
  assert.equal(suggest.status, 0, suggest.stdout + suggest.stderr);
  assert.equal(suggest.stdout.trim(), "xuhaibo/fea_5");
});
