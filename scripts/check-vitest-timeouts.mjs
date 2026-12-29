#!/usr/bin/env node
/**
 * Keeps every workspace Vitest config on an explicit `testTimeout`.
 *
 * Vitest's default is 5000ms. A whole-repo `turbo test` runs several jsdom
 * packages at once, and cases that finish in ~5s on an idle machine cross that
 * default as soon as the run is CPU-saturated -- the failure is a timeout, not
 * a broken assertion, so it flips between runs on identical code. Declaring the
 * ceiling in each config is what makes two runs of the same tree comparable.
 *
 * A per-case timeout is a ceiling for a hung test, not a performance budget:
 * it never makes a passing test slower, and it does not hide a real hang, it
 * only moves when a genuinely stuck test is reported. `retry` would hide both
 * and is deliberately not part of this.
 *
 * apps/mobile is exempt: `pnpm test` filters it out, so it never competes for
 * CPU in a whole-repo run. apps/collab has no Vitest config of its own.
 *
 * Run: node scripts/check-vitest-timeouts.mjs [repo-root]
 */

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repoRoot = resolve(process.argv[2] ?? resolve(import.meta.dirname, ".."));

/** Below this a saturated whole-repo run still times out on ordinary cases. */
export const MINIMUM_TEST_TIMEOUT = 15_000;

const CONFIG_NAMES = ["vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs"];
const EXEMPT = new Set(["apps/mobile"]);

const toPosix = (path) => path.split(sep).join("/");

function workspaceDirs() {
  const manifest = readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8");
  const groups = [...manifest.matchAll(/^\s+-\s+['"]?([^'"\s]+)\/\*['"]?\s*$/gm)].map((m) => m[1]);
  const excluded = new Set([...manifest.matchAll(/^\s+-\s+["']?!([^"'\s]+)["']?\s*$/gm)].map((m) => m[1]));
  const dirs = [];
  for (const group of groups) {
    if (!existsSync(join(repoRoot, group))) continue;
    for (const entry of readdirSync(join(repoRoot, group)).sort()) {
      if (excluded.has(`${group}/${entry}`)) continue;
      if (existsSync(join(repoRoot, group, entry, "package.json"))) dirs.push(`${group}/${entry}`);
    }
  }
  return dirs;
}

/**
 * The `testTimeout` declared by one config, or null when it declares none.
 * Read from the AST rather than the text so a commented-out or stringified
 * value cannot vouch for a config that no longer sets one.
 */
export function declaredTestTimeout(sourceText, filePath) {
  const source = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  let declared = null;

  const visit = (node) => {
    if (
      declared === null &&
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "testTimeout" &&
      ts.isNumericLiteral(node.initializer)
    ) {
      declared = Number(node.initializer.text.replaceAll("_", ""));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return declared;
}

export function check() {
  const problems = [];
  for (const dir of workspaceDirs()) {
    if (EXEMPT.has(dir)) continue;
    const config = CONFIG_NAMES.map((name) => join(repoRoot, dir, name)).find((path) => existsSync(path));
    if (!config) continue;

    const timeout = declaredTestTimeout(readFileSync(config, "utf8"), config);
    const where = toPosix(relative(repoRoot, config));
    if (timeout === null) {
      problems.push(`${where}: no explicit testTimeout; Vitest's 5000ms default applies.`);
    } else if (!Number.isFinite(timeout) || timeout < MINIMUM_TEST_TIMEOUT) {
      problems.push(`${where}: testTimeout is ${timeout}ms, below the ${MINIMUM_TEST_TIMEOUT}ms floor.`);
    }
  }
  return problems;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const problems = check();
  if (problems.length > 0) {
    console.error(`Vitest configs without a usable testTimeout (${problems.length}):\n`);
    for (const problem of problems) console.error(`  ${problem}\n`);
    console.error(
      "A whole-repo `turbo test` runs several jsdom packages at once, so a case that passes in ~5s on an " +
        "idle machine times out once the run is CPU-saturated. Declare `testTimeout` in the package's " +
        "vitest.config.ts. Do not reach for `retry`: it hides the timeout and the hang alike.",
    );
    process.exit(1);
  }
  console.log("Every workspace Vitest config declares a testTimeout.");
}
