#!/usr/bin/env node
// Fails when a branch adds a migration whose numeric prefix is already taken
// on the base branch, or by another migration the same branch adds.
//
// TestMigrationNumericPrefixesAreUnique checks the same rule, but a PR's CI
// runs it only against the main of the moment it was pushed. When main later
// gains a migration with the same number there is no textual conflict, the
// PR stays green, and merging it turns main red (MUL-9832). So run this
// against a freshly fetched main right before merging. The migration-numbers
// workflow also re-runs it for every open PR whenever main gains a migration
// and posts the result as a commit status on each PR head.
//
// The check models the merge result: the base's migrations, minus the ones
// the branch deleted since it forked, plus the ones it added.
//
// In this fork a migration the branch adds must also be numbered by a UTC
// timestamp (scripts/vertex/new-migration.mjs creates one): the next free
// number is what upstream takes next. Two kinds of file are exempt:
// - upstream's own, during an upstream merge: with --upstream <ref> an added
//   migration that exists under the same name at that ref is accepted;
// - a renamed one: the runner's table of renames (RENAMES_FILE) maps a name
//   the branch removed to the new one. It is reported apart from the added
//   ones, and a number it already shared under the old name is no collision.
//
// A migration that existed when the branch forked must still be there, or be
// an old name in that table: databases know a migration by its file name and
// would run a renamed one again.
//
// Usage:
//   git fetch origin vertex-dev
//   node scripts/check-migration-numbers.mjs [--base origin/vertex-dev] [--head HEAD]
//        [--upstream <ref>] [--json]
//
// Exit codes: 0 nothing wrong, 1 a collision, a refused number or a merged
// migration that is gone, 2 the check could not run.

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { GENERATOR, MIGRATIONS_DIR, parseRenames, RENAMES_FILE, timestampProblem, utcTimestamp } from "./vertex/migration-names.mjs";

// Mirrors firstUniqueMigrationNumber in migrations_lint_test.go: earlier
// numbers carry historical duplicates.
const FIRST_UNIQUE_MIGRATION_NUMBER = 129;

export function migrationNumber(stem) {
  const match = /^(\d+)_/.exec(stem);
  return match ? Number(match[1]) : null;
}

// Each argument is the list of migration stems (file names without
// `.up.sql`) present at that commit. `renames` maps old names to new ones.
export function findMigrationCollisions({ base, head, mergeBase, upstream = [], renames = new Map(), now = new Date() }) {
  const headStems = new Set(head);
  const mergeBaseStems = new Set(mergeBase);
  const appeared = [...headStems].filter((stem) => !mergeBaseStems.has(stem)).sort();
  const appearedStems = new Set(appeared);
  const deleted = new Set([...mergeBaseStems].filter((stem) => !headStems.has(stem)));
  const merged = new Set([...base.filter((stem) => !deleted.has(stem)), ...appeared]);
  const formerName = new Map(
    [...renames].filter(([old, stem]) => deleted.has(old) && appearedStems.has(stem)).map(([old, stem]) => [stem, old]),
  );
  const added = appeared.filter((stem) => !formerName.has(stem));
  const addedStems = new Set(added);
  const sharedNumberBefore = (a, b) =>
    formerName.has(a) && formerName.has(b) && migrationNumber(formerName.get(a)) === migrationNumber(formerName.get(b));

  const stemsByNumber = new Map();
  for (const stem of merged) {
    const number = migrationNumber(stem);
    if (number === null) continue;
    stemsByNumber.set(number, [...(stemsByNumber.get(number) ?? []), stem]);
  }

  const collisions = [];
  for (const stem of appeared) {
    const number = migrationNumber(stem);
    if (number === null || number < FIRST_UNIQUE_MIGRATION_NUMBER) continue;
    const others = stemsByNumber.get(number).filter(
      (other) =>
        other !== stem &&
        !sharedNumberBefore(stem, other) &&
        // Between a deployed migration and a new one, only the new one moves.
        !(formerName.has(stem) && addedStems.has(other)),
    );
    if (others.length === 0) continue;
    collisions.push({
      stem,
      number,
      conflictsWith: others.sort().map((other) => ({ stem: other, addedByHead: appearedStems.has(other) })),
    });
  }

  const removed = [...deleted].filter((stem) => !renames.has(stem)).sort();

  const upstreamStems = new Set(upstream);
  const misnumbered = added
    .filter((stem) => !upstreamStems.has(stem))
    .map((stem) => ({ stem, problem: timestampProblem(stem, now) }))
    .filter(({ problem }) => problem);

  // One free timestamp per file to rename, a second apart.
  const suggestions = new Map();
  let time = now.getTime();
  for (const refused of [...collisions, ...misnumbered]) {
    if (!suggestions.has(refused.stem)) {
      while (stemsByNumber.has(Number(utcTimestamp(new Date(time))))) time += 1000;
      suggestions.set(refused.stem, Number(utcTimestamp(new Date(time))));
      time += 1000;
    }
    refused.suggestedNumber = suggestions.get(refused.stem);
  }

  return { added, renamed: [...formerName.keys()], collisions, misnumbered, removed };
}

