"use client";

import type { ReactNode } from "react";
import { CheckCircle2, XCircle } from "@multica/ui/icons";
import { AppLink } from "@multica/views/navigation";
import { EVIDENCE_COPY } from "./copy";
import type { Candidate, EvidenceItem } from "./candidate-model";
import type { TraceEntry, TraceRing } from "./trace-model";

export interface EvidencePanelProps {
  issue: { identifier: string; title: string } | null;
  /** The selected issue's records are still on their way. */
  loading: boolean;
  /** At least one of those reads failed, so "未完成" here may mean "not read". */
  failed: boolean;
  /** Null when the issue has not reached the candidate column yet. */
  candidate: Candidate | null;
  evidence: readonly EvidenceItem[];
  trace: readonly TraceRing[];
  agentName: (agentId: string) => string;
  issueHref: (issue: { id: string; identifier: string }) => string;
  deliverableHref: (filename: string) => string;
}

const LINK_CLASS = "min-w-0 break-all text-caption text-brand hover:underline";

/** An environment's wire state in Chinese; an enum this build does not know reads as unknown. */
function environmentState(state: string): string {
  const known: Record<string, string> = EVIDENCE_COPY.environmentStates;
  return known[state] ?? EVIDENCE_COPY.unknownEnvironmentState;
}

/**
 * A wire timestamp as a fixed UTC minute. Deliberately not the viewer's locale:
 * this panel is read next to run records and pull requests that are quoted in
 * UTC elsewhere, and a fixed rendering keeps two readers comparing the same
 * record rather than two different clock readings of it.
 */
function stamp(value: string | null | undefined): string {
  const parsed = Date.parse(value ?? "");
  if (Number.isNaN(parsed)) return "";
  return `${new Date(parsed).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-caption text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-all text-caption">{children}</dd>
    </div>
  );
}

function CandidateBlock({
  issue,
  candidate,
  stale,
}: {
  issue: { identifier: string; title: string };
  candidate: Candidate;
  stale: boolean;
}) {
  const pullRequest = candidate.pullRequest;
  const buildRun = candidate.buildRun;
  const environment = candidate.environment;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <dl className="flex min-w-0 flex-col gap-2">
        <Row label={EVIDENCE_COPY.issue}>
          {`${issue.identifier} · ${issue.title}`}
        </Row>
        <Row label={EVIDENCE_COPY.pullRequest}>
          {pullRequest
            ? `${pullRequest.repo_owner}/${pullRequest.repo_name}#${pullRequest.number}`
            : EVIDENCE_COPY.noPullRequest}
        </Row>
        <Row label={EVIDENCE_COPY.codeVersion}>
          {candidate.headSha ?? EVIDENCE_COPY.noCodeVersion}
        </Row>
        <Row label={EVIDENCE_COPY.branch}>
          {pullRequest?.branch ?? EVIDENCE_COPY.noBranch}
        </Row>
        <Row label={EVIDENCE_COPY.buildRun}>
          {buildRun
            ? `${buildRun.id} · ${stamp(buildRun.completed_at)}`
            : EVIDENCE_COPY.noBuildRun}
        </Row>
        <Row label={EVIDENCE_COPY.environment}>
          {environment
            ? `${environment.label || environment.name} · ${environmentState(environment.state)} · ${environment.id}`
            : EVIDENCE_COPY.noEnvironment}
        </Row>
      </dl>
      <p className="text-caption text-muted-foreground">{EVIDENCE_COPY.shaNote}</p>
      {stale && (
        <p role="status" className="rounded-md border border-warning/40 bg-warning/10 p-2 text-caption">
          {EVIDENCE_COPY.stale}
        </p>
      )}
    </div>
  );
}

/** The record an evidence item points at; empty only when the item has none. */
function evidenceDetail(item: EvidenceItem, agentName: (agentId: string) => string): string {
  switch (item.key) {
    case "review":
    case "verification":
      return item.run
        ? `${agentName(item.run.agent_id)} · ${stamp(item.run.completed_at)} · ${item.run.id}`
        : "";
    case "versionLock":
      return item.pullRequest
        ? `${item.pullRequest.repo_owner}/${item.pullRequest.repo_name}#${item.pullRequest.number} · ${item.pullRequest.head_sha} · ${item.run?.id ?? ""}`
        : "";
    case "regression":
      return item.environment
        ? `${item.environment.label || item.environment.name} · ${environmentState(item.environment.state)} · ${item.environment.id}`
        : "";
    case "acceptance":
      return EVIDENCE_COPY.evidence.accepted;
  }
}

