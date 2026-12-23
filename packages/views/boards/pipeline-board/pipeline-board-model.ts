// @vitest-environment node

import type { OriginTotals, Repository, RepositoryActivity } from "@multica/core/resources";

export const PIPELINE_AGGREGATE_REPO_NAMES = ["ps-vertex-solution"];

/** Repository names containing `multica` (case-insensitive) are Vertex Multica's own repo. */
export function isMulticaRepo(name: string): boolean {
  return name.toLowerCase().includes("multica");
}

/**
 * The overview's version card is about the Multica deployment. With all
 * repositories selected it shows when the workspace has the multica repo, and
 * is called after the product then; with one repository selected it shows only
 * for the multica repo itself (another repository has no deployments).
 */
export function versionCardState(
  repositories: ReadonlyArray<{ id: string; name: string }>,
  repositoryId: string | null,
): { show: boolean; multicaTitle: boolean } {
  const selected = repositories.find((repo) => repo.id === repositoryId) ?? null;
  const hasMulticaRepo = repositories.some((repo) => isMulticaRepo(repo.name));
  return {
    show: !selected || isMulticaRepo(selected.name),
    multicaTitle: selected ? isMulticaRepo(selected.name) : hasMulticaRepo,
  };
}
export const SLOW_MERGE_HOURS = 72;
const TASK_ID_RE = /\b[a-z][a-z0-9]{0,9}-\d+\b/gi;

export type PipelineDayRange = 7 | 30;

export function sortedReadyRepositories(repositories: Repository[]) {
  return repositories
    .filter((repo) => repo.status === "ready")
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Repository names that occur more than once, where the name alone is ambiguous. */
export function ambiguousRepositoryNames(repositories: Repository[]): Set<string> {
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const repo of repositories) {
    if (seen.has(repo.name)) duplicated.add(repo.name);
    else seen.add(repo.name);
  }
  return duplicated;
}

/**
 * Commit origin as the board shows it. `null` means the backend did not
 * classify the row (older backend, upstream commit or empty value): the UI
 * renders "—" and never guesses.
 */
export type PipelineOrigin = "multica" | "multica_inferred" | "ai_outside" | "other";
export const PIPELINE_ORIGINS: readonly PipelineOrigin[] = [
  "multica",
  "multica_inferred",
  "ai_outside",
  "other",
];

export function normalizeOrigin(origin: string | null | undefined): PipelineOrigin | null {
  return PIPELINE_ORIGINS.find((value) => value === origin) ?? null;
}

/** Produced through a Multica task, with or without a recorded push. */
export function isMulticaOrigin(origin: PipelineOrigin | null): boolean {
  return origin === "multica" || origin === "multica_inferred";
}

/**
 * The board shows exactly two commit families: produced through Multica, or
 * not. Everything without Multica push/task evidence (including AI work that
 * bypassed the platform and plain commits) is the second family, so the
 * confirmed/inferred and AI-outside nuances stay in the data but collapse to
 * these two for the board.
 */
export type DisplayOrigin = "multica" | "other";
export const DISPLAY_ORIGINS: readonly DisplayOrigin[] = ["multica", "other"];

export function displayOrigin(origin: PipelineOrigin | null): DisplayOrigin {
  return isMulticaOrigin(origin) ? "multica" : "other";
}

export type OriginShare = {
  /** (multica + multica_inferred) / scope, in whole percent. */
  pct: number | null;
  /** multica / scope: the part backed by a recorded push. */
  confirmedPct: number | null;
};

export function originShare(origin: OriginTotals | null | undefined): OriginShare {
  if (!origin || origin.scope <= 0) return { pct: null, confirmedPct: null };
  const percent = (part: number) => Math.round((part / origin.scope) * 100);
  return {
    pct: percent(origin.multica + origin.multica_inferred),
    confirmedPct: percent(origin.multica),
  };
}

export type PipelineDayBucket = {
  date: string;
  commits: number;
  merges: number;
  origin: OriginTotals | null;
};

export type PipelineMergeRow = {
  key: string;
  number: number;
  title: string;
  createdAt: string | null;
  mergedAt: string;
  /** Git author name; for agent merges this is the member the agent worked through. */
  author: string;
  origin: PipelineOrigin | null;
  additions: number | null;
  deletions: number | null;
  taskId: string | null;
  waitHours: number | null;
  repositoryId?: string;
  repositoryName?: string;
  repositoryProvider?: string;
};

export type PipelineCommitRow = {
  key: string;
  sha: string;
  shortSha: string;
  subject: string;
  /** Git author name, shown as text. */
  author: string;
  origin: PipelineOrigin | null;
  isMerge: boolean;
  upstream: boolean;
  additions: number | null;
  deletions: number | null;
  taskId: string | null;
  committedAt: string;
  repositoryId?: string;
  repositoryName?: string;
  repositoryProvider?: string;
};

