import {
  collectDeliverableFiles,
  deliverableInventoryFromAttachments,
  mergeDeliverableSources,
  type DeliverableFile,
} from "@multica/core/attachments/deliverables";
import type { Attachment, TimelineEntry } from "@multica/core/types";
import type { PullRequestFact, RunFact } from "./candidate-model";

/**
 * The trace chain: needs → requirements → 用例 → MR → 制品.
 *
 * Only two of the five rings have an entity of their own (requirements are
 * child issues, an MR is a linked pull request). The platform has no needs or
 * 用例 entity and records no column against a comment attachment, so the needs
 * ring reads the issue's comment files — the form the seeded baseline column
 * requires them to be recorded in — and says so instead of dressing a guess up
 * as a record. The 用例 ring cannot be told apart from it, so it says that
 * instead of repeating the same files. A ring with nothing behind it stays
 * empty; the panel renders that as 未记录.
 */

export interface TraceIssue {
  id: string;
  identifier: string;
  title: string;
}

export interface TraceSource {
  /** The issue's complete attachment inventory, comment origins included. */
  attachments: readonly Attachment[];
  /** The loaded timeline, whose comments overlay the inventory. */
  timeline: readonly TimelineEntry[];
  runs: readonly RunFact[];
  children: readonly TraceIssue[];
  pullRequests: readonly PullRequestFact[];
}

export type TraceKey = "needs" | "requirements" | "cases" | "mergeRequest" | "artifact";

export type TraceEntry =
  | {
      kind: "file";
      key: string;
      filename: string;
      /** 1-based version this ring points at. */
      version: number;
      /** How many uploads the file has. */
      versions: number;
      createdAt: string;
    }
  | { kind: "issue"; id: string; identifier: string; title: string }
  | {
      kind: "pullRequest";
      id: string;
      number: number;
      repo: string;
      url: string;
      state: string;
      headSha: string | null;
    };

export interface TraceRing {
  key: TraceKey;
  /** Empty when the platform holds no record for this ring. */
  entries: readonly TraceEntry[];
  /**
   * Why the ring is empty, when "the platform holds no record" would be a
   * claim the reader cannot trust: `unread` while the records behind the ring
   * could not be read, `indistinguishable` when the platform holds the files
   * but cannot say they belong to this ring.
   */
  empty?: "unread" | "indistinguishable";
}

function at(value: string | null | undefined): number {
  const parsed = Date.parse(value ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** The issue's deliverables: the inventory, overlaid by the loaded comments. */
export function deliverableFilesOf(
  source: Pick<TraceSource, "attachments" | "timeline">,
): DeliverableFile[] {
  return collectDeliverableFiles(
    mergeDeliverableSources(
      deliverableInventoryFromAttachments(source.attachments),
      source.timeline,
    ),
  );
}

function fileEntry(file: DeliverableFile, version: number): TraceEntry {
  return {
    kind: "file",
    key: file.key,
    filename: file.latest.filename ?? "",
    version,
    versions: file.versions.length,
    createdAt: file.latest.created_at,
  };
}

/**
 * When the AI stages began on this issue: its earliest run. The seeded
 * baseline column is the one human column before any executor can start, so a
 * file uploaded before this moment is a baseline record. Null while no run has
 * started, which leaves every file in the baseline window.
 */
function baselineCutoff(runs: readonly RunFact[]): number | null {
  let earliest: number | null = null;
  for (const run of runs) {
    const started = at(run.created_at);
    if (earliest === null || started < earliest) earliest = started;
  }
  return earliest;
}

/**
 * The baseline-stage version of each file: the newest human upload made before
 * the first run. A file first uploaded after the AI stages began contributes
 * nothing here — under-reporting is safe, and it still shows under 制品. So
 * does a file an agent uploaded: `uploader_type` records who put it there, and
 * an agent's file is that agent's output, never the human baseline.
 */
function baselineEntries(files: readonly DeliverableFile[], cutoff: number | null): TraceEntry[] {
  const entries: TraceEntry[] = [];
  for (const file of files) {
    let index = -1;
    for (let i = 0; i < file.versions.length; i += 1) {
      const version = file.versions[i];
      if (!version || version.uploader_type === "agent") continue;
      // Strictly before the first run: a file uploaded in the same second the
      // run started may already be that run's output.
      if (cutoff !== null && at(version.created_at) >= cutoff) continue;
      index = i;
    }
    if (index >= 0) entries.push(fileEntry(file, index + 1));
  }
  return entries;
}

/** The five rings in reading order; an empty ring means the platform has no record. */
export function buildTraceChain(source: TraceSource, runsRead: boolean): TraceRing[] {
  const files = deliverableFilesOf(source);
  // Without a successful read of the runs there is no baseline window to speak
  // of: "no run has started" cannot be told from "the runs were not read", and
  // treating every attachment as baseline would present AI stage output as the
  // human baseline. An unread ring says so instead.
  const baseline = runsRead ? baselineEntries(files, baselineCutoff(source.runs)) : [];
  const baselineEmpty = runsRead ? undefined : ("unread" as const);
  return [
    { key: "needs", entries: baseline, ...(baselineEmpty ? { empty: baselineEmpty } : {}) },
    {
      key: "requirements",
      entries: source.children.map((child) => ({ kind: "issue" as const, ...child })),
    },
    // The platform records no column against a comment attachment, so the
    // baseline window holds needs and 用例 as one undifferentiated set. Shown
    // under needs it is a record; repeated under 用例 it would claim those
    // files are cases, so this ring says the platform cannot tell them apart.
    // While the runs are unread there is no baseline window at all, so the
    // stronger reason wins.
    { key: "cases", entries: [], empty: runsRead ? "indistinguishable" : "unread" },
    {
      key: "mergeRequest",
      entries: source.pullRequests.map((pullRequest) => ({
        kind: "pullRequest" as const,
        id: pullRequest.id,
        number: pullRequest.number,
        repo: `${pullRequest.repo_owner}/${pullRequest.repo_name}`,
        url: pullRequest.html_url,
        state: pullRequest.state,
        headSha: pullRequest.head_sha ?? null,
      })),
    },
    { key: "artifact", entries: files.map((file) => fileEntry(file, file.versions.length)) },
  ];
}
