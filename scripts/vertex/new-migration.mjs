#!/usr/bin/env node
// Creates the two files of a new fork migration, numbered by the current UTC
// time so that two people cannot pick the same number.
//
//   node scripts/vertex/new-migration.mjs <snake_case_name>
//
// Exit codes: 0 created, 1 a migration with that timestamp exists, 2 usage
// error or the files could not be written.

import { execFileSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { GENERATOR, MIGRATIONS_DIR, utcTimestamp } from "./migration-names.mjs";

const NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

const HEADER = `-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).
`;

/** Writes both files and returns their paths relative to `root`. */
export function createMigration({ root, name, now = new Date() }) {
  if (!NAME.test(name)) throw new Error(`"${name}" is not a snake_case name (lower-case letters, digits, single underscores)`);
  const timestamp = utcTimestamp(now);
  const taken = readdirSync(join(root, MIGRATIONS_DIR)).find((file) => file.startsWith(`${timestamp}_`));
  if (taken) {
    throw Object.assign(new Error(`${MIGRATIONS_DIR}/${taken} already has this timestamp; run the command again`), {
      code: "EEXIST",
    });
  }
  const paths = ["up", "down"].map((direction) => `${MIGRATIONS_DIR}/${timestamp}_${name}.${direction}.sql`);
  writeFileSync(join(root, paths[0]), `${HEADER}\n`, { flag: "wx" });
  writeFileSync(join(root, paths[1]), `-- Reverts ${timestamp}_${name}.up.sql.\n${HEADER}\n`, { flag: "wx" });
  return paths;
}

function main(argv) {
  if (argv.length !== 1 || argv[0].startsWith("-")) {
    console.error(`Usage: ${GENERATOR}`);
    return 2;
  }
  try {
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
    console.log(createMigration({ root, name: argv[0] }).join("\n"));
    return 0;
  } catch (error) {
    console.error(`new-migration: ${error.message}`);
    return error.code === "EEXIST" ? 1 : 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