export type PipelineOpenRow = {
  key: string;
  number: number;
  title: string;
  author: string;
  origin: PipelineOrigin | null;
  createdAt: string;
  waitHours: number;
  taskId: string | null;
  additions: number | null;
  deletions: number | null;
  repositoryName?: string;
  repositoryProvider?: string;
};

type MergeRecord = RepositoryActivity["merges"][number];
type CommitRecord = RepositoryActivity["commits"][number];

/**
 * The first task id in `text` under the workspace's issue prefix. Without a
 * known prefix (another workspace's, or before the workspace has loaded)
 * nothing is linked: guessing a namespace would attribute commits to tasks
 * that are not this workspace's.
 */
export function extractTaskId(text: string, prefix?: string | null): string | null {
  if (!prefix) return null;
  const key = `${prefix.toUpperCase()}-`;
  for (const id of text.match(TASK_ID_RE) ?? []) {
    const candidate = id.toUpperCase();
    if (candidate.startsWith(key)) return candidate;
  }
  return null;
}

export function resolveTaskId(merge: { title: string; branch?: string | null }, prefix?: string | null): string | null {
  return extractTaskId(merge.title, prefix) ?? (merge.branch ? extractTaskId(merge.branch, prefix) : null);
}

export function computeWaitHours(
  createdIso: string | null | undefined,
  endIso: string | null | undefined,
): number | null {
  if (!createdIso || !endIso || createdIso.startsWith("0001-01-01")) return null;
  const start = Date.parse(createdIso);
  const end = Date.parse(endIso);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return (end - start) / 3_600_000;
}

export function pickPipelineRepos(repositories: Repository[]) {
  const ready = sortedReadyRepositories(repositories);
  const primary =
    ready.find((repo) =>
      PIPELINE_AGGREGATE_REPO_NAMES.some((name) => repo.name.toLowerCase().includes(name)),
    ) ??
    ready[0];
  return { primary };
}

/** Merge commits are counted with merges, not listed as commits. */
export function isMergeCommit(commit: { parents?: readonly string[]; subject: string }): boolean {
  return (commit.parents?.length ?? 0) > 1 || commit.subject.startsWith("Merge ");
}

/** The commit list's default view: own commits only, merge and upstream rows left out. */
export function listableCommits(commits: PipelineCommitRow[]): PipelineCommitRow[] {
  return commits.filter((row) => !row.isMerge && !row.upstream);
}

export function mapMergeRow(merge: MergeRecord, prefix?: string | null): PipelineMergeRow {
  const mergedAt = merge.merged_at ?? "";
  const createdAt = merge.pr_created_at ?? null;
  return {
    key: merge.sha || String(merge.number),
    number: merge.number,
    title: merge.title,
    createdAt,
    mergedAt,
    author: merge.author,
    origin: normalizeOrigin(merge.origin),
    additions: merge.additions ?? null,
    deletions: merge.deletions ?? null,
    taskId: resolveTaskId(merge, prefix),
    waitHours: computeWaitHours(createdAt, mergedAt || null),
  };
}

/**
 * Rows are de-duplicated by SHA: a commit can legitimately appear in two
 * connected repositories (a mirror, or the same history under another
 * remote), and counting it twice would inflate every total. The first
 * repository in name order wins, so the row's repository label is stable.
 */
function dedupeByKey<T extends { key: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.key)) return false;
    seen.add(row.key);
    return true;
  });
}

export function mergeRowsFromActivity(
  rows: { repository: Repository; data: RepositoryActivity }[],
  prefix?: string | null,
): PipelineMergeRow[] {
  const merged: PipelineMergeRow[] = [];
  for (const { repository, data } of rows) {
    for (const merge of data.merges) {
      if (!merge.merged_at) continue;
      const row = mapMergeRow(merge, prefix);
      if (!merge.sha) row.key = `${repository.id}-${merge.number}`;
      merged.push({
        ...row,
        repositoryId: repository.id,
        repositoryName: repository.name,
        repositoryProvider: repository.provider,
      });
    }
  }
  return dedupeByKey(merged).sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
}

export function formatDurationHours(hours: number): string {
  let minutes = Math.round(hours * 60);
  const days = minutes >= 2880 ? Math.floor(minutes / 1440) : 0;
  minutes -= days * 1440;
  const wholeHours = Math.floor(minutes / 60);
  minutes -= wholeHours * 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (wholeHours > 0) parts.push(`${wholeHours}h`);
  if (minutes > 0 && days === 0) parts.push(`${minutes}m`);
  return parts.join(" ") || "0m";
}

export function mapCommitRow(commit: CommitRecord, prefix?: string | null): PipelineCommitRow {
  const sha = commit.sha ?? "";
  return {
    key: sha,
    sha,
    shortSha: sha.slice(0, 7),
    subject: commit.subject,
    author: commit.author,
    origin: normalizeOrigin(commit.origin),
    isMerge: isMergeCommit(commit),
    upstream: commit.upstream === true,
    additions: commit.additions ?? null,
    deletions: commit.deletions ?? null,
    taskId: extractTaskId(commit.subject, prefix),
    committedAt: commit.committed_at,
  };
}