export function checkRefs({ base, head, upstream, cwd }) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const stemsAt = (ref) =>
    git("ls-tree", "--name-only", ref, "--", `${MIGRATIONS_DIR}/`)
      .split("\n")
      .filter((path) => path.endsWith(".up.sql"))
      .map((path) => path.slice(MIGRATIONS_DIR.length + 1, -".up.sql".length));
  const mergeBase = git("merge-base", base, head).trim();
  const stems = { base: stemsAt(base), head: stemsAt(head), mergeBase: stemsAt(mergeBase) };
  // Only a branch that removed a migration can have renamed one. Skipping the
  // read otherwise spares a blobless clone from fetching the table.
  const headStems = new Set(stems.head);
  const mayRename = stems.mergeBase.some((stem) => !headStems.has(stem)) && git("ls-tree", head, "--", RENAMES_FILE) !== "";
  return findMigrationCollisions({
    ...stems,
    // ls-tree lists nothing for a ref without migrations; an unknown ref throws.
    upstream: upstream ? stemsAt(upstream) : [],
    renames: mayRename ? parseRenames(git("show", `${head}:${RENAMES_FILE}`)) : new Map(),
  });
}

// Leaves out the suggested number on purpose: it moves with the clock, and the
// open-PR sweep reposts a status only when this text changes.
export function summarize(collisions, baseLabel, misnumbered = [], removed = []) {
  if (removed.length > 0) {
    return `${removed.length} merged migration(s) renamed or removed; restore them and add a new migration instead`;
  }
  if (collisions.length > 0) {
    const numbers = [...new Set(collisions.map((collision) => collision.number))];
    const verb = numbers.length === 1 ? "is" : "are";
    return `Migration ${numbers.join(", ")} ${verb} already taken on ${baseLabel}; use a new UTC timestamp`;
  }
  if (misnumbered.length > 0) {
    return `${misnumbered.length} new migration(s) not numbered by a valid UTC timestamp; use scripts/vertex/new-migration.mjs`;
  }
  return `Migration numbers are free on ${baseLabel}`;
}

function main(argv) {
  // This fork integrates on vertex-dev and has no main branch on origin.
  const base = readFlag(argv, "--base") ?? "origin/vertex-dev";
  const head = readFlag(argv, "--head") ?? "HEAD";
  const json = argv.includes("--json");
  const upstream = readFlag(argv, "--upstream");
  if (argv.includes("--upstream") && !upstream) {
    console.error("--upstream needs the ref being merged, for example --upstream v0.18.0");
    return 2;
  }

  let result;
  try {
    result = checkRefs({ base, head, upstream });
  } catch (error) {
    console.error(`Could not compare migrations between ${base} and ${head}: ${error.stderr?.trim() || error.message}`);
    return 2;
  }
  const { added, renamed, collisions, misnumbered, removed } = result;
  const misnamed = collisions.length + misnumbered.length > 0;
  const failed = misnamed || removed.length > 0;

  if (json) {
    console.log(JSON.stringify({ base, head, ...result, summary: summarize(collisions, base, misnumbered, removed) }));
    return failed ? 1 : 0;
  }

  if (renamed.length > 0) console.log(`${renamed.length} migration(s) renamed, as listed in ${RENAMES_FILE}.`);
  if (!failed) {
    console.log(
      added.length === 0
        ? `No migrations added against ${base}.`
        : `${added.length} added migration(s) have valid numbers that are free on ${base}.`,
    );
    return 0;
  }

  const report = (stem, message) =>
    console.log(process.env.GITHUB_ACTIONS ? `::error file=${MIGRATIONS_DIR}/${stem}.up.sql::${message}` : `  ${message}`);
  for (const stem of removed) {
    report(stem, `${stem} was already merged but is missing here; a merged migration is never renamed or removed. Restore it and add a new migration instead`);
  }
  const suggestedStem = (stem, number) => `${number}_${stem.replace(/^\d+_/, "")}`;
  for (const { stem, number, conflictsWith, suggestedNumber } of collisions) {
    const owners = conflictsWith
      .map((other) => (other.addedByHead ? `${other.stem} (also added here)` : other.stem))
      .join(", ");
    report(stem, `${stem} uses migration number ${number}, already taken by ${owners}; rename it to ${suggestedStem(stem, suggestedNumber)}`);
  }
  const colliding = new Set(collisions.map(({ stem }) => stem));
  for (const { stem, problem, suggestedNumber } of misnumbered) {
    if (colliding.has(stem)) continue;
    report(stem, `${stem} ${problem}; rename it to ${suggestedStem(stem, suggestedNumber)}`);
  }
  if (removed.length > 0) {
    console.error(
      [
        "",
        "Deployed databases record a migration by its file name, so they would run a",
        "renamed one again. If an upstream merge renames a migration, keep upstream's",
        `new name and list the old one in ${RENAMES_FILE}.`,
      ].join("\n"),
    );
  }
  if (!misnamed) return 1;
  console.error(
    [
      "",
      "New migrations in this fork are numbered by the UTC time they were created,",
      "never by the next number. Create them with",
      `  ${GENERATOR}`,
      "For files that already exist, rename both the .up.sql and the .down.sql and",
      "every reference to the version (such as the index cleanups in",
      `server/cmd/migrate/index_cleanups_fork.go), then fetch ${base} again and`,
      "rerun this check. A migration that is already on the base branch keeps its",
      "name. When merging an upstream release, pass the merged ref so that",
      "upstream's own migrations are accepted: --upstream <ref>.",
    ].join("\n"),
  );
  return 1;
}

function readFlag(argv, name) {
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : undefined;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