function EvidenceList({
  evidence,
  agentName,
}: {
  evidence: readonly EvidenceItem[];
  agentName: (agentId: string) => string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h3 className="text-caption font-medium">{EVIDENCE_COPY.evidence.title}</h3>
      <ul className="flex min-w-0 flex-col gap-2">
        {evidence.map((item) => (
          <li key={item.key} className="flex min-w-0 items-start gap-2">
            {item.satisfied ? (
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden="true" />
            ) : (
              <XCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="flex min-w-0 flex-wrap items-center gap-1">
                <span className="text-caption font-medium">
                  {EVIDENCE_COPY.evidence.items[item.key]}
                </span>
                {!item.satisfied && (
                  <span className="rounded-sm border border-surface-border px-1 text-caption text-muted-foreground">
                    {EVIDENCE_COPY.evidence.missing}
                  </span>
                )}
              </span>
              <span className="min-w-0 break-all text-caption text-muted-foreground">
                {item.satisfied
                  ? evidenceDetail(item, agentName)
                  : EVIDENCE_COPY.evidence.missingReasons[item.missing ?? "no_run"]}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TraceEntryLink({
  entry,
  issueHref,
  deliverableHref,
}: {
  entry: TraceEntry;
  issueHref: EvidencePanelProps["issueHref"];
  deliverableHref: EvidencePanelProps["deliverableHref"];
}) {
  if (entry.kind === "issue") {
    return (
      <AppLink href={issueHref(entry)} className={LINK_CLASS}>
        {`${entry.identifier} · ${entry.title}`}
      </AppLink>
    );
  }
  if (entry.kind === "pullRequest") {
    return (
      <a href={entry.url} target="_blank" rel="noreferrer noopener" className={LINK_CLASS}>
        {`${entry.repo}#${entry.number}`}
      </a>
    );
  }
  return (
    <AppLink href={deliverableHref(entry.filename)} className={LINK_CLASS}>
      {entry.filename}
    </AppLink>
  );
}

function TraceList({
  trace,
  issueHref,
  deliverableHref,
}: {
  trace: readonly TraceRing[];
  issueHref: EvidencePanelProps["issueHref"];
  deliverableHref: EvidencePanelProps["deliverableHref"];
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h3 className="text-caption font-medium">{EVIDENCE_COPY.trace.title}</h3>
      <p className="text-caption text-muted-foreground">{EVIDENCE_COPY.trace.baselineNote}</p>
      <ol className="flex min-w-0 flex-col gap-2">
        {trace.map((ring) => (
          <li key={ring.key} className="flex min-w-0 flex-col gap-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 text-caption font-medium">
                {EVIDENCE_COPY.trace.rings[ring.key]}
              </span>
              {ring.entries.length === 0 && (
                <span className="text-caption text-muted-foreground">
                  {ring.empty === "unread"
                    ? EVIDENCE_COPY.trace.unread
                    : ring.empty === "indistinguishable"
                      ? EVIDENCE_COPY.trace.indistinguishable
                      : EVIDENCE_COPY.trace.unrecorded}
                </span>
              )}
            </span>
            {ring.entries.length > 0 && (
              <ul className="flex min-w-0 flex-col gap-1 pl-2">
                {ring.entries.map((entry) => (
                  <li key={entry.kind === "file" ? entry.key : entry.id} className="flex min-w-0 flex-col">
                    <TraceEntryLink
                      entry={entry}
                      issueHref={issueHref}
                      deliverableHref={deliverableHref}
                    />
                    {entry.kind === "file" && entry.versions > 1 && (
                      <span className="text-caption text-muted-foreground">
                        {EVIDENCE_COPY.trace.versions.replace("{count}", String(entry.versions))}
                      </span>
                    )}
                    {entry.kind === "file" && entry.version < entry.versions && (
                      <span className="text-caption text-muted-foreground">
                        {EVIDENCE_COPY.trace.pinnedVersion.replace(
                          "{version}",
                          String(entry.version),
                        )}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function EvidencePanel({
  issue,
  loading,
  failed,
  candidate,
  evidence,
  trace,
  agentName,
  issueHref,
  deliverableHref,
}: EvidencePanelProps) {
  const stale = evidence.some((item) => item.key === "versionLock" && item.missing === "head_moved");
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-surface-border bg-surface p-3">
      <h2 className="text-label font-medium">{EVIDENCE_COPY.title}</h2>
      {failed && (
        <p role="alert" className="text-caption text-destructive">
          {EVIDENCE_COPY.loadError}
        </p>
      )}
      {!issue ? (
        <p className="text-caption text-muted-foreground">{EVIDENCE_COPY.empty}</p>
      ) : loading ? (
        <p className="text-caption text-muted-foreground">{EVIDENCE_COPY.loading}</p>
      ) : (
        <>
          {candidate ? (
            <>
              <CandidateBlock issue={issue} candidate={candidate} stale={stale} />
              <EvidenceList evidence={evidence} agentName={agentName} />
            </>
          ) : (
            <p className="text-caption text-muted-foreground">{EVIDENCE_COPY.noCandidate}</p>
          )}
          <TraceList trace={trace} issueHref={issueHref} deliverableHref={deliverableHref} />
        </>
      )}
    </section>
  );
}
