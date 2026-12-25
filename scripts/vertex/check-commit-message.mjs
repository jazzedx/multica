// Enforces the fork's commit message format on vertex-dev:
//
//   VTX-123 【feat】one-line subject
//
// - Ticket: `VTX-<number>` (the legacy `VERT-<number>` prefix is accepted too).
// - Type in half-width corner brackets, one of the conventional-commit set.
// - A non-empty subject after the closing bracket.
//
// Merge commits, revert commits, and upstream-merge commits are exempt.
// The check is active only on branches that feed vertex-dev; `main` and other
// upstream-style branches keep the upstream conventions.
//
// Usage:
//   node scripts/vertex/check-commit-message.mjs <msg-file>     # commit-msg hook
//   node scripts/vertex/check-commit-message.mjs --range A..B   # validate commits
//
// Set MULTICA_ENFORCE_COMMIT_MSG=1 to enforce on any branch.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const TICKET = String.raw`(?:VTX|VERT)-\d+`;
export const TYPES = ["feat", "fix", "docs", "refactor", "perf", "test", "chore", "style", "ci", "build"];

const SUBJECT_PATTERN = new RegExp(`^${TICKET} 【(${TYPES.join("|")})】 ?\\S`);

const ENFORCED_BRANCHES = ["vertex-dev"];
const EXEMPT_BRANCHES = ["main", "master"];

/**
 * Validates one commit subject. Returns null when the subject conforms,
 * otherwise a human-readable reason.
 */
export function validateSubject(subject) {
  const firstLine = subject.split("\n", 1)[0].trimEnd();
  if (!firstLine) return "commit message is empty";
  if (SUBJECT_PATTERN.test(firstLine)) return null;
  if (/^Revert /.test(firstLine)) return null;
  if (/^(Merge|merge) /.test(firstLine)) return null;
  const ticket = firstLine.match(new RegExp(`^${TICKET}`));
  if (!ticket) return `must start with VTX-<number> (got: ${firstLine})`;
  const type = firstLine.match(/【([^】]*)】/);
  if (!type) return "missing 【type】 after the ticket number";
  if (!TYPES.includes(type[1])) {
    return `unknown type 【${type[1]}】, expected one of: ${TYPES.join(", ")}`;
  }
  if (firstLine.slice(firstLine.indexOf("】") + 1).trim() === "") {
    return "missing subject after 【type】";
  }
  return `expected "VTX-<number> 【type】subject" (got: ${firstLine})`;
}

/** Whether the current branch is subject to the check. */
export function branchEnforced(branch, { force = false } = {}) {
  if (force) return true;
  if (EXEMPT_BRANCHES.includes(branch) || branch.startsWith("upstream")) return false;
  return ENFORCED_BRANCHES.includes(branch) || branch.startsWith("agent/");
}

/** One commit's (hash, parents, subject) from `git log`. */
function parseCommitLine(line) {
  const [hash, parents, ...rest] = line.split("\0");
  return { hash, parents: parents ? parents.split(" ") : [], subject: rest.join("\0") };
}

function gitLog(range) {
  const out = execFileSync("git", ["log", "--format=%H%x00%P%x00%s", range], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split("\n").filter(Boolean).map(parseCommitLine);
}

function run(argv) {
  if (argv[0] === "--range") {
    if (!argv[1]) {
      console.error("usage: check-commit-message.mjs --range <base>..<head>");
      return 2;
    }
    const commits = gitLog(argv[1]).filter((c) => c.parents.length < 2);
    const failures = [];
    for (const { hash, subject } of commits) {
      const error = validateSubject(subject);
      if (error) failures.push(`${hash.slice(0, 12)} ${error}`);
    }
    if (failures.length) {
      console.error(`commit message check failed for ${argv[1]}:\n${failures.join("\n")}`);
      return 1;
    }
    console.log(`commit message check passed for ${commits.length} commit(s) in ${argv[1]}`);
    return 0;
  }

  const file = argv[0];
  if (!file) {
    console.error("usage: check-commit-message.mjs <msg-file> | --range <base>..<head>");
    return 2;
  }
  let branch = "";
  try {
    branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return 0; // detached or unavailable git info — do not block the commit
  }
  const forced = process.env.MULTICA_ENFORCE_COMMIT_MSG === "1";
  if (!branchEnforced(branch, { force: forced })) return 0;
  const subject = readFileSync(file, "utf8");
  const error = validateSubject(subject);
  if (error) {
    console.error(`commit message rejected on ${branch}: ${error}`);
    console.error(`expected format: VTX-<number> 【feat|fix|docs|refactor|perf|test|chore|style|ci|build】subject`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(run(process.argv.slice(2)));
}
