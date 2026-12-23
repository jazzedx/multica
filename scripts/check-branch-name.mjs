#!/usr/bin/env node
/**
 * Checks a branch name against the remote pre-receive hook's naming spec.
 *
 * The hook rejects a non-conforming name without printing the rule, so the only
 * way to discover a name is wrong is a failed push. This reproduces the spec
 * locally so a name can be judged before it is pushed, and so the rule has one
 * versioned home in the repository instead of living only in the hook.
 *
 * Spec: `<user>/fea_<identifier>`
 *   - all lowercase, no hyphen anywhere (the user segment included)
 *   - whole name <= 15 characters, counting `user/`, the `/` and every `_`
 *   - at most 6 underscores in the whole name
 *   - the user segment is `git config user.name` verbatim
 *   - len(identifier) <= 10 - len(user.name); the 10 already covers `user/` and `fea_`
 *
 * Run: node scripts/check-branch-name.mjs [<branch>] [--user <name>]
 *      node scripts/check-branch-name.mjs --suggest <issue-id> [--user <name>]
 */

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export const MAX_LENGTH = 15;
export const MAX_UNDERSCORES = 6;
export const PREFIX = "fea_";

/** Characters a name may use once it is lowercase and hyphen-free. */
const ALLOWED = /^[a-z0-9_]+$/;

/** len(identifier) budget: the 10 already covers `<user>/` and `fea_`. */
export function identifierBudget(userName) {
  return 10 - userName.length;
}

/**
 * Every clause the name breaks, in the order a reader would fix them.
 * An empty array means the remote hook accepts the name.
 */
export function checkBranchName(name, userName) {
  const problems = [];

  if (typeof name !== "string" || name.length === 0) {
    return ["the branch name is empty."];
  }
  if (name !== name.toLowerCase()) {
    problems.push("the whole name must be lowercase, the user segment included.");
  }
  if (name.includes("-")) {
    problems.push("a hyphen is not allowed anywhere, the user segment included.");
  }

  const segments = name.split("/");
  if (segments.length !== 2) {
    problems.push(`the name must be exactly \`<user>/${PREFIX}<identifier>\`; found ${segments.length - 1} slash(es).`);
    return problems;
  }

  const [user, rest] = segments;
  if (user !== userName) {
    problems.push(`the user segment must be \`git config user.name\` verbatim: expected \`${userName}/\`, got \`${user}/\`.`);
  }
  if (!ALLOWED.test(user)) {
    problems.push(`the user segment may only use lowercase letters, digits and underscore; got \`${user}\`.`);
  }
  if (!rest.startsWith(PREFIX)) {
    problems.push(`the second segment must start with \`${PREFIX}\`; got \`${rest}\`.`);
    return problems;
  }

  const identifier = rest.slice(PREFIX.length);
  if (identifier.length === 0) {
    problems.push(`the identifier after \`${PREFIX}\` is empty.`);
  } else if (!ALLOWED.test(identifier)) {
    problems.push(
      `the identifier may only use lowercase letters, digits and underscore; got \`${identifier}\`.`,
    );
  }

  if (name.length > MAX_LENGTH) {
    problems.push(`the whole name is ${name.length} characters, over the ${MAX_LENGTH} limit.`);
  }
  const underscores = name.split("_").length - 1;
  if (underscores > MAX_UNDERSCORES) {
    problems.push(`the name has ${underscores} underscores, over the ${MAX_UNDERSCORES} limit.`);
  }

  const budget = identifierBudget(userName);
  if (budget < 1) {
    problems.push(
      `\`${userName}/\` leaves no room for an identifier: the budget is 10 - ${userName.length} = ${budget}.`,
    );
  } else if (identifier.length > budget) {
    problems.push(
      `the identifier \`${identifier}\` is ${identifier.length} characters, over the budget of ` +
        `10 - ${userName.length} = ${budget}.`,
    );
  }

  return problems;
}

/** A stable 2-character hash, so two truncated identifiers do not collide. */
function shortHash(text) {
  return createHash("sha256").update(text).digest("hex").slice(0, 2);
}

function firstLegal(userName, identifier, taken) {
  let suffix = 1;
  for (;;) {
    const candidate = `${userName}/${PREFIX}${identifier}${suffix === 1 ? "" : `_${suffix}`}`;
    if (!taken.has(candidate) && checkBranchName(candidate, userName).length === 0) return candidate;
    suffix += 1;
    if (suffix > 99) return null;
  }
}

/**
 * A conforming name for an issue, degrading in the order the spec prescribes:
 * lowercase and de-hyphenate, then the bare issue number, then truncate to the
 * budget with a 2-character hash, then a `_2` / `_3` suffix on a collision.
 *
 * Returns null when the user name leaves no budget at all.
 */
export function suggestBranchName(issueId, userName, taken = new Set()) {
  const budget = identifierBudget(userName);
  if (budget < 1) return null;

  const normalized = issueId.toLowerCase().replaceAll("-", "");
  const bareNumber = normalized.replace(/\D/g, "");
  const truncated = normalized.slice(0, Math.max(0, budget - 2)) + shortHash(normalized);

  for (const identifier of [normalized, bareNumber, truncated]) {
    if (identifier.length === 0 || identifier.length > budget) continue;
    const name = firstLegal(userName, identifier, taken);
    if (name !== null) return name;
  }
  return null;
}

function gitUserName() {
  try {
    return execFileSync("git", ["config", "user.name"], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

const RULE = [
  `Format: <user>/${PREFIX}<identifier>`,
  "  - all lowercase, no hyphen anywhere (the user segment included)",
  `  - whole name <= ${MAX_LENGTH} characters, counting \`user/\`, the \`/\` and every \`_\``,
  `  - at most ${MAX_UNDERSCORES} underscores in the whole name`,
  "  - the user segment is `git config user.name` verbatim",
  "  - len(identifier) <= 10 - len(user.name); the 10 already covers `user/` and `fea_`",
].join("\n");

function examples(userName) {
  const legal = suggestBranchName("MULT-5", userName) ?? `${userName}/${PREFIX}`;
  return [`  legal:   ${legal}`, `  illegal: fix/MULT-5-vitest-timeouts  (uppercase, hyphen, wrong prefix)`].join("\n");
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const index = args.indexOf(name);
    return index === -1 ? null : args[index + 1];
  };
  const userName = flag("--user") ?? gitUserName();
  const suggest = flag("--suggest");

  if (!userName) {
    console.error("Could not read `git config user.name`; pass --user <name>.");
    process.exit(1);
  }

  if (suggest !== null) {
    const name = suggestBranchName(suggest, userName);
    if (name === null) {
      console.error(`No conforming name exists for user \`${userName}\`.\n\n${RULE}`);
      process.exit(1);
    }
    console.log(name);
    process.exit(0);
  }

  const branch = args.find((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--user") ?? "";
  const problems = checkBranchName(branch, userName);
  if (problems.length > 0) {
    console.error(`Branch name \`${branch}\` does not conform to the naming specification:\n`);
    for (const problem of problems) console.error(`  - ${problem}`);
    console.error(`\n${RULE}\n\n${examples(userName)}`);
    process.exit(1);
  }
  console.log(`Branch name \`${branch}\` conforms to the naming specification.`);
}