export function commitRowsFromActivity(
  rows: { repository: Repository; data: RepositoryActivity }[],
  prefix?: string | null,
): PipelineCommitRow[] {
  const commits: PipelineCommitRow[] = [];
  for (const { repository, data } of rows) {
    for (const commit of data.commits) {
      if (!commit.sha) continue;
      commits.push({
        ...mapCommitRow(commit, prefix),
        repositoryId: repository.id,
        repositoryName: repository.name,
        repositoryProvider: repository.provider,
      });
    }
  }
  return dedupeByKey(commits).sort((a, b) => compareInstants(b.committedAt, a.committedAt));
}

/**
 * Orders two timestamps by the instant they name, not by their text.
 *
 * `committed_at` arrives with the committer's own offset, so one window mixes
 * `-08:00`, `+08:00` and `Z`. Comparing the strings then ranks a 23rd-at-09:00
 * commit in +08:00 behind a 22nd-at-20:00 one in -08:00 — which is really the
 * 23rd at 12:00 — so the list reads out of order and rows land on the wrong
 * page. A value that is not a date sorts last rather than throwing.
 */
export function compareInstants(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta)) return Number.isNaN(tb) ? 0 : 1;
  if (Number.isNaN(tb)) return -1;
  return ta - tb;
}

export function openRowsFromActivity(
  activity: RepositoryActivity | undefined,
  repository: Repository | undefined,
  nowMs: number,
  prefix?: string | null,
): PipelineOpenRow[] {
  if (!activity?.open_merges?.length) return [];
  const endIso = new Date(nowMs).toISOString();
  const rows: PipelineOpenRow[] = [];
  for (const merge of activity.open_merges) {
    const createdAt = merge.pr_created_at;
    if (!createdAt) continue;
    const waitHours = computeWaitHours(createdAt, endIso);
    if (waitHours == null) continue;
    rows.push({
      key: `open-${merge.number}`,
      number: merge.number,
      title: merge.title,
      author: merge.author,
      origin: normalizeOrigin(merge.origin),
      createdAt,
      waitHours,
      taskId: resolveTaskId(merge, prefix),
      additions: merge.additions ?? null,
      deletions: merge.deletions ?? null,
      repositoryName: repository?.name,
      repositoryProvider: repository?.provider,
    });
  }
  return rows.sort((a, b) => b.waitHours - a.waitHours);
}

export type PipelineAuthorGroup = {
  author: string;
  rows: PipelineCommitRow[];
  /** Whole-window totals for the author, from `authors[]`; null when not reported. */
  origin: OriginTotals | null;
  share: OriginShare;
};

/**
 * Groups the commit rows by git author. The subtotal reads `authorOrigins`
 * (the window's `authors[]` totals), so it stays correct even though the
 * rows are only the current filter or page.
 */
export function groupCommitsByAuthor(
  rows: PipelineCommitRow[],
  authorOrigins: ReadonlyMap<string, OriginTotals | null>,
): PipelineAuthorGroup[] {
  const byAuthor = new Map<string, PipelineCommitRow[]>();
  for (const row of rows) {
    const list = byAuthor.get(row.author);
    if (list) list.push(row);
    else byAuthor.set(row.author, [row]);
  }
  return [...byAuthor]
    .map(([author, authorRows]) => {
      const origin = authorOrigins.get(author) ?? null;
      return { author, rows: authorRows, origin, share: originShare(origin) };
    })
    .sort(
      (a, b) =>
        (b.share.pct ?? -1) - (a.share.pct ?? -1) ||
        b.rows.length - a.rows.length ||
        a.author.localeCompare(b.author),
    );
}

/** Slice after combining repositories and applying the active filter. */
export function pipelinePage<T>(rows: T[], requested: number, size: number) {
  const last = Math.max(1, Math.ceil(rows.length / size));
  const page = Number.isSafeInteger(requested) ? Math.max(1, Math.min(last, requested)) : 1;
  const start = (page - 1) * size;
  return { rows: rows.slice(start, start + size), page, hasMore: page < last };
}

/**
 * Pages over whole groups so a member's subtotal never falls on another
 * page. A group larger than the page size gets a page of its own.
 */
export function pipelineGroupPage<G extends { rows: unknown[] }>(
  groups: G[],
  requested: number,
  size: number,
) {
  const pages: G[][] = [];
  let current: G[] = [];
  let count = 0;
  for (const group of groups) {
    if (current.length > 0 && count + group.rows.length > size) {
      pages.push(current);
      current = [];
      count = 0;
    }
    current.push(group);
    count += group.rows.length;
  }
  if (current.length > 0) pages.push(current);
  const last = Math.max(1, pages.length);
  const page = Number.isSafeInteger(requested) ? Math.max(1, Math.min(last, requested)) : 1;
  return { groups: pages[page - 1] ?? [], page, pageCount: last, hasMore: page < last };
}
