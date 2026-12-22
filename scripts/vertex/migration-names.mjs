// How the fork's migrations are named, shared by the generator
// (scripts/vertex/new-migration.mjs) and the check that refuses anything else
// (scripts/check-migration-numbers.mjs). Rules and reasons:
// docs/upstream-merge.zh.md.

export const MIGRATIONS_DIR = "server/migrations";
export const RENAMES_FILE = "server/cmd/migrate/renamed_migrations_fork.go";
export const GENERATOR = "node scripts/vertex/new-migration.mjs <snake_case_name>";

const DAY_MS = 24 * 60 * 60 * 1000;

/** `date` as YYYYMMDDHHMMSS in UTC. */
export function utcTimestamp(date) {
  return date.toISOString().replace(/\D/g, "").slice(0, 14);
}

/**
 * What is wrong with the prefix of a migration the fork adds, or null.
 * `stem` is the file name without `.up.sql`.
 */
export function timestampProblem(stem, now = new Date()) {
  const match = /^(\d{14})_./.exec(stem);
  if (!match) return "does not start with a 14-digit UTC timestamp (YYYYMMDDHHMMSS_)";
  const [year, month, day, hour, minute, second] = match[1].match(/^\d{4}|\d{2}/g).map(Number);
  // Date.UTC carries an impossible field over (30 February is 2 March), so
  // only a real time comes back unchanged.
  const time = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (utcTimestamp(time) !== match[1]) return `starts with ${match[1]}, which is not a real UTC date and time`;
  if (time.getTime() > now.getTime() + DAY_MS) return `starts with ${match[1]}, which is more than a day in the future`;
  return null;
}

/** The entries of the runner's table of renamed migrations: old name to current name. */
export function parseRenames(goSource) {
  return new Map([...goSource.matchAll(/^\s*"(\d+_\w+)":\s*"(\d+_\w+)",/gm)].map(([, old, current]) => [old, current]));
}
