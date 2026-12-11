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
 * 用例 entity and records no column against a comment attachment, so those
 * rings read the issue's comment files — the form the seeded baseline column
 * requires them to be recorded in — and say so instead of dressing a guess up
 * as a record. A ring with nothing behind it stays empty; the panel renders
 * that as 未记录.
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
 * The baseline-stage version of each file: the newest upload made before the
 * first run. A file first uploaded after the AI stages began contributes
 * nothing here — under-reporting is safe, and it still shows under 制品.
 */
function baselineEntries(files: readonly DeliverableFile[], cutoff: number | null): TraceEntry[] {
  const entries: TraceEntry[] = [];
  for (const file of files) {
    if (cutoff === null) {
      entries.push(fileEntry(file, file.versions.length));
      continue;
    }
    let index = -1;
    for (let i = 0; i < file.versions.length; i += 1) {
      if (at(file.versions[i]?.created_at) < cutoff) index = i;
    }
    if (index >= 0) entries.push(fileEntry(file, index + 1));
  }
  return entries;
}

/** The five rings in reading order; an empty ring means the platform has no record. */
export function buildTraceChain(source: TraceSource): TraceRing[] {
  const files = deliverableFilesOf(source);
  const baseline = baselineEntries(files, baselineCutoff(source.runs));
  return [
    { key: "needs", entries: baseline },
    {
      key: "requirements",
      entries: source.children.map((child) => ({ kind: "issue" as const, ...child })),
    },
    { key: "cases", entries: baseline },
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
