#!/usr/bin/env node
/**
 * Keeps this fork's trims of upstream in place across upstream merges.
 * Everything it enforces is listed, with reasons, in scripts/vertex/trims.json.
 *
 *   node scripts/vertex/trims.mjs check [--tree <tree-ish>]
 *       Fail, listing every offending path, when a forbidden path is tracked
 *       or a forbidden reference is present. Without --tree it reads the
 *       index (so a merge in progress is checked too) and the working tree.
 *   node scripts/vertex/trims.mjs prune
 *       After `git merge`: `git rm -r --ignore-unmatch` every forbidden path,
 *       which also resolves modify/delete conflicts on them. Then report the
 *       forbidden references that still need a hand edit.
 *   node scripts/vertex/trims.mjs precheck <ref> [--json]
 *       Before merging <ref>: a trial `git merge-tree` of HEAD and <ref>,
 *       with each conflict classified, the forbidden paths the merge would
 *       bring back, and upstream migrations whose number is used here. It
 *       changes no ref, the index or the working tree (merge-tree only adds
 *       unreferenced objects to the object store).
 *   node scripts/vertex/trims.mjs classify <path>...
 *       Classify paths (for example the unmerged ones after `git merge`).
 *   node scripts/vertex/trims.mjs drift <ref>
 *       Fail, listing them, when files in the directories kept identical to
 *       upstream differ between <ref> and the working tree.
 *
 * The repository is the one containing the current directory; the manifest
 * is always the one next to this script.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const MANIFEST_PATH = join(import.meta.dirname, "trims.json");

export function loadManifest(path = MANIFEST_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Glob to RegExp: `**` spans directories, `*` and `?` stay within one. */
export function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        out += "(?:.*/)?";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (c === "*") {
      out += "[^/]*";
    } else if (c === "?") {
      out += "[^/]";
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`);
}

export function matchesAny(path, globs) {
  return globs.some((glob) => globToRegExp(glob).test(path));
}

export function isUnder(path, root) {
  return path === root || path.startsWith(`${root}/`);
}

export function forbiddenPathOf(manifest, path) {
  return manifest.forbiddenPaths.find((entry) => isUnder(path, entry.path)) ?? null;
}

/**
 * Every violation among `files`, read through `read(path)` (which returns
 * the content, or null when it cannot be read).
 */
export function findViolations(manifest, files, read) {
  const violations = [];
  for (const path of [...new Set(files)].sort()) {
    const trimmed = forbiddenPathOf(manifest, path);
    if (trimmed) {
      violations.push({ kind: "path", path, rule: trimmed.path, reason: trimmed.reason });
      continue;
    }
    for (const ref of manifest.forbiddenReferences) {
      if (!matchesAny(path, ref.include)) continue;
      const content = read(path);
      if (content == null) continue;
      const pattern = new RegExp(ref.pattern, "gm");
      for (const match of content.matchAll(pattern)) {
        const line = content.slice(0, match.index).split("\n").length;
        violations.push({ kind: "reference", path, line, rule: ref.id, reason: ref.reason });
      }
    }
  }
  return violations;
}

export function formatViolations(violations) {
  return violations
    .map((v) =>
      v.kind === "path"
        ? `  ${v.path}  [forbidden path ${v.rule}] ${v.reason}`
        : `  ${v.path}:${v.line}  [${v.rule}] ${v.reason}`,
    )
    .join("\n");
}

/** CLASS of a conflicted path: TRIM, GENERATED, MIGRATION, DOC-LOCALE or FEATURE. */
export function classifyPath(manifest, path, violatesReference = () => false) {
  if (forbiddenPathOf(manifest, path) || violatesReference(path)) return "TRIM";
  for (const entry of manifest.conflictClasses) {
    if (matchesAny(path, entry.paths)) return entry.class;
  }
  return "FEATURE";
}

// --- git helpers -----------------------------------------------------------

function git(cwd, args, options = {}) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...options });
}

function splitZ(text) {
  return text.split("\0").filter(Boolean);
}

export function repoRoot(cwd = process.cwd()) {
  return git(cwd, ["rev-parse", "--show-toplevel"]).trim();
}

export function indexFiles(root) {
  return [...new Set(splitZ(git(root, ["ls-files", "-z"])))];
}

function workingTreeReader(root) {
  return (path) => {
    const full = join(root, path);
    return existsSync(full) ? readFileSync(full, "utf8") : null;
  };
}

function treeFiles(root, tree) {
  return splitZ(git(root, ["ls-tree", "-r", "-z", "--name-only", tree]));
}

function treeReader(root, tree) {
  return (path) => {
    const result = spawnSync("git", ["cat-file", "blob", `${tree}:${path}`], { cwd: root, encoding: "utf8" });
    return result.status === 0 ? result.stdout : null;
  };
}

export function checkIndex(root, manifest = loadManifest()) {
  return findViolations(manifest, indexFiles(root), workingTreeReader(root));
}

export function checkTree(root, tree, manifest = loadManifest()) {
  return findViolations(manifest, treeFiles(root, tree), treeReader(root, tree));
}

/** Remove every forbidden path from the index and working tree. */
export function prune(root, manifest = loadManifest()) {
  const before = indexFiles(root);
  const removed = before.filter((path) => forbiddenPathOf(manifest, path));
  for (const entry of manifest.forbiddenPaths) {
    git(root, ["rm", "-r", "-q", "-f", "--ignore-unmatch", "--", `:(literal)${entry.path}`]);
  }
  return [...new Set(removed)].sort();
}

function migrationNumber(path) {
  const match = /^server\/migrations\/(\d+)_/.exec(path);
  return match ? match[1] : null;
}

/** A trial merge of HEAD and `ref`; touches no ref, index or working tree. */
export function precheck(root, ref, manifest = loadManifest()) {
  const head = git(root, ["rev-parse", "--verify", "HEAD^{commit}"]).trim();
  const theirs = git(root, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
  const base = git(root, ["merge-base", head, theirs]).trim();

  const result = spawnSync("git", ["merge-tree", "--write-tree", "--no-messages", "-z", head, theirs], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  // merge-tree exits 0 for a clean merge and 1 for conflicts; anything else
  // is a failure to merge at all.
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`git merge-tree failed (${result.status}): ${result.stderr}`);
  }
  const [tree, ...entries] = splitZ(result.stdout.split("\0\0")[0]);
  const stages = new Map();
  for (const entry of entries) {
    const tab = entry.indexOf("\t");
    const [, , stage] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    if (!stages.has(path)) stages.set(path, new Set());
    stages.get(path).add(stage);
  }

  const referenceViolations = checkTree(root, tree, manifest).filter((v) => v.kind === "reference");
  const violatesReference = (path) => referenceViolations.some((v) => v.path === path);

  const conflicts = [...stages.entries()]
    .map(([path, set]) => ({
      path,
      // A side that is missing a stage deleted the file.
      type: set.has("2") && set.has("3") ? "content" : set.has("1") ? "modify/delete" : "add/add",
      class: classifyPath(manifest, path, violatesReference),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  const conflicted = new Set(stages.keys());
  const resurrected = treeFiles(root, tree).filter((path) => forbiddenPathOf(manifest, path));
  const silentlyReAdded = resurrected.filter((path) => !conflicted.has(path));

  const added = splitZ(git(root, ["diff", "--name-only", "-z", "--diff-filter=A", base, theirs, "--", "server/migrations"]));
  const ours = splitZ(git(root, ["ls-tree", "-r", "-z", "--name-only", head, "--", "server/migrations"]));
  // One entry per migration (its up and down files share a stem).
  const stem = (path) => path.replace(/\.(?:up|down)\.sql$/, "");
  const oursByNumber = new Map();
  for (const path of ours) {
    const number = migrationNumber(path);
    if (!number) continue;
    const stems = oursByNumber.get(number) ?? new Set();
    stems.add(stem(path));
    oursByNumber.set(number, stems);
  }
  const migrations = [...new Set(added.filter((path) => migrationNumber(path)).map(stem))].sort().map((name) => ({
    path: name,
    collidesWith: [...(oursByNumber.get(migrationNumber(name)) ?? [])].filter((other) => other !== name).sort(),
  }));

  // Three- and four-digit numbers are upstream's; the fork's Go lint holds the
  // highest one merged so far.
  const highestUpstreamMigration = splitZ(git(root, ["ls-tree", "-r", "-z", "--name-only", theirs, "--", "server/migrations"]))
    .map(migrationNumber)
    .filter((number) => number && number.length <= 4)
    .reduce((highest, number) => Math.max(highest, Number(number)), 0);

  const forkEditsInUpstreamOnlyDirs = manifest.mustMatchUpstream.flatMap((entry) =>
    splitZ(git(root, ["diff", "--name-only", "-z", base, head, "--", entry.path])),
  );

  return {
    head,
    ref: theirs,
    base,
    tree,
    conflicts,
    silentlyReAdded,
    referenceViolations,
    migrations,
    highestUpstreamMigration,
    forkEditsInUpstreamOnlyDirs,
  };
}

export function formatPrecheck(report, manifest = loadManifest()) {
  const lines = [];
  lines.push(`Trial merge of ${report.ref.slice(0, 12)} into HEAD ${report.head.slice(0, 12)} (base ${report.base.slice(0, 12)})`);
  lines.push("");
  lines.push(`Conflicts: ${report.conflicts.length}`);
  const classes = ["TRIM", "GENERATED", "MIGRATION", "DOC-LOCALE", "FEATURE"];
  for (const cls of classes) {
    const items = report.conflicts.filter((c) => c.class === cls);
    if (!items.length) continue;
    const hint =
      cls === "TRIM"
        ? "Run `scripts/vertex/upstream-merge.sh post`: forbidden paths are removed, references are fixed by hand."
        : cls === "FEATURE"
          ? "Real conflicts: resolve by hand."
          : manifest.conflictClasses.find((c) => c.class === cls)?.hint;
    lines.push(`  ${cls} (${items.length})${hint ? ` — ${hint}` : ""}`);
    for (const item of items) lines.push(`    ${item.path}${item.type === "content" ? "" : `  (${item.type})`}`);
  }
  lines.push("");
  lines.push(`Forbidden paths the merge would add without a conflict: ${report.silentlyReAdded.length}`);
  for (const path of report.silentlyReAdded) lines.push(`  ${path}`);
  lines.push("");
  lines.push(`Forbidden references in the merged result: ${report.referenceViolations.length}`);
  if (report.referenceViolations.length) lines.push(formatViolations(report.referenceViolations));
  lines.push("");
  const colliding = report.migrations.filter((m) => m.collidesWith.length);
  lines.push(`Upstream migrations added: ${report.migrations.length}, number already used here: ${colliding.length}`);
  for (const item of colliding) lines.push(`  ${item.path}  (here: ${item.collidesWith.join(", ")})`);
  if (report.migrations.length) {
    lines.push(
      `  After merging, set lastMergedUpstreamNumber in server/internal/migrations/migrations_lint_fork_test.go to ${report.highestUpstreamMigration}.`,
    );
  }
  if (report.forkEditsInUpstreamOnlyDirs.length) {
    lines.push("");
    lines.push("Fork edits in directories that must stay identical to upstream:");
    for (const path of report.forkEditsInUpstreamOnlyDirs) lines.push(`  ${path}`);
  }
  return lines.join("\n");
}

// --- CLI -------------------------------------------------------------------

function main(argv) {
  const [command, ...args] = argv;
  const root = repoRoot();
  const manifest = loadManifest();
  switch (command) {
    case "check": {
      const treeAt = args.indexOf("--tree");
      const violations = treeAt >= 0 ? checkTree(root, args[treeAt + 1], manifest) : checkIndex(root, manifest);
      if (violations.length) {
        console.error(`Trimmed upstream content is back (${violations.length}); see scripts/vertex/trims.json:`);
        console.error(formatViolations(violations));
        console.error("Remove forbidden paths with `node scripts/vertex/trims.mjs prune`; edit references by hand.");
        return 1;
      }
      console.log("No trimmed upstream content is present.");
      return 0;
    }
    case "prune": {
      const removed = prune(root, manifest);
      console.log(removed.length ? `Removed ${removed.length} forbidden path(s):` : "No forbidden paths to remove.");
      for (const path of removed) console.log(`  ${path}`);
      const left = checkIndex(root, manifest);
      if (left.length) {
        console.error("Forbidden references left to edit by hand:");
        console.error(formatViolations(left));
        return 1;
      }
      return 0;
    }
    case "precheck": {
      const ref = args.find((arg) => !arg.startsWith("--"));
      if (!ref) {
        console.error("usage: trims.mjs precheck <ref> [--json]");
        return 2;
      }
      const report = precheck(root, ref, manifest);
      console.log(args.includes("--json") ? JSON.stringify(report, null, 2) : formatPrecheck(report, manifest));
      return 0;
    }
    case "classify": {
      const read = workingTreeReader(root);
      const violations = findViolations(manifest, args, read).filter((v) => v.kind === "reference");
      for (const path of args) {
        console.log(`${classifyPath(manifest, path, (p) => violations.some((v) => v.path === p))}\t${path}`);
      }
      return 0;
    }
    case "drift": {
      if (!args[0]) {
        console.error("usage: trims.mjs drift <ref>");
        return 2;
      }
      const drift = manifest.mustMatchUpstream.flatMap((entry) =>
        splitZ(git(root, ["diff", "--name-only", "-z", args[0], "--", entry.path])),
      );
      if (drift.length) {
        for (const path of drift) console.log(`  ${path}`);
        console.log(`Take upstream's version: git checkout ${args[0]} -- <path>`);
        return 1;
      }
      console.log("identical");
      return 0;
    }
    default:
      console.error(
        "usage: trims.mjs check [--tree <tree-ish>] | prune | precheck <ref> [--json] | classify <path>... | drift <ref>",
      );
      return 2;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
