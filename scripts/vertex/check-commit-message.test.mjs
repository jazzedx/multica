import assert from "node:assert/strict";
import test from "node:test";
import { branchEnforced, validateSubject } from "./check-commit-message.mjs";

test("accepts the decided format", () => {
  assert.equal(validateSubject("VTX-160 【fix】工作流流转任务补全 initiator"), null);
  assert.equal(validateSubject("VTX-160 【feat】 delivery boards overview"), null);
  assert.equal(validateSubject("VERT-33041 【docs】archive board design notes"), null);
});

test("rejects missing ticket, bad type, and empty subject", () => {
  assert.match(validateSubject("fix: something"), /VTX-/);
  assert.match(validateSubject("VTX-160 【feature】custom type"), /unknown type/);
  assert.match(validateSubject("VTX-160 【fix】"), /missing subject/);
  assert.match(validateSubject("VTX-abc 【fix】no digits"), /VTX-/);
  assert.match(validateSubject(""), /empty/);
});

test("exempts revert and merge subjects", () => {
  assert.equal(validateSubject('Revert "VTX-160 【fix】 broke the boards"'), null);
  assert.equal(validateSubject("Merge branch 'fix/vtx-160' into vertex-dev"), null);
});

test("body lines are not validated", () => {
  assert.equal(validateSubject("VTX-160 【fix】subject\n\nfree-form body with anything"), null);
});

test("branch gating", () => {
  assert.equal(branchEnforced("vertex-dev"), true);
  assert.equal(branchEnforced("agent/glm-5-3/abc"), true);
  assert.equal(branchEnforced("main"), false);
  assert.equal(branchEnforced("master"), false);
  assert.equal(branchEnforced("upstream/main"), false);
  assert.equal(branchEnforced("feature/boards"), false);
  assert.equal(branchEnforced("feature/boards", { force: true }), true);
});
