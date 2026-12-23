import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { api } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { Markdown } from "@multica/ui/markdown";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleSlash,
  Clock,
  Copy,
  ExternalLink,
  Inbox,
  ShieldCheck,
  XCircle,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import {
  artifactKindForPath,
  buildArtifactUrl,
  isPreviewableArtifactPath,
  parseArtifactEnvelope,
  type ArtifactEnvelope,
} from "./artifact-model";
import { CONSOLE_COPY } from "./copy";
import {
  evidenceCommandKindLabel,
  evidenceCommands,
  evidenceContractRefs,
  evidenceFindings,
  evidenceGateChecks,
  evidenceRelatedFiles,
  evidenceReproCommand,
  evidenceReviewInfo,
  evidenceVerificationSummary,
  formatAssignee,
  gateConditionFixHint,
  gateConditionState,
  inboxArtifacts,
  inboxChangedFiles,
  inboxGateConditionLabel,
  inboxLastStop,
  inboxRunSummary,
  inboxTaskRuns,
  isDesignGate,
  latestImplementationEvidence,
  nodeAcceptanceRefs,
  recommendStuckAction,
  signoffActionBlockedReason,
  signoffReviewState,
  taskRunStatusLabel,
  type InboxArtifactRef,
  type InboxFactItem,
  type StuckActionChoice,
} from "./inbox-model";
import {
  EVIDENCE_TYPE_LABEL,
  RUN_STATUS_LABEL,
  evidenceForNode,
  formatClock,
  formatDuration,
  gateCheckDetailText,
  formatRelative,
  shortHash,
  type ConsolePerson,
  type ConsoleSnapshot,
  type DecisionRecord,
  type EvidenceDetail,
  type InboxCondition,
  type InboxEscalation,
  type InboxRequirements,
  type InboxSignoff,
  type InboxStuck,
} from "./model";
import {
  buttonClass,
  headingClass,
  MonoTag,
  Panel,
  subTextClass,
  TonePill,
} from "./primitives";
import type { DecisionChoice, DecisionRequest } from "./decision-model";

type InboxFilter = "all" | "signoff" | "escalation" | "stuck";

type InboxDecisionEntry =
  | { kind: "signoff"; key: string; data: InboxSignoff }
  | { kind: "escalation"; key: string; data: InboxEscalation };

type InboxEntry =
  | InboxDecisionEntry
  | { kind: "stuck"; key: string; data: InboxStuck };

export interface InboxIssueLink {
  id: string;
  identifier: string;
}

export interface InboxFocusTarget {
  issue?: string | null;
  status?: string | null;
  signoffId?: string | null;
}

export interface InboxViewProps {
  snapshot: ConsoleSnapshot;
  onRefresh: () => void;
  onOpenRun?: (runId: string, nodeId: string) => void;
  issueHref?: (issue: InboxIssueLink) => string | null;
  /** MULT-237: deep link from the workbench selecting one pending sign-off. */
  focus?: InboxFocusTarget | null;
}

const DECISION_ENDPOINT = "/pipeline-console/decision";

const STUCK_ACTION_LABEL: Record<StuckActionChoice, string> = {
  redispatch: CONSOLE_COPY.inboxStuckRedispatchLabel,
  manual_takeover: CONSOLE_COPY.inboxStuckTakeoverLabel,
  terminate: CONSOLE_COPY.inboxStuckTerminateLabel,
};

function stationName(snapshot: ConsoleSnapshot, statusKey: string | null): string {
  if (!statusKey) return "—";
  return snapshot.workflow.stations.find((station) => station.status_key === statusKey)?.name ?? statusKey;
}

function shortBranchRef(ref: string): string {
  return ref.replace(/^refs\/remotes\/origin\//, "").replace(/^refs\/heads\//, "");
}

/** Current signed-in member's display name; empty when the auth store is unavailable. */
function useLoginActor(): string {
  const store = useAuthStore as unknown as
    | {
        subscribe?: (listener: () => void) => () => void;
        getState?: () => { user?: { name?: string | null; email?: string | null } | null };
      }
    | undefined;
  const subscribe = typeof store?.subscribe === "function" ? store.subscribe.bind(store) : null;
  const snapshot = useSyncExternalStore(
    subscribe ?? (() => () => {}),
    () => {
      const user = typeof store?.getState === "function" ? store.getState()?.user : null;
      return (user?.name ?? "").trim() || (user?.email ?? "").trim();
    },
    () => "",
  );
  return snapshot;
}

function displayStatusName(snapshot: ConsoleSnapshot, statusKey: string | null): string {
  if (!statusKey) return CONSOLE_COPY.uncertainty;
  return (
    snapshot.workflow.stations.find((station) => station.status_key === statusKey)?.name ??
    CONSOLE_COPY.statusLabels[statusKey] ??
    statusKey
  );
}

function waitSeconds(since: string): number | null {
  const started = Date.parse(since);
  if (!Number.isFinite(started)) return null;
  return Math.max(0, Math.round((Date.now() - started) / 1000));
}

function runIdForItem(
  snapshot: ConsoleSnapshot,
  item: InboxSignoff | InboxEscalation | InboxStuck,
): string {
  return item.run_id || snapshot.runs[0]?.id || "";
}

function runForItem<T extends InboxSignoff | InboxEscalation | InboxStuck>(
  snapshot: ConsoleSnapshot,
  item: T,
) {
  const runId = runIdForItem(snapshot, item);
  return snapshot.runs.find((run) => run.id === runId) ?? snapshot.runs[0] ?? null;
}

async function postDecision(payload: DecisionRequest): Promise<void> {
  const response = await api.request(DECISION_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const record = response && typeof response === "object" ? (response as Record<string, unknown>) : null;
  if (!record || record.ok !== true) {
    const message = record && typeof record.error === "string" ? record.error : "决策写回失败";
    throw new Error(message);
  }
}

function personRoleLabel(type: ConsolePerson["type"]): string {
  if (type === "member") return CONSOLE_COPY.inboxPersonRoleMember;
  if (type === "agent") return CONSOLE_COPY.inboxPersonRoleAgent;
  if (type === "squad") return CONSOLE_COPY.inboxPersonRoleSquad;
  return CONSOLE_COPY.inboxPersonRoleUnassigned;
}

function formatPerson(person: ConsolePerson | undefined): string {
  if (!person) return CONSOLE_COPY.inboxPersonUnassigned;
  const label = person.label || CONSOLE_COPY.inboxPersonUnassigned;
  return `${label}（${personRoleLabel(person.type)}）`;
}

function ActorInput({
  value,
  onChange,
  disabled,
  hint,
  candidates,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  hint?: ReactNode;
  candidates?: readonly string[];
}) {
  const listId = "pipeline-signoff-actor-candidates";
  return (
    <label className="flex flex-col gap-1 text-[11px] text-[#64748b]">
      <span className="flex flex-wrap items-center gap-1.5">
        <span>{CONSOLE_COPY.inboxSigner}</span>
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          aria-label={CONSOLE_COPY.inboxSigner}
          placeholder={CONSOLE_COPY.inboxSignerPlaceholder}
          list={candidates && candidates.length > 0 ? listId : undefined}
          className="h-7 w-[130px] rounded-md border border-[#e2e8f0] bg-white px-2 text-[11.5px] text-[#0f172a] outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60"
        />
        {candidates && candidates.length > 0 ? (
          <datalist id={listId}>
            {candidates.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        ) : null}
      </span>
      {hint ? <span className="text-[10px] leading-3.5 text-[#94a3b8]">{hint}</span> : null}
    </label>
  );
}

function Section({
  title,
  right,
  hint,
  children,
}: {
  title: string;
  right?: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-[12px] font-bold text-[#0f172a]">{title}</h4>
        {right ? <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#64748b]">{right}</div> : null}
      </div>
      {hint ? <div className="mt-1.5 text-[10.5px] leading-4 text-[#64748b]">{hint}</div> : null}
      <div className="mt-2.5">{children}</div>
    </section>
  );
}

function SummaryChip({ tone, children }: { tone: "green" | "gray" | "red"; children: ReactNode }) {
  const toneClass =
    tone === "green"
      ? "bg-[#ecfdf3] text-[#067647]"
      : tone === "red"
        ? "bg-[#fef3f2] text-[#b42318]"
        : "bg-[#f1f5f9] text-[#475569]";
  return <span className={cn("rounded-md px-1.5 py-0.5 text-[10px] font-semibold", toneClass)}>{children}</span>;
}

function KV({ label, value, mono, title }: { label: string; value: string; mono?: boolean; title?: string }) {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1.5">
      <span className="shrink-0 text-[#94a3b8]">{label}</span>
      <span
        title={title}
        className={cn("min-w-0 break-words text-[#334155]", mono ? "font-mono text-[10.5px]" : "")}
      >
        {value}
      </span>
    </span>
  );
}

function InboxTechDetails({ children }: { children: ReactNode }) {
  return (
    <details
      data-inbox-tech-details
      className="mt-1.5 rounded-md border border-[#eef2f7] bg-[#f8fafc] px-2.5 py-1.5 text-[10.5px] text-[#64748b]"
    >
      <summary className="cursor-pointer select-none font-semibold text-[#64748b]">
        {CONSOLE_COPY.inboxTechDetailsTitle}
      </summary>
      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 break-all font-mono text-[10px]">{children}</div>
    </details>
  );
}

function InboxLastStopSection({ item, snapshot }: { item: InboxFactItem; snapshot: ConsoleSnapshot }) {
  const lastStop = inboxLastStop(item, snapshot);
  const latestRun = lastStop.latestRun;
  const runStatusKey = (latestRun?.status ?? "").toLowerCase();
  const completed = ["completed", "succeeded", "done"].includes(runStatusKey);
  const active = ["running", "in_progress", "queued", "pending"].includes(runStatusKey);
  const evidenceCount = "evidence_count" in item ? item.evidence_count : 0;
  return (
    <Section title={CONSOLE_COPY.inboxLastStopTitle}>
      <div className="grid gap-1.5 rounded-lg border border-[#e2e8f0] bg-[#fbfcfe] px-3 py-2.5 text-[11px] text-[#334155] sm:grid-cols-2">
        <KV label={CONSOLE_COPY.inboxLastStopStation} value={lastStop.stationLabel} />
        <KV
          label={CONSOLE_COPY.inboxLastStopWaited}
          value={lastStop.waitedSeconds !== null ? formatDuration(lastStop.waitedSeconds) : CONSOLE_COPY.uncertainty}
        />
        <div className="break-words text-[#334155] sm:col-span-2">
          <span className="text-[#94a3b8]">{`${CONSOLE_COPY.inboxLastStopReason}：`}</span>
          {lastStop.reasonText}
        </div>
      </div>
      <div className="mt-2 rounded-lg border border-[#eef2f7] bg-white px-3 py-2.5 text-[11px] text-[#334155]">
        <div className="text-[10.5px] font-bold text-[#475569]">
          {CONSOLE_COPY.inboxLastStopLatestRun}
        </div>
        {lastStop.taskRunsState === "failed" ? (
          <div className="mt-1 text-[10.5px] text-[#b42318]">{CONSOLE_COPY.inboxTaskRunsReadFailed}</div>
        ) : !latestRun ? (
          <div className="mt-1 text-[10.5px] text-[#94a3b8]">{CONSOLE_COPY.inboxNoTaskRuns}</div>
        ) : (
          <>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="font-semibold text-[#0f172a]">{lastStop.latestRunStatusLabel}</span>
              {lastStop.latestRunAttemptText ? (
                <span className="text-[10.5px] text-[#64748b]">{lastStop.latestRunAttemptText}</span>
              ) : null}
              {lastStop.latestRunAgent ? (
                <span className="text-[10.5px] text-[#64748b]">
                  {`${CONSOLE_COPY.inboxRunProcessAgent}：${lastStop.latestRunAgent}`}
                </span>
              ) : null}
              {lastStop.latestRunDurationText ? (
                <span className="text-[10.5px] text-[#64748b]">{lastStop.latestRunDurationText}</span>
              ) : null}
            </div>
            {lastStop.latestRunError ? (
              <div className="mt-1 break-words rounded-md border border-[#fecdca] bg-[#fff5f4] px-2 py-1 text-[10.5px] leading-4 text-[#b42318]">
                <span className="font-semibold">{`${CONSOLE_COPY.inboxStuckTaskRunFailure}：`}</span>
                {lastStop.latestRunError}
              </div>
            ) : null}
            {completed && evidenceCount === 0 ? (
              <div className="mt-1 text-[10.5px] leading-4 text-[#b54708]">
                {CONSOLE_COPY.inboxStuckTaskRunNoEvidenceNote}
              </div>
            ) : null}
            {active ? (
              <div className="mt-1 text-[10.5px] leading-4 text-[#b54708]">
                {CONSOLE_COPY.inboxStuckTaskRunRunningNote}
              </div>
            ) : null}
            {lastStop.latestRunOutput ? (
              <div className="mt-1.5">
                <div className="text-[10.5px] font-bold text-[#475569]">
                  {CONSOLE_COPY.inboxStuckTaskRunOutput}
                </div>
                <div className="mt-1 max-h-[200px] overflow-auto rounded-md border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-2 text-[11px] leading-5 text-[#334155]">
                  <Markdown mode="minimal">{lastStop.latestRunOutput}</Markdown>
                </div>
              </div>
            ) : completed ? (
              <div className="mt-1 text-[10.5px] text-[#94a3b8]">{CONSOLE_COPY.inboxStuckTaskRunNoOutput}</div>
            ) : null}
          </>
        )}
      </div>
      <div className="mt-1.5 rounded-lg border border-[#eef2f7] bg-white px-3 py-2.5 text-[11px] text-[#334155]">
        <div className="text-[10.5px] font-bold text-[#475569]">
          {CONSOLE_COPY.inboxLastStopLatestComment}
        </div>
        {lastStop.commentState === "failed" ? (
          <div className="mt-1 text-[10.5px] text-[#b42318]">{CONSOLE_COPY.inboxCommentsReadFailed}</div>
        ) : !lastStop.latestComment ? (
          <div className="mt-1 text-[10.5px] text-[#94a3b8]">{CONSOLE_COPY.inboxLastStopNoComment}</div>
        ) : (
          <>
            <div className="mt-1 font-semibold text-[#0f172a]">
              {`${lastStop.latestCommentAuthor} · ${formatClock(lastStop.latestComment.at)}`}
            </div>
            <div className="mt-0.5 text-[#475569]">{lastStop.latestComment.excerpt}</div>
          </>
        )}
      </div>
    </Section>
  );
}

function InboxRunProcessSection({ item, snapshot }: { item: InboxFactItem; snapshot: ConsoleSnapshot }) {
  const view = inboxTaskRuns(item);
  const summary = inboxRunSummary(item);
  const node = snapshot.nodes.find((candidate) => candidate.id === item.node_id) ?? null;
  const agentLabel =
    summary.agentLabel || formatAssignee(node?.assignee ?? "").label || CONSOLE_COPY.inboxNoTaskRuns;
  const evidenceRecords = snapshot.evidence
    .filter((record) => record.node_id === item.node_id && record.type !== "gate")
    .slice()
    .sort((left, right) => right.created_at.localeCompare(left.created_at) || right.seq - left.seq);
  const latestAt = item.latest_task_run?.at ?? view.runs[0]?.at ?? null;
  return (
    <Section title={CONSOLE_COPY.inboxRunProcessTitle}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-lg border border-[#e2e8f0] bg-[#fbfcfe] px-3 py-2 text-[11px] text-[#334155]">
        <span>{`${CONSOLE_COPY.inboxRunProcessAgent}：${agentLabel}`}</span>
        {summary.attemptText ? (
          <span>{`${CONSOLE_COPY.inboxRunProcessAttempt}：${summary.attemptText}`}</span>
        ) : null}
        {summary.statusLabel ? (
          <span>{`${CONSOLE_COPY.inboxRunProcessRecordStatus}：${summary.statusLabel}`}</span>
        ) : null}
        {agentLabel !== CONSOLE_COPY.inboxNoTaskRuns ? (
          <span className="text-[10.5px] text-[#64748b]">
            {`${CONSOLE_COPY.inboxStuckTaskRunAgent}：${agentLabel}`}
          </span>
        ) : null}
      </div>
      {view.state === "failed" ? (
        <div className="mt-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[10.5px] text-[#b42318]">
          {CONSOLE_COPY.inboxTaskRunsReadFailed}
        </div>
      ) : view.state === "empty" ? (
        <div className="mt-2 text-[10.5px] text-[#94a3b8]">{CONSOLE_COPY.inboxNoTaskRuns}</div>
      ) : (
        <div className="mt-2 space-y-1.5">
          <div className="text-[11px] font-bold text-[#475569]">{CONSOLE_COPY.inboxRunProcessRecords}</div>
          {view.runs.map((run, index) => {
            const status = taskRunStatusLabel(run.status);
            const isLatest = index === 0 && (run.at ?? null) === latestAt;
            const output = run.output?.trim() ?? "";
            const error = run.error?.trim() || run.failure_reason?.trim() || "";
            const attempt =
              run.attempt !== null &&
              run.attempt !== undefined &&
              run.max_attempts !== null &&
              run.max_attempts !== undefined
                ? CONSOLE_COPY.inboxStuckTaskRunAttempt(run.attempt, run.max_attempts)
                : "";
            const duration =
              run.duration_seconds !== null && run.duration_seconds !== undefined
                ? CONSOLE_COPY.inboxStuckTaskRunDuration(formatDuration(run.duration_seconds))
                : "";
            return (
              <details
                key={run.id ?? `${run.at ?? ""}:${index}`}
                className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-2 text-[11px] text-[#334155]"
              >
                <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="font-semibold text-[#0f172a]">{status}</span>
                  {attempt ? <span className="text-[10.5px] text-[#64748b]">{attempt}</span> : null}
                  {run.started_at ? (
                    <span className="text-[10.5px] text-[#64748b]">
                      {`${CONSOLE_COPY.inboxRunProcessStarted} ${formatClock(run.started_at)}`}
                    </span>
                  ) : null}
                  {run.completed_at ? (
                    <span className="text-[10.5px] text-[#64748b]">
                      {`${CONSOLE_COPY.inboxRunProcessFinished} ${formatClock(run.completed_at)}`}
                    </span>
                  ) : null}
                  {!isLatest && duration ? (
                    <span className="text-[10.5px] text-[#64748b]">{duration}</span>
                  ) : null}
                </summary>
                {!isLatest ? (
                  <div className="mt-1.5 space-y-1 text-[10.5px] leading-4">
                    {error ? (
                      <div className="break-words text-[#b42318]">
                        {`${CONSOLE_COPY.inboxRunProcessFailure}：${error}`}
                      </div>
                    ) : null}
                    {output ? (
                      <div>
                        <div className="font-bold text-[#475569]">{CONSOLE_COPY.inboxRunProcessOutput}</div>
                        <div className="mt-0.5 break-words text-[#334155]">{output}</div>
                      </div>
                    ) : (
                      <div className="text-[#94a3b8]">{CONSOLE_COPY.inboxRunProcessNoOutput}</div>
                    )}
                  </div>
                ) : null}
              </details>
            );
          })}
        </div>
      )}
      {evidenceRecords.length > 0 ? (
        <details className="mt-2 rounded-lg border border-[#eef2f7] bg-white px-2.5 py-2 text-[11px] text-[#334155]">
          <summary className="cursor-pointer select-none text-[10.5px] font-semibold text-[#475569]">
            {`${CONSOLE_COPY.inboxRunProcessEvidence}（${evidenceRecords.length}）`}
          </summary>
          <div className="mt-1.5 space-y-1">
            {evidenceRecords.map((record) => (
              <div
                key={record.id}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-md border border-[#eef2f7] bg-[#fbfcfe] px-2 py-1.5"
              >
                <span className="shrink-0 rounded-md bg-[#f4f0ff] px-1.5 py-0.5 text-[10px] font-bold text-[#5b21b6]">
                  {record.type_label || EVIDENCE_TYPE_LABEL[record.type]}
                </span>
                <span className="min-w-0 flex-1 break-words text-[10.5px] leading-4 text-[#334155]">
                  {record.summary}
                </span>
                <span className="shrink-0 text-[10px] text-[#94a3b8]">
                  {formatClock(record.created_at)}
                </span>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </Section>
  );
}

function DetailHeader({
  entry,
  snapshot,
  onOpenRun,
  issueHref,
}: {
  entry: InboxDecisionEntry;
  snapshot: ConsoleSnapshot;
  onOpenRun?: (runId: string, nodeId: string) => void;
  issueHref?: (issue: InboxIssueLink) => string | null;
}) {
  const item = entry.data;
  const runId = runIdForItem(snapshot, item);
  const isSignoff = entry.kind === "signoff";
  const escalation = entry.kind === "escalation" ? entry.data : null;
  const href = issueHref?.({ id: item.issue_id, identifier: item.issue_identifier }) ?? null;
  const lastStop = inboxLastStop(item, snapshot);
  const waitedText =
    lastStop.waitedSeconds !== null ? `，${CONSOLE_COPY.inboxWaiting(formatDuration(lastStop.waitedSeconds))}` : "";
  const title = isSignoff
    ? `${item.node_identifier} ${item.node_title}`
    : `${item.node_identifier}「${item.node_title}」${escalation?.attempts.length ?? 0} 次尝试未通过，需要人工决策`;
  const flowLine =
    entry.kind === "signoff"
      ? `${item.gate_name} 等待你确认。${
          entry.data.next_status_key
            ? `同意后进入「${stationName(snapshot, entry.data.next_status_key)}」（${entry.data.next_status_key}）`
            : ""
        }${
          entry.data.next_status_key && entry.data.back_status_key ? "；" : ""
        }${
          entry.data.back_status_key
            ? `退回后回到「${stationName(snapshot, entry.data.back_status_key)}」（${entry.data.back_status_key}）`
            : ""
        }。`
      : CONSOLE_COPY.inboxEscalationFlow(
          item.station_key,
          stationName(snapshot, item.station_key),
          escalation?.attempts.length ?? 0,
          escalation?.max_retries ?? 0,
        );
  return (
    <div className="px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <TonePill tone={isSignoff ? "amber" : "red"}>
            {isSignoff ? CONSOLE_COPY.inboxSignoffBadge : CONSOLE_COPY.inboxEscalationBadge}
          </TonePill>
          <span
            className={cn(
              "rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold",
              isSignoff
                ? "border-[#fedf89] bg-[#fffaeb] text-[#b54708]"
                : "border-[#fecdca] bg-[#fef3f2] text-[#b42318]",
            )}
          >
            {item.gate_name}
          </span>
          <span className="text-[11.5px] font-semibold text-[#334155]">{item.issue_identifier}</span>
          <span className="inline-flex items-center gap-1 text-[11px] text-[#64748b]">
            <Clock className="size-3" aria-hidden="true" />
            {CONSOLE_COPY.inboxWaiting(formatDuration(waitSeconds(item.waiting_since)))}
          </span>
        </div>
        {onOpenRun && runId ? (
          <button
            type="button"
            onClick={() => onOpenRun(runId, item.node_id)}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-[#4f46e5] hover:bg-[#eef2ff] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          >
            {CONSOLE_COPY.inboxOpenRun}
            <ExternalLink className="size-3" aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <h2 className="mt-2 text-[15px] font-bold text-[#0f172a]">
        {href ? (
          <a
            href={href}
            className="inline-flex items-center gap-1 text-[#0f172a] hover:text-[#3730a3] hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          >
            <span>{title}</span>
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </a>
        ) : (
          title
        )}
      </h2>
      <p className="mt-1 text-[11.5px] leading-5 text-[#64748b]">
        {`当前停在「${lastStop.stationLabel}」：${lastStop.reasonText}${waitedText}。`}
      </p>
      <p className="mt-1 text-[11.5px] leading-5 text-[#64748b]">{flowLine}</p>
      <InboxTechDetails>
        {"status_key" in item && item.status_key ? <span>{`status_key: ${item.status_key}`}</span> : null}
        <span>{`node_id: ${item.node_id}`}</span>
        {runId ? <span>{`run_id: ${runId}`}</span> : null}
        {"evidence_path" in item && item.evidence_path ? (
          <span>{`evidence_path: ${item.evidence_path}`}</span>
        ) : null}
        {"gate_hash" in item && item.gate_hash ? <span>{`gate_hash: ${item.gate_hash}`}</span> : null}
      </InboxTechDetails>
    </div>
  );
}

function RequirementsBlock({
  item,
  href,
  acceptance,
  declaredRefs,
  requirements,
  showCoverage = true,
}: {
  item: { issue_identifier: string };
  href: string | null;
  acceptance: string[];
  declaredRefs: string[];
  requirements?: InboxRequirements;
  showCoverage?: boolean;
}) {
  const description = requirements?.description?.trim() ?? "";
  const clauses = requirements?.clauses ?? [];
  const openIssueLink = href ? (
    <a
      href={href}
      className="inline-flex items-center gap-1 px-1 py-0.5 text-[10.5px] font-semibold text-[#4f46e5] hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
    >
      {CONSOLE_COPY.inboxTaskAcceptanceOpenIssue}
      <ExternalLink className="size-3" aria-hidden="true" />
    </a>
  ) : null;

  const fallback = (
    <>
      <div className="flex flex-wrap items-baseline gap-1.5 text-[11px]">
        <span className="font-semibold text-[#475569]">
          {CONSOLE_COPY.inboxTaskAcceptance}
          {acceptance.length > 0 ? `（${CONSOLE_COPY.inboxTaskAcceptanceCount(acceptance.length)}）` : ""}
        </span>
        {acceptance.length > 0 ? (
          <span className="text-[10.5px] text-[#94a3b8]">{CONSOLE_COPY.inboxTaskAcceptanceHint}</span>
        ) : null}
      </div>
      {acceptance.length > 0 ? (
        <div className="mt-1 text-[10.5px] text-[#94a3b8]">{CONSOLE_COPY.inboxTaskRequirementsFallback}</div>
      ) : null}
      <div className="mt-1.5 flex flex-wrap items-start gap-1.5 text-[11px]">
        {acceptance.length > 0 ? (
          <>
            {acceptance.map((ref) => (
              <span
                key={ref}
                className="rounded-md border border-[#fedf89] bg-[#fffaeb] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#b54708]"
              >
                {ref}
              </span>
            ))}
            {openIssueLink}
          </>
        ) : (
          <span
            title={CONSOLE_COPY.inboxTaskAcceptanceGapTitle}
            className="rounded-md border border-dashed border-[#e2e8f0] bg-white px-1.5 py-0.5 text-[10.5px] font-semibold text-[#92400e]"
          >
            {CONSOLE_COPY.inboxTaskAcceptanceGap}
          </span>
        )}
      </div>
    </>
  );

  return (
    <div className="mt-2 border-t border-dashed border-[#e6ebf2] pt-2">
      {description ? (
        <div>
          <div className="text-[11px] font-semibold text-[#475569]">{CONSOLE_COPY.inboxTaskDescription}</div>
          <div className="mt-1 max-h-[220px] overflow-auto rounded-md border border-[#eef2f7] bg-white px-2.5 py-2 text-[11.5px] leading-5 text-[#334155]">
            <Markdown mode="minimal">{description}</Markdown>
          </div>
        </div>
      ) : null}
      {clauses.length > 0 ? (
        <div className={description ? "mt-2" : ""}>
          <div className="flex flex-wrap items-baseline gap-1.5 text-[11px]">
            <span className="font-semibold text-[#475569]">
              {`${CONSOLE_COPY.inboxTaskAcceptance}（${CONSOLE_COPY.inboxTaskAcceptanceCount(clauses.length)}）`}
            </span>
            <span className="text-[10.5px] text-[#94a3b8]">{CONSOLE_COPY.inboxTaskAcceptanceHint}</span>
          </div>
          <div className="mt-1.5 space-y-2">
            {clauses.map((clause) => {
              const ref = `${item.issue_identifier}#${clause.title}`;
              const declared = declaredRefs.some(
                (candidate) => candidate === ref || candidate.endsWith(`#${clause.title}`),
              );
              return (
                <div key={ref} className="rounded-md border border-[#eef2f7] bg-white px-2.5 py-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-md border border-[#c7d2fe] bg-[#eef2ff] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#3730a3]">
                      {ref}
                    </span>
                    {showCoverage ? (
                      <span
                        className={cn(
                          "rounded-md px-1.5 py-0.5 text-[10px] font-semibold",
                          declared ? "bg-[#ecfdf3] text-[#067647]" : "bg-[#fffaeb] text-[#b54708]",
                        )}
                      >
                        {declared
                          ? CONSOLE_COPY.inboxTaskRequirementDeclared
                          : CONSOLE_COPY.inboxTaskRequirementUndeclared}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1.5 text-[11.5px] leading-5 text-[#334155]">
                    <Markdown mode="minimal">{clause.content}</Markdown>
                  </div>
                </div>
              );
            })}
          </div>
          {openIssueLink ? <div className="mt-1.5">{openIssueLink}</div> : null}
        </div>
      ) : (
        <div className={description ? "mt-2" : ""}>{fallback}</div>
      )}
    </div>
  );
}

function TaskContext({
  entry,
  snapshot,
  issueHref,
}: {
  entry: InboxDecisionEntry;
  snapshot: ConsoleSnapshot;
  issueHref?: (issue: InboxIssueLink) => string | null;
}) {
  const item = entry.data;
  const node = snapshot.nodes.find((candidate) => candidate.id === item.node_id) ?? null;
  const run = runForItem(snapshot, item);
  const rawStatus = node?.issue_status || run?.root_issue.status || "";
  const statusLabel = rawStatus ? CONSOLE_COPY.statusLabels[rawStatus] ?? rawStatus : CONSOLE_COPY.uncertainty;
  const assigneeInfo = formatAssignee(node?.assignee || run?.root_issue.assignee || "");
  const assigneeLabel = assigneeInfo.label || CONSOLE_COPY.uncertainty;
  const href = issueHref?.({ id: item.issue_id, identifier: item.issue_identifier }) ?? null;
  const declaredRefs = useMemo(
    () =>
      nodeAcceptanceRefs(
        snapshot.evidence.filter((candidate) => candidate.node_id === item.node_id),
      ),
    [item.node_id, snapshot.evidence],
  );
  const acceptance = useMemo(() => {
    const declared = node?.acs ?? [];
    if (declared.length > 0) return declared;
    return declaredRefs;
  }, [declaredRefs, node]);
  const signoff = entry.kind === "signoff" ? entry.data : null;
  const currentNodeLabel = signoff
    ? `${signoff.status_name || stationName(snapshot, signoff.status_key)}（${signoff.status_key}）`
    : `${item.station_key}（${stationName(snapshot, item.station_key)}）`;
  return (
    <Section title={CONSOLE_COPY.inboxTaskTitle} right={<span>{CONSOLE_COPY.inboxTaskSource}</span>}>
      <div className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-3 py-2.5">
        <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-[11px]">
          <KV label={CONSOLE_COPY.inboxTaskIssueStatus} value={statusLabel} />
          <KV
            label={CONSOLE_COPY.inboxTaskAssignee}
            value={assigneeLabel}
            title={assigneeInfo.isId ? CONSOLE_COPY.inboxTaskAssigneeIdTitle(assigneeInfo.full) : undefined}
          />
          {signoff?.owner ? (
            <KV
              label={CONSOLE_COPY.inboxOwnerLabel}
              value={formatPerson(signoff.owner)}
              title={signoff.owner.id ?? undefined}
            />
          ) : null}
          {signoff?.executor ? (
            <KV
              label={CONSOLE_COPY.inboxExecutorLabel}
              value={formatPerson(signoff.executor)}
              title={signoff.executor.id ?? undefined}
            />
          ) : null}
          <KV label={CONSOLE_COPY.inboxTaskCurrentNode} value={currentNodeLabel} mono />
        </div>
        <RequirementsBlock
          item={item}
          href={href}
          acceptance={acceptance}
          declaredRefs={declaredRefs}
          requirements={signoff?.requirements}
        />
      </div>
    </Section>
  );
}

type ArtifactLoadState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; envelope: ArtifactEnvelope }
  | { status: "error"; message: string };

function ArtifactCard({
  entry,
  artifact,
  runId,
  demo,
  designDoc = false,
  defaultOpen = false,
}: {
  entry: InboxDecisionEntry;
  artifact: InboxArtifactRef;
  runId: string;
  demo: boolean;
  designDoc?: boolean;
  defaultOpen?: boolean;
}) {
  const item = entry.data;
  const [open, setOpen] = useState(defaultOpen);
  const [state, setState] = useState<ArtifactLoadState>({ status: "idle" });
  const kind = artifactKindForPath(artifact.path) ?? "text";
  const kindLabel =
    designDoc && kind === "markdown"
      ? CONSOLE_COPY.inboxArtifactDesignDoc
      : kind === "markdown"
        ? CONSOLE_COPY.inboxArtifactMarkdown
        : CONSOLE_COPY.inboxArtifactText;
  const loadedVersion =
    state.status === "loaded" && state.envelope.available ? state.envelope : null;

  const load = useCallback(async () => {
    if (!runId) {
      setState({
        status: "loaded",
        envelope: { available: false, code: "missing_run", message: CONSOLE_COPY.inboxArtifactMissingRun },
      });
      return;
    }
    setState({ status: "loading" });
    try {
      const raw = await api.request(
        buildArtifactUrl({ run: runId, node: item.node_id, path: artifact.path, demo }),
      );
      const parsed = parseArtifactEnvelope(raw);
      if (!parsed) throw new Error(CONSOLE_COPY.inboxArtifactInvalid);
      setState({ status: "loaded", envelope: parsed });
    } catch (caught) {
      setState({
        status: "error",
        message: caught instanceof Error ? caught.message : CONSOLE_COPY.inboxArtifactInvalid,
      });
    }
  }, [artifact.path, demo, item.node_id, runId]);

  useEffect(() => {
    if (open && state.status === "idle") void load();
  }, [load, open, state.status]);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (state.status === "error") void load();
  };

  return (
    <div className="overflow-hidden rounded-lg border border-[#e2e8f0] bg-white">
      <div className="flex flex-wrap items-start gap-2 border-b border-dashed border-[#e6ebf2] bg-[#fbfcfe] px-2.5 py-2">
        <span
          className={cn(
            "shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold",
            kind === "markdown" ? "bg-[#eef2ff] text-[#3730a3]" : "bg-[#f1f5f9] text-[#475569]",
          )}
        >
          {kindLabel}
        </span>
        <div className="min-w-0 flex-1">
          <div className="break-all text-[12px] font-bold text-[#0f172a]">{artifact.path}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-[#94a3b8]">
            {loadedVersion ? (
              <span title={loadedVersion.ref}>
                {CONSOLE_COPY.inboxArtifactCommit(shortHash(loadedVersion.commit, 8))}
              </span>
            ) : artifact.commit ? (
              <span>{CONSOLE_COPY.inboxArtifactCommit(shortHash(artifact.commit, 8))}</span>
            ) : null}
            {loadedVersion?.version_at ? (
              <span>{CONSOLE_COPY.inboxArtifactVersionAt(formatClock(loadedVersion.version_at))}</span>
            ) : null}
            {loadedVersion?.fallback ? (
              <span className="rounded bg-[#fff7ed] px-1 py-0.5 font-semibold text-[#b54708]">
                {CONSOLE_COPY.inboxArtifactFallback(shortBranchRef(loadedVersion.ref))}
              </span>
            ) : null}
            <span>{artifact.note}</span>
          </div>
        </div>
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-[#4f46e5] hover:bg-[#eef2ff] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        >
          {open ? CONSOLE_COPY.inboxArtifactCollapse : CONSOLE_COPY.inboxArtifactExpand}
          {open ? <ChevronUp className="size-3" aria-hidden="true" /> : <ChevronDown className="size-3" aria-hidden="true" />}
        </button>
      </div>
      {open ? (
        <div className="px-2.5 py-2.5">
          {state.status === "idle" || state.status === "loading" ? (
            <div role="status" className="text-[11.5px] text-[#64748b]">
              {CONSOLE_COPY.inboxArtifactLoading}
            </div>
          ) : state.status === "error" ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11.5px] text-[#b42318]"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="break-words">{state.message}</span>
            </div>
          ) : !state.envelope.available ? (
            <div className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-2 text-[11.5px] leading-5 text-[#64748b]">
              <div className="break-words">
                {state.envelope.message || CONSOLE_COPY.inboxArtifactInvalid}
              </div>
              {state.envelope.hint ? (
                <div className="mt-0.5 break-words text-[10.5px] text-[#b54708]">{state.envelope.hint}</div>
              ) : null}
              <div className="mt-0.5 flex flex-wrap items-center gap-2">
                <span className="font-mono text-[10px] text-[#94a3b8]">{state.envelope.code}</span>
                {state.envelope.retryable || state.envelope.code === "not_found" ? (
                  <button
                    type="button"
                    onClick={() => void load()}
                    className="rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold text-[#4f46e5] hover:bg-[#eef2ff] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                  >
                    {CONSOLE_COPY.inboxArtifactRetry}
                  </button>
                ) : null}
              </div>
            </div>
          ) : (
            <>
              {state.envelope.truncated ? (
                <div className="mb-1.5 text-[10.5px] text-[#b54708]">
                  {CONSOLE_COPY.inboxArtifactTruncated(state.envelope.content.length)}
                </div>
              ) : null}
              {state.envelope.content.trim().length === 0 ? (
                <div className="text-[11.5px] text-[#64748b]">{CONSOLE_COPY.inboxArtifactEmpty}</div>
              ) : state.envelope.kind === "markdown" ? (
                <div className="max-h-[340px] overflow-auto rounded-lg border border-[#eef2f7] bg-white px-3 py-2 text-[12px] leading-5 text-[#334155]">
                  <Markdown mode="minimal">{state.envelope.content}</Markdown>
                </div>
              ) : (
                <pre className="max-h-[340px] overflow-auto rounded-lg border border-[#eef2f7] bg-[#0f172a] p-2.5 font-mono text-[10.5px] leading-4 whitespace-pre-wrap text-[#cbd5e1]">
                  {state.envelope.content}
                </pre>
              )}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function severityTone(severity: string): "red" | "amber" | "gray" {
  const lower = severity.toLowerCase();
  if (lower === "blocking" || lower === "major" || lower === "high") return "red";
  if (lower === "minor" || lower === "medium") return "amber";
  return "gray";
}

function payloadString(evidence: EvidenceDetail, key: string): string {
  const value = evidence.payload[key];
  return typeof value === "string" ? value.trim() : "";
}

function EvidenceAuditDetails({
  evidence,
  commands,
}: {
  evidence: EvidenceDetail;
  commands: readonly { cmd: string; stdout_hash: string }[];
}) {
  const [open, setOpen] = useState(false);
  const genesis = /^0+$/.test(evidence.prev_hash);
  return (
    <div className="rounded-md border border-dashed border-[#e6ebf2] bg-[#fbfcfe] px-2 py-1.5">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 rounded-md text-left text-[10.5px] font-semibold text-[#64748b] hover:text-[#334155] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
      >
        <span>{CONSOLE_COPY.inboxEvidenceAudit}</span>
        <span className="inline-flex shrink-0 items-center gap-0.5 text-[#4f46e5]">
          {open ? CONSOLE_COPY.inboxEvidenceCollapse : CONSOLE_COPY.inboxEvidenceExpand}
          {open ? <ChevronUp className="size-3" aria-hidden="true" /> : <ChevronDown className="size-3" aria-hidden="true" />}
        </span>
      </button>
      {open ? (
        <div className="mt-1.5 grid gap-1 text-[10px] text-[#64748b] sm:grid-cols-2">
          <span className="break-all">
            <span className="text-[#94a3b8]">{`${CONSOLE_COPY.inboxEvidenceAuditPrevHash}：`}</span>
            <code className="font-mono">
              {genesis ? CONSOLE_COPY.inboxEvidenceGenesis : shortHash(evidence.prev_hash, 12)}
            </code>
          </span>
          <span className="break-all">
            <span className="text-[#94a3b8]">{`${CONSOLE_COPY.inboxEvidenceAuditHash}：`}</span>
            <code className="font-mono">{shortHash(evidence.hash, 12)}</code>
          </span>
          <span className="break-all">
            <span className="text-[#94a3b8]">{`${CONSOLE_COPY.inboxEvidenceAuditTime}：`}</span>
            <span className="font-mono">{formatClock(evidence.created_at)}</span>
          </span>
          <span className="break-all">
            <span className="text-[#94a3b8]">{`${CONSOLE_COPY.inboxEvidenceAuditPath}：`}</span>
            <code className="font-mono">{evidence.path}</code>
          </span>
          {commands.map((command, index) =>
            command.stdout_hash ? (
              <span key={`${command.cmd}-${index}`} className="break-all sm:col-span-2">
                <span className="text-[#94a3b8]">{`${CONSOLE_COPY.inboxEvidenceAuditStdout}：`}</span>
                <code className="font-mono">{`${command.cmd} → ${shortHash(command.stdout_hash, 12)}`}</code>
              </span>
            ) : null,
          )}
        </div>
      ) : null}
    </div>
  );
}

function EvidenceCard({
  evidence,
  changedFiles = [],
  designGate = false,
}: {
  evidence: EvidenceDetail;
  changedFiles?: readonly string[];
  designGate?: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [copied, setCopied] = useState(false);
  const commands = useMemo(() => evidenceCommands(evidence), [evidence]);
  const findings = useMemo(() => evidenceFindings(evidence), [evidence]);
  const contractRefs = useMemo(() => evidenceContractRefs(evidence), [evidence]);
  const relatedFiles = useMemo(() => evidenceRelatedFiles(evidence, changedFiles), [changedFiles, evidence]);
  const verification = useMemo(() => evidenceVerificationSummary(commands), [commands]);
  const gateChecks = useMemo(() => evidenceGateChecks(evidence), [evidence]);
  const review = useMemo(() => evidenceReviewInfo(evidence), [evidence]);
  const typeLabel =
    designGate && evidence.type === "implementation"
      ? CONSOLE_COPY.inboxDesignEvidenceLabel
      : evidence.type_label || EVIDENCE_TYPE_LABEL[evidence.type];
  const meta = evidence.summary || typeLabel;
  const chainOk = evidence.chain_ok;
  const author = payloadString(evidence, "author");
  const commit = payloadString(evidence, "commit");
  const prUrl = payloadString(evidence, "pr_url");
  const failedChecks = gateChecks.filter((check) => !check.passed);
  const passedChecks = gateChecks.filter((check) => check.passed && !check.skipped).length;
  const skippedChecks = gateChecks.filter((check) => check.skipped).length;

  const copy = async () => {
    const text = evidenceReproCommand(commands);
    if (!text || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // Clipboard access can be denied by the browser; leave the label unchanged.
    }
  };

  return (
    <div className="overflow-hidden rounded-lg border border-[#e2e8f0] bg-white">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-2.5 py-2 text-left hover:bg-[#f8fafc] focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <span
          className={cn(
            "shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold",
            evidence.type === "review"
              ? "bg-[#fef3c7] text-[#92400e]"
              : evidence.type === "implementation"
                ? "bg-[#ede9fe] text-[#5b21b6]"
                : "bg-[#eef2ff] text-[#3730a3]",
          )}
        >
          {typeLabel}
        </span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-[#64748b]">{meta}</span>
        <span
          title={chainOk ? CONSOLE_COPY.inboxEvidenceChainOkTitle : CONSOLE_COPY.inboxEvidenceChainBadTitle}
          className="shrink-0"
        >
          <TonePill tone={chainOk ? "green" : "red"} className="shrink-0 px-1.5 text-[10px]">
            {chainOk ? CONSOLE_COPY.inboxEvidenceChainOk : CONSOLE_COPY.inboxEvidenceChainBad}
          </TonePill>
        </span>
        <span className="inline-flex shrink-0 items-center gap-0.5 text-[10.5px] text-[#64748b]">
          {open ? CONSOLE_COPY.inboxEvidenceCollapse : CONSOLE_COPY.inboxEvidenceExpand}
          {open ? <ChevronUp className="size-3" aria-hidden="true" /> : <ChevronDown className="size-3" aria-hidden="true" />}
        </span>
      </button>
      {open ? (
        <div className="space-y-2 border-t border-[#eef2f7] px-2.5 py-2.5">
          {evidence.type === "implementation" ? (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-[#64748b]">
                <span>
                  {CONSOLE_COPY.inboxEvidenceMetaAuthor}{" "}
                  <span className="font-semibold text-[#334155]">{author || "—"}</span>
                </span>
                <span>
                  {CONSOLE_COPY.inboxEvidenceMetaCommit}{" "}
                  <code className="font-mono text-[#334155]">{commit ? shortHash(commit, 8) : "—"}</code>
                </span>
              </div>

              {evidence.type === "implementation" && (contractRefs.acceptance.length > 0 || designGate) ? (
                <div className="rounded-md border border-[#eef2f7] bg-[#fbfcfe] px-2 py-1.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="text-[10.5px] font-bold text-[#475569]">
                      {CONSOLE_COPY.inboxEvidenceContractTitle}
                    </div>
                    {contractRefs.acceptance.length > 0 ? (
                      <span className="text-[10px] text-[#94a3b8]">
                        {CONSOLE_COPY.inboxTaskAcceptanceCount(contractRefs.acceptance.length)}
                      </span>
                    ) : null}
                  </div>
                  {contractRefs.acceptance.length > 0 ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {contractRefs.acceptance.map((ref) => (
                        <span
                          key={ref}
                          className="rounded-md border border-[#c7d2fe] bg-[#eef2ff] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#3730a3]"
                        >
                          {ref}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="mt-1 text-[10.5px] text-[#64748b]">
                      {CONSOLE_COPY.inboxEvidenceContractNone}
                    </div>
                  )}
                </div>
              ) : null}

              {relatedFiles.changed.length > 0 || relatedFiles.reference.length > 0 ? (
                <div className="rounded-md border border-[#eef2f7] bg-[#fbfcfe] px-2 py-1.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="text-[10.5px] font-bold text-[#475569]">
                      {CONSOLE_COPY.inboxEvidenceContractFiles}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[#94a3b8]">
                      {relatedFiles.changed.length > 0 ? (
                        <span>{CONSOLE_COPY.inboxEvidenceFilesChanged(relatedFiles.changed.length)}</span>
                      ) : null}
                      {relatedFiles.reference.length > 0 ? (
                        <span>{CONSOLE_COPY.inboxEvidenceFilesReference(relatedFiles.reference.length)}</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-[10.5px] text-[#64748b]">
                    {relatedFiles.changed.map((file) => (
                      <span key={file} className="inline-flex min-w-0 items-center gap-1">
                        <span className="shrink-0 rounded-md border border-[#c7d2fe] bg-[#eef2ff] px-1.5 py-0.5 text-[10px] font-bold text-[#3730a3]">
                          {CONSOLE_COPY.inboxEvidenceTagChanged}
                        </span>
                        <MonoTag>{file}</MonoTag>
                      </span>
                    ))}
                    {relatedFiles.reference.map((file) => (
                      <span key={file} className="inline-flex min-w-0 items-center gap-1">
                        <span className="shrink-0 rounded-md border border-[#e2e8f0] bg-[#f1f5f9] px-1.5 py-0.5 text-[10px] font-bold text-[#64748b]">
                          {CONSOLE_COPY.inboxEvidenceTagReference}
                        </span>
                        <MonoTag>{file}</MonoTag>
                      </span>
                    ))}
                  </div>
                  {relatedFiles.reference.length > 0 ? (
                    <div className="mt-1 text-[10px] leading-4 text-[#94a3b8]">
                      {CONSOLE_COPY.inboxEvidenceFilesHint}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {commands.length > 0 ? (
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-bold text-[#475569]">
                      {designGate
                        ? CONSOLE_COPY.inboxDesignEvidenceChecksTitle(commands.length)
                        : CONSOLE_COPY.inboxEvidenceTestsTitle(commands.length)}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copy()}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold text-[#4f46e5] hover:bg-[#eef2ff] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                    >
                      <Copy className="size-3" aria-hidden="true" />
                      {copied ? CONSOLE_COPY.inboxEvidenceCopied : CONSOLE_COPY.inboxEvidenceCopyCommands}
                    </button>
                  </div>
                  <div
                    className={cn(
                      "mt-1 rounded-md px-2 py-1 text-[10.5px] leading-4 font-semibold",
                      verification.failed > 0
                        ? "bg-[#fef3f2] text-[#b42318]"
                        : verification.docOnly
                          ? "bg-[#fffaeb] text-[#b54708]"
                          : "bg-[#ecfdf3] text-[#067647]",
                    )}
                  >
                    {verification.failed > 0
                      ? CONSOLE_COPY.inboxEvidenceTestsFailed(verification.failed)
                      : verification.docOnly
                        ? CONSOLE_COPY.inboxEvidenceTestsDocOnly(commands.length)
                        : CONSOLE_COPY.inboxEvidenceTestsAllPass(verification.automated)}
                  </div>
                  <div className="mt-1 space-y-1">
                    {commands.map((command, index) => (
                      <div
                        key={`${command.cmd}-${index}`}
                        className={cn(
                          "rounded-md border px-2 py-1.5",
                          command.exit_code === 0 ? "border-[#eef2f7] bg-[#fbfcfe]" : "border-[#fecdca] bg-[#fff5f4]",
                        )}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <code className="min-w-0 flex-1 break-all font-mono text-[10.5px] text-[#0f172a]">
                            {command.cmd}
                          </code>
                          <span className="shrink-0 rounded-md border border-[#e2e8f0] bg-[#f1f5f9] px-1.5 py-0.5 text-[9.5px] font-semibold text-[#475569]">
                            {evidenceCommandKindLabel(command.cmd)}
                          </span>
                          <span
                            className={cn(
                              "shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-bold",
                              command.exit_code === 0 ? "bg-[#ecfdf3] text-[#067647]" : "bg-[#fef3f2] text-[#b42318]",
                            )}
                          >
                            {CONSOLE_COPY.inboxEvidenceExit(command.exit_code)}
                          </span>
                        </div>
                        {command.tail ? (
                          <pre className="mt-1 max-h-[96px] overflow-auto font-mono text-[10px] leading-4 break-words whitespace-pre-wrap text-[#64748b]">
                            {command.tail}
                          </pre>
                        ) : null}
                      </div>
                    ))}
                  </div>
                  {verification.docOnly && verification.failed === 0 ? (
                    <div className="mt-1 text-[10px] leading-4 text-[#94a3b8]">
                      {CONSOLE_COPY.inboxEvidenceTestsDocOnlyNote(commands.length)}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="rounded-md border border-[#fedf89] bg-[#fffaeb] px-2 py-1 text-[10.5px] font-semibold text-[#b54708]">
                  {designGate
                    ? CONSOLE_COPY.inboxDesignEvidenceChecksNone
                    : CONSOLE_COPY.inboxEvidenceTestsNone}
                </div>
              )}
            </>
          ) : null}

          {evidence.type === "review" ? (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-[#64748b]">
                <span className="font-semibold text-[#334155]">
                  {review.approve ? CONSOLE_COPY.inboxEvidenceReviewApprove : CONSOLE_COPY.inboxEvidenceReviewReject}
                </span>
                <span>
                  {CONSOLE_COPY.inboxEvidenceMetaReviewer}{" "}
                  <span className="font-semibold text-[#334155]">{review.reviewer || "—"}</span>
                </span>
                <span>
                  {CONSOLE_COPY.inboxEvidenceMetaAuthor} <span className="text-[#334155]">{review.author || "—"}</span>
                </span>
                <span className={review.independent ? "text-[#067647]" : "text-[#b42318]"}>
                  {review.independent
                    ? CONSOLE_COPY.inboxEvidenceReviewIndependent
                    : CONSOLE_COPY.inboxEvidenceReviewSameAuthor}
                </span>
              </div>
              {findings.length > 0 ? (
                <div>
                  <div className="text-[10.5px] font-bold text-[#475569]">
                    {CONSOLE_COPY.inboxEvidenceFindings(findings.length)}
                  </div>
                  <div className="mt-1 space-y-1">
                    {findings.map((finding, index) => (
                      <div
                        key={`${finding.message}-${index}`}
                        className="flex flex-wrap items-start gap-1.5 rounded-md border border-[#eef2f7] bg-[#fbfcfe] px-2 py-1.5"
                      >
                        <TonePill
                          tone={severityTone(finding.severity)}
                          dot={false}
                          className="shrink-0 px-1.5 text-[10px]"
                        >
                          {finding.severity}
                        </TonePill>
                        <span className="min-w-0 flex-1 break-words text-[11px] leading-4 text-[#334155]">
                          {finding.message}
                        </span>
                        {finding.file ? (
                          <code className="shrink-0 font-mono text-[10px] text-[#64748b]">
                            {`${finding.file}${finding.line ? `:${finding.line}` : ""}`}
                          </code>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="text-[10.5px] text-[#64748b]">{CONSOLE_COPY.inboxEvidenceReviewNoFindings}</div>
              )}
            </>
          ) : null}

          {evidence.type === "gate" ? (
            <>
              <div
                className={cn(
                  "rounded-md px-2 py-1 text-[10.5px] leading-4 font-semibold",
                  failedChecks.length > 0 ? "bg-[#fef3f2] text-[#b42318]" : "bg-[#ecfdf3] text-[#067647]",
                )}
              >
                {failedChecks.length > 0
                  ? CONSOLE_COPY.inboxEvidenceGateFailed(failedChecks.length)
                  : CONSOLE_COPY.inboxEvidenceGateAllPass(passedChecks, skippedChecks)}
              </div>
              {failedChecks.length > 0 ? (
                <div className="space-y-1">
                  {failedChecks.map((check, index) => (
                    <div
                      key={`${check.id}-${index}`}
                      className="rounded-md border border-[#fecdca] bg-[#fff5f4] px-2 py-1.5"
                    >
                      <div className="text-[11px] font-semibold text-[#b42318]">{check.label}</div>
                      <div className="mt-0.5 break-words text-[10.5px] leading-4 text-[#64748b]">{check.detail}</div>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}

          {evidence.type === "merge" ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-[#64748b]">
              <span>
                {CONSOLE_COPY.inboxEvidenceMergeTarget}{" "}
                <span className="font-semibold text-[#334155]">
                  {payloadString(evidence, "target_branch") || "—"}
                </span>
              </span>
              <span>
                {CONSOLE_COPY.inboxEvidenceMergeCommit}{" "}
                <code className="font-mono text-[#334155]">{commit ? shortHash(commit, 8) : "—"}</code>
              </span>
              {prUrl.startsWith("http") ? (
                <a
                  href={prUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-[#4f46e5] hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                >
                  {CONSOLE_COPY.inboxEvidenceMergePr}
                  <ExternalLink className="size-3" aria-hidden="true" />
                </a>
              ) : null}
            </div>
          ) : null}

          {evidence.chain_ok ? null : (
            <div className="rounded-md border border-[#fecdca] bg-[#fef3f2] px-2 py-1 text-[10.5px] font-semibold text-[#b42318]">
              {evidence.chain_error || CONSOLE_COPY.inboxEvidenceChainBad}
            </div>
          )}

          <EvidenceAuditDetails evidence={evidence} commands={commands} />
        </div>
      ) : null}
    </div>
  );
}

function SignoffSummaryStrip({
  entry,
  snapshot,
  evidence,
  artifacts,
  designGate,
}: {
  entry: InboxDecisionEntry;
  snapshot: ConsoleSnapshot;
  evidence: readonly EvidenceDetail[];
  artifacts: readonly InboxArtifactRef[];
  designGate: boolean;
}) {
  if (entry.kind !== "signoff") return null;
  const item = entry.data;
  const node = snapshot.nodes.find((candidate) => candidate.id === item.node_id) ?? null;
  const latestImpl = latestImplementationEvidence(evidence);
  const commands = latestImpl ? evidenceCommands(latestImpl) : [];
  const verification = evidenceVerificationSummary(commands);
  const acceptanceCount = (node?.acs?.length ?? 0) || nodeAcceptanceRefs(evidence).length;
  const review = signoffReviewState(item, evidence);
  const primaryCommit = artifacts[0]?.commit ?? "";
  const toneClass = {
    ok: "border-[#abefc6] bg-[#f6fdf9] text-[#067647]",
    warn: "border-[#fedf89] bg-[#fffcf5] text-[#b54708]",
    muted: "border-[#e2e8f0] bg-[#fbfcfe] text-[#64748b]",
  } as const;
  const cards: Array<{ key: string; label: string; value: string; tone: keyof typeof toneClass }> = [
    {
      key: "doc",
      label: designGate ? CONSOLE_COPY.inboxSummaryDocDesign : CONSOLE_COPY.inboxSummaryDocMaterials,
      value:
        artifacts.length > 0
          ? CONSOLE_COPY.inboxSummaryDocPresent(primaryCommit ? shortHash(primaryCommit, 8) : "")
          : CONSOLE_COPY.inboxSummaryDocNone,
      tone: artifacts.length > 0 ? "ok" : "warn",
    },
    {
      key: "requirements",
      label: CONSOLE_COPY.inboxSummaryRequirements,
      value:
        acceptanceCount > 0
          ? CONSOLE_COPY.inboxSummaryReqCount(acceptanceCount)
          : CONSOLE_COPY.inboxSummaryReqNone,
      tone: acceptanceCount > 0 ? "ok" : "muted",
    },
    {
      key: "checks",
      label: designGate ? CONSOLE_COPY.inboxSummaryChecksDesign : CONSOLE_COPY.inboxSummaryChecksOther,
      value:
        commands.length === 0
          ? CONSOLE_COPY.inboxSummaryChecksNone
          : verification.failed > 0
            ? CONSOLE_COPY.inboxSummaryChecksFailed(verification.failed)
            : verification.docOnly
              ? CONSOLE_COPY.inboxSummaryChecksDocOnly(commands.length)
              : CONSOLE_COPY.inboxSummaryChecksAutomated(verification.automatedPassed),
      tone: commands.length === 0 || verification.failed > 0 || verification.docOnly ? "warn" : "ok",
    },
    {
      key: "review",
      label: CONSOLE_COPY.inboxSummaryReview,
      value: review.label,
      tone:
        review.state === "approved"
          ? "ok"
          : review.state === "rejected" || review.state === "failed" || review.state === "pending"
            ? "warn"
            : "muted",
    },
  ];
  return (
    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
      {cards.map((card) => (
        <div key={card.key} className={cn("min-w-0 rounded-lg border px-2 py-1.5", toneClass[card.tone])}>
          <div className="text-[10px] font-semibold opacity-70">{card.label}</div>
          <div className="mt-0.5 break-words text-[11px] font-bold">{card.value}</div>
        </div>
      ))}
    </div>
  );
}

function EvidenceSection({ entry, snapshot }: { entry: InboxDecisionEntry; snapshot: ConsoleSnapshot }) {
  const item = entry.data;
  const runId = runIdForItem(snapshot, item);
  const demo = snapshot.source.mode === "demo";
  const evidence = useMemo(
    () =>
      evidenceForNode(snapshot, item.node_id)
        .slice()
        .sort((a, b) => a.seq - b.seq || a.created_at.localeCompare(b.created_at)),
    [snapshot, item.node_id],
  );
  const artifacts = useMemo(
    () => inboxArtifacts(item, evidence).filter((artifact) => artifact.previewable),
    [item, evidence],
  );
  const changedFiles = useMemo(() => inboxChangedFiles(item, evidence), [item, evidence]);
  const otherFiles = changedFiles.filter((file) => !isPreviewableArtifactPath(file.path));
  const isEmpty = artifacts.length === 0 && otherFiles.length === 0 && evidence.length === 0;
  const designGate = isDesignGate(item);
  const [showAuditRecords, setShowAuditRecords] = useState(false);
  const primaryEvidence = designGate
    ? evidence.filter((record) => record.type === "review")
    : evidence;
  const auditEvidence = designGate
    ? evidence.filter((record) => record.type !== "review")
    : [];
  const primaryArtifactIndex = Math.max(
    artifacts.findIndex((artifact) => artifactKindForPath(artifact.path) === "markdown"),
    0,
  );

  return (
    <Section
      title={CONSOLE_COPY.inboxArtifactsTitle}
      right={
        <>
          <span>{CONSOLE_COPY.inboxArtifactsCount(artifacts.length, evidence.length)}</span>
          <span aria-hidden="true">{"·"}</span>
          <span>{CONSOLE_COPY.inboxArtifactsGroupedBy(item.issue_identifier)}</span>
        </>
      }
    >
      {isEmpty ? (
        <div className="rounded-lg border border-dashed border-[#e2e8f0] bg-[#fbfcfe] px-3 py-3 text-center text-[11.5px] text-[#94a3b8]">
          {CONSOLE_COPY.inboxArtifactsEmpty}
        </div>
      ) : (
        <div className="space-y-2">
          <SignoffSummaryStrip
            entry={entry}
            snapshot={snapshot}
            evidence={evidence}
            artifacts={artifacts}
            designGate={designGate}
          />
          {artifacts.map((artifact, index) => (
            <ArtifactCard
              key={artifact.path}
              entry={entry}
              artifact={artifact}
              runId={runId}
              demo={demo}
              designDoc={designGate}
              defaultOpen={index === primaryArtifactIndex}
            />
          ))}
          {otherFiles.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-2 text-[11px] text-[#64748b]">
              <span className="font-semibold text-[#475569]">{CONSOLE_COPY.inboxOtherChangedFiles}</span>
              {otherFiles.map((file) => (
                <MonoTag key={file.path}>{file.path}</MonoTag>
              ))}
            </div>
          ) : null}
          {primaryEvidence.map((record) => (
            <EvidenceCard
              key={record.id}
              evidence={record}
              designGate={designGate}
              changedFiles={changedFiles.map((file) => file.path)}
            />
          ))}
          {auditEvidence.length > 0 ? (
            <div className="overflow-hidden rounded-lg border border-[#e2e8f0] bg-white">
              <button
                type="button"
                onClick={() => setShowAuditRecords((value) => !value)}
                aria-expanded={showAuditRecords}
                className="flex w-full items-center gap-2 px-2.5 py-2 text-left hover:bg-[#f8fafc] focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                <span className="min-w-0 flex-1 truncate text-[11px] text-[#64748b]">
                  {CONSOLE_COPY.inboxEvidenceAuditToggle(auditEvidence.length)}
                </span>
                <span className="inline-flex shrink-0 items-center gap-0.5 text-[10.5px] text-[#64748b]">
                  {showAuditRecords ? CONSOLE_COPY.inboxEvidenceCollapse : CONSOLE_COPY.inboxEvidenceExpand}
                  {showAuditRecords ? (
                    <ChevronUp className="size-3" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="size-3" aria-hidden="true" />
                  )}
                </span>
              </button>
              {showAuditRecords ? (
                <div className="space-y-2 border-t border-[#eef2f7] p-2">
                  {auditEvidence.map((record) => (
                    <EvidenceCard
                      key={record.id}
                      evidence={record}
                      designGate={designGate}
                      changedFiles={changedFiles.map((file) => file.path)}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </Section>
  );
}

function GateCheckRow({ condition }: { condition: InboxCondition }) {
  const state = gateConditionState(condition);
  const label = inboxGateConditionLabel(condition);
  const detailText = gateCheckDetailText(condition.id, state !== "fail", condition.detail);
  return (
    <div
      className={cn(
        "flex flex-wrap items-start gap-2 rounded-lg border px-2.5 py-2",
        state === "fail"
          ? "border-[#fecdca] bg-[#fef3f2]"
          : state === "skip"
            ? "border-[#e2e8f0] bg-[#f8fafc]"
            : "border-[#eef2f7] bg-[#fbfcfe]",
      )}
    >
      <span
        className={cn(
          "mt-0.5 shrink-0",
          state === "pass" ? "text-[#16a34a]" : state === "fail" ? "text-[#dc2626]" : "text-[#94a3b8]",
        )}
        aria-hidden="true"
      >
        {state === "pass" ? (
          <CheckCircle2 className="size-3.5" />
        ) : state === "fail" ? (
          <XCircle className="size-3.5" />
        ) : (
          <CircleSlash className="size-3.5" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[11.5px] font-semibold text-[#334155]">{label}</span>
        <span className="mt-0.5 block break-words text-[10.5px] leading-4 text-[#64748b]">
          {detailText || CONSOLE_COPY.uncertainty}
        </span>
        {state === "fail" ? (
          <span className="mt-1 block break-words text-[10.5px] leading-4 text-[#b54708]">
            {gateConditionFixHint(condition)}
          </span>
        ) : null}
        {condition.id || condition.detail ? (
          <InboxTechDetails>
            {condition.id ? <span>{`condition_id: ${condition.id}`}</span> : null}
            {condition.detail ? <span>{`raw: ${condition.detail}`}</span> : null}
          </InboxTechDetails>
        ) : null}
      </span>
      {state === "fail" ? (
        <span className="shrink-0 self-center text-[10.5px] font-semibold text-[#b42318]">
          {CONSOLE_COPY.inboxGateFailNote}
        </span>
      ) : null}
    </div>
  );
}

export interface SignoffResult {
  choice: "approve" | "reject";
  actor: string;
  gateName: string;
  nodeIdentifier: string;
  nextStatusKey: string | null;
  backStatusKey: string | null;
}

export function SignoffDetail({
  entry,
  snapshot,
  onOpenRun,
  issueHref,
  onDone,
}: {
  entry: { kind: "signoff"; key: string; data: InboxSignoff };
  snapshot: ConsoleSnapshot;
  onOpenRun?: (runId: string, nodeId: string) => void;
  issueHref?: (issue: InboxIssueLink) => string | null;
  onDone: (message: string, result: SignoffResult) => void;
}) {
  const item = entry.data;
  const run = runForItem(snapshot, item);
  const runId = runIdForItem(snapshot, item);
  const loginActor = useLoginActor();
  const fallbackActor = run?.initiator && run.initiator !== "—" ? run.initiator : "";
  const defaultActor = loginActor || fallbackActor;
  const [actor, setActor] = useState(defaultActor);
  const actorTouchedRef = useRef(false);
  useEffect(() => {
    if (!actorTouchedRef.current && defaultActor && defaultActor !== actor) setActor(defaultActor);
  }, [actor, defaultActor]);
  const [comment, setComment] = useState("");
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [showGateDetails, setShowGateDetails] = useState(false);
  const [submittingChoice, setSubmittingChoice] = useState<"approve" | "reject" | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const conditionStates = item.conditions.map((condition) => gateConditionState(condition));
  const passedConditions = item.conditions.filter((_condition, index) => conditionStates[index] === "pass");
  const failedConditions = item.conditions.filter((_condition, index) => conditionStates[index] === "fail");
  const skippedConditions = item.conditions.filter((_condition, index) => conditionStates[index] === "skip");
  const passCount = passedConditions.length;
  const failedCount = failedConditions.length;
  const skippedCount = skippedConditions.length;
  const hasActor = actor.trim().length > 0;
  const approveBlocked = signoffActionBlockedReason("approve", { hasActor, failedCount, submitting });
  const rejectBlocked = signoffActionBlockedReason("reject", { hasActor, failedCount, submitting });
  const canApprove = approveBlocked === null;
  const canReject = rejectBlocked === null;
  const signerCandidates = useMemo(() => {
    const names = [
      ...(loginActor ? [loginActor] : []),
      ...(snapshot.directory?.members.map((member) => member.name) ?? []),
      ...(snapshot.directory?.agents.map((agent) => agent.name) ?? []),
    ];
    return [...new Set(names.filter((name) => name.trim().length > 0))];
  }, [loginActor, snapshot.directory]);

  const submit = async (choice: "approve" | "reject") => {
    if (!hasActor || submitting) return;
    if (choice === "approve" && failedCount > 0) return;
    setSubmitting(true);
    setSubmittingChoice(choice);
    setError(null);
    const payload: DecisionRequest = {
      kind: "signoff",
      run_id: runId,
      node_id: item.node_id,
      node_identifier: item.node_identifier,
      issue_id: item.issue_id,
      issue_identifier: item.issue_identifier,
      gate_name: item.gate_name,
      status_from: item.status_key,
      next_status_key: item.next_status_key,
      back_status_key: item.back_status_key,
      choice,
      actor: actor.trim(),
      comment,
      auto_advance: autoAdvance,
      conditions: item.conditions.map((condition, index) => {
        const state = conditionStates[index];
        const checked = state === "skip" ? condition.checked : state === "pass";
        return { label: condition.label, checked };
      }),
      evidence_path: item.evidence_path,
      gate_hash: item.gate_hash,
    };
    try {
      await postDecision(payload);
      onDone(
        `${CONSOLE_COPY.inboxSubmitted} · ${item.node_identifier} · ${choice === "approve" ? "同意" : CONSOLE_COPY.inboxReject}`,
        {
          choice,
          actor: actor.trim(),
          gateName: item.gate_name,
          nodeIdentifier: item.node_identifier,
          nextStatusKey: item.next_status_key,
          backStatusKey: item.back_status_key,
        },
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "决策写回失败");
    } finally {
      setSubmitting(false);
      setSubmittingChoice(null);
    }
  };

  return (
    <>
      <DetailHeader entry={entry} snapshot={snapshot} onOpenRun={onOpenRun} issueHref={issueHref} />
      <div className="divide-y divide-[#eef2f7] border-t border-[#eef2f7]">
        <TaskContext entry={entry} snapshot={snapshot} issueHref={issueHref} />
        <InboxLastStopSection item={item} snapshot={snapshot} />
        <InboxRunProcessSection item={item} snapshot={snapshot} />
        <EvidenceSection entry={entry} snapshot={snapshot} />
        <Section
          title={CONSOLE_COPY.inboxGateTitle}
          right={
            failedCount > 0 ? (
              <SummaryChip tone="red">{CONSOLE_COPY.inboxGateFailSummary(failedCount)}</SummaryChip>
            ) : null
          }
          hint={CONSOLE_COPY.inboxGateHint}
        >
          {item.evidence_path ? (
            <InboxTechDetails>
              <span>{CONSOLE_COPY.inboxGatePath(item.evidence_path)}</span>
            </InboxTechDetails>
          ) : null}
          <div className="space-y-1.5">
            {failedConditions.map((condition, index) => (
              <GateCheckRow key={`${condition.id}:${index}`} condition={condition} />
            ))}
            {passCount > 0 ? (
              <div className="overflow-hidden rounded-lg border border-[#eef2f7] bg-[#fbfcfe]">
                <div className="flex flex-wrap items-center gap-2 px-2.5 py-2">
                  <CheckCircle2 className="size-3.5 shrink-0 text-[#16a34a]" aria-hidden="true" />
                  <span className="min-w-0 flex-1 text-[11.5px] font-semibold text-[#334155]">
                    {CONSOLE_COPY.inboxGateSelfCheck(passCount, skippedCount)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowGateDetails((value) => !value)}
                    aria-expanded={showGateDetails}
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold text-[#4f46e5] hover:bg-[#eef2ff] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                  >
                    {showGateDetails ? CONSOLE_COPY.inboxGateDetailsHide : CONSOLE_COPY.inboxGateDetailsShow}
                    {showGateDetails ? (
                      <ChevronUp className="size-3" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="size-3" aria-hidden="true" />
                    )}
                  </button>
                </div>
                {showGateDetails ? (
                  <div className="space-y-1 border-t border-[#eef2f7] px-2.5 py-2">
                    {passedConditions.map((condition, index) => (
                      <GateCheckRow key={`${condition.id}:${index}`} condition={condition} />
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            {skippedConditions.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-[#f8fafc] px-2.5 py-1.5 text-[10.5px] text-[#64748b]">
                <CircleSlash className="size-3 shrink-0 text-[#94a3b8]" aria-hidden="true" />
                <span>
                  {CONSOLE_COPY.inboxGateSkippedSummary(
                    skippedConditions.length,
                    skippedConditions.map((condition) => condition.label).join("、"),
                  )}
                </span>
              </div>
            ) : null}
            {item.conditions.length === 0 ? (
              <div className="text-[11px] text-[#94a3b8]">{CONSOLE_COPY.inboxNoConditions}</div>
            ) : null}
          </div>
        </Section>
        <section className="px-4 py-3.5">
          <textarea
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            disabled={submitting}
            rows={2}
            placeholder={CONSOLE_COPY.inboxCommentPlaceholderSignoff}
            aria-label="签认意见"
            className="w-full resize-y rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-[12px] text-[#0f172a] outline-none placeholder:text-[#94a3b8] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60"
          />

          {error ? (
            <div
              role="alert"
              className="mt-2 flex items-start gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11.5px] text-[#b42318]"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="break-words">{error}</span>
            </div>
          ) : null}

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <ActorInput
                value={actor}
                onChange={(value) => {
                  actorTouchedRef.current = true;
                  setActor(value);
                }}
                disabled={submitting}
                hint={loginActor ? `${CONSOLE_COPY.inboxSignerHint} · ${CONSOLE_COPY.inboxSignerLogin(loginActor)}` : CONSOLE_COPY.inboxSignerHint}
                candidates={signerCandidates}
              />
              <label className="flex items-center gap-1.5 text-[11px] text-[#64748b]">
                <input
                  type="checkbox"
                  checked={autoAdvance}
                  disabled={submitting || (!item.next_status_key && !item.back_status_key)}
                  onChange={(event) => setAutoAdvance(event.target.checked)}
                  className="size-3.5 accent-[#4f46e5]"
                />
                {item.next_status_key
                  ? CONSOLE_COPY.inboxAutoAdvance(stationName(snapshot, item.next_status_key))
                  : CONSOLE_COPY.inboxAutoAdvanceNone}
              </label>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {rejectBlocked ? (
                <span id="signoff-reject-blocked" className="text-[10.5px] text-[#b54708]">
                  {rejectBlocked}
                </span>
              ) : null}
              <button
                type="button"
                disabled={!canReject}
                aria-describedby={rejectBlocked ? "signoff-reject-blocked" : undefined}
                onClick={() => void submit("reject")}
                className={cn(buttonClass.base, buttonClass.default)}
              >
                {submittingChoice === "reject" ? CONSOLE_COPY.inboxSubmitting : CONSOLE_COPY.inboxReject}
              </button>
              {approveBlocked ? (
                <span id="signoff-approve-blocked" className="text-[10.5px] text-[#b54708]">
                  {approveBlocked}
                </span>
              ) : null}
              <button
                type="button"
                disabled={!canApprove}
                aria-describedby={approveBlocked ? "signoff-approve-blocked" : undefined}
                onClick={() => void submit("approve")}
                className={cn(buttonClass.base, buttonClass.primary)}
              >
                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                {submittingChoice === "approve" ? CONSOLE_COPY.inboxSubmitting : CONSOLE_COPY.inboxApprove}
              </button>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}

const ESCALATION_OPTIONS: Array<{ choice: DecisionChoice; letter: string; label: string; desc: string }> = [
  { choice: "retry_extra", letter: "A", label: CONSOLE_COPY.inboxEscOptionARetryLabel, desc: CONSOLE_COPY.inboxEscOptionARetryDesc },
  { choice: "adjust_acceptance", letter: "B", label: CONSOLE_COPY.inboxEscOptionBAdjustLabel, desc: CONSOLE_COPY.inboxEscOptionBAdjustDesc },
  { choice: "manual_takeover", letter: "C", label: CONSOLE_COPY.inboxEscOptionCManualLabel, desc: CONSOLE_COPY.inboxEscOptionCManualDesc },
  { choice: "terminate", letter: "D", label: CONSOLE_COPY.inboxEscOptionDTerminateLabel, desc: CONSOLE_COPY.inboxEscOptionDTerminateDesc },
];

export function EscalationDecisionSection({
  item,
  snapshot,
  runId,
  onDone,
}: {
  item: InboxEscalation;
  snapshot: ConsoleSnapshot;
  runId: string;
  onDone: (message: string) => void;
}) {
  const run = runForItem(snapshot, item);
  const defaultActor = run?.initiator && run.initiator !== "—" ? run.initiator : "";
  const [actor, setActor] = useState(defaultActor);
  const [comment, setComment] = useState("");
  const [choice, setChoice] = useState<DecisionChoice | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectedOption = ESCALATION_OPTIONS.find((option) => option.choice === choice) ?? null;

  const submit = async () => {
    if (!choice || submitting || !actor.trim()) return;
    setSubmitting(true);
    setError(null);
    const payload: DecisionRequest = {
      kind: "escalation",
      run_id: runId,
      node_id: item.node_id,
      node_identifier: item.node_identifier,
      issue_id: item.issue_id,
      issue_identifier: item.issue_identifier,
      gate_name: item.gate_name,
      status_from: "",
      choice,
      actor: actor.trim(),
      comment,
      reason: item.reason,
      attempts: item.attempts.map((attempt) => ({
        attempt: attempt.attempt,
        verdict: attempt.verdict,
        reason: attempt.reason,
        evidence_path: attempt.evidence_path,
        at: attempt.at,
      })),
      evidence_path: item.evidence_path,
      gate_hash: item.gate_hash,
    };
    try {
      await postDecision(payload);
      onDone(`${CONSOLE_COPY.inboxSubmitted} · ${item.node_identifier} · ${selectedOption?.label ?? choice}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "决策写回失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Section title={CONSOLE_COPY.inboxOptionsTitle}>
      <fieldset>
        <legend className="sr-only">{CONSOLE_COPY.inboxOptionsTitle}</legend>
        <div className="grid gap-1.5">
          {ESCALATION_OPTIONS.map((option) => {
            const active = choice === option.choice;
            return (
              <label
                key={option.choice}
                className={cn(
                  "flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2",
                  active
                    ? "border-[#818cf8] bg-[#f7f8ff]"
                    : "border-[#eef2f7] bg-[#fbfcfe] hover:border-[#e2e8f0]",
                )}
              >
                <input
                  type="radio"
                  name={`escalation-${item.id}`}
                  checked={active}
                  disabled={submitting}
                  onChange={() => {
                    setChoice(option.choice);
                  }}
                  className="mt-1 size-3.5 accent-[#4f46e5]"
                />
                <span className="min-w-0">
                  <span className="block text-[12px] font-semibold text-[#0f172a]">
                    <span className="mr-1.5 rounded bg-[#eef2ff] px-1.5 py-0.5 font-mono text-[10px] text-[#3730a3]">
                      {option.letter}
                    </span>
                    {option.label}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-[#64748b]">{option.desc}</span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <div className="mt-2.5 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-2.5 py-2 text-[10.5px] leading-4 text-[#64748b]">
        {CONSOLE_COPY.inboxEscOptionNote}
      </div>

      <textarea
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        disabled={submitting}
        rows={2}
        placeholder={CONSOLE_COPY.inboxCommentPlaceholderEscalation}
        aria-label="决策说明"
        className="mt-2.5 w-full resize-y rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-[12px] text-[#0f172a] outline-none placeholder:text-[#94a3b8] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60"
      />

      {error ? (
        <div
          role="alert"
          className="mt-2 flex items-start gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11.5px] text-[#b42318]"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="break-words">{error}</span>
        </div>
      ) : null}

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
        <ActorInput
          value={actor}
          onChange={(value) => {
            setActor(value);
          }}
          disabled={submitting}
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              setChoice(null);
              setComment("");
            }}
            className={cn(buttonClass.base, buttonClass.default)}
          >
            {CONSOLE_COPY.inboxCancel}
          </button>
          <button
            type="button"
            disabled={submitting || !choice || !actor.trim()}
            onClick={() => void submit()}
            className={cn(buttonClass.base, buttonClass.primary)}
          >
            {submitting ? CONSOLE_COPY.inboxSubmitting : CONSOLE_COPY.inboxSubmitDecision}
          </button>
        </div>
      </div>
    </Section>
  );
}

export function EscalationDetail({
  entry,
  snapshot,
  onOpenRun,
  issueHref,
  onDone,
}: {
  entry: { kind: "escalation"; key: string; data: InboxEscalation };
  snapshot: ConsoleSnapshot;
  onOpenRun?: (runId: string, nodeId: string) => void;
  issueHref?: (issue: InboxIssueLink) => string | null;
  onDone: (message: string) => void;
}) {
  const item = entry.data;
  const runId = runIdForItem(snapshot, item);

  return (
    <>
      <DetailHeader entry={entry} snapshot={snapshot} onOpenRun={onOpenRun} issueHref={issueHref} />
      <div className="divide-y divide-[#eef2f7] border-t border-[#eef2f7]">
        <TaskContext entry={entry} snapshot={snapshot} issueHref={issueHref} />
        <InboxLastStopSection item={item} snapshot={snapshot} />
        <InboxRunProcessSection item={item} snapshot={snapshot} />
        <Section
          title={CONSOLE_COPY.inboxReasonTitle}
          right={<span>{CONSOLE_COPY.inboxMaxRetries(item.max_retries)}</span>}
        >
          <div className="rounded-lg border border-[#fecdca] bg-[#fef3f2] px-3 py-2.5">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-[#b42318]" aria-hidden="true" />
              <p className="min-w-0 break-words text-[11.5px] leading-5 text-[#7a271a]">{item.reason}</p>
            </div>
          </div>
          {item.attempts.length > 0 ? (
            <div className="mt-3 space-y-1.5">
              <div className="text-[11px] font-bold text-[#475569]">{CONSOLE_COPY.inboxAttemptsTitle}</div>
              {item.attempts.map((attempt) => (
                <div
                  key={attempt.attempt}
                  className="grid grid-cols-1 gap-1 rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-1.5 text-[11px] sm:grid-cols-[54px_minmax(0,1fr)_auto]"
                >
                  <span className="text-[#64748b]">{CONSOLE_COPY.inboxAttemptLabel(attempt.attempt)}</span>
                  <span className="min-w-0 break-words text-[#334155]">
                    {attempt.reason || CONSOLE_COPY.inboxAttemptFallback}
                    <span className="ml-1 font-mono text-[10px] text-[#94a3b8]">
                      {attempt.evidence_path ? `${attempt.evidence_path.split("/").pop() ?? ""}` : ""}
                    </span>
                  </span>
                  <TonePill
                    tone={attempt.verdict === "pass" ? "green" : "red"}
                    className="justify-self-start px-2 text-[10px] sm:justify-self-end"
                  >
                    {attempt.verdict === "pass" ? CONSOLE_COPY.gateVerdictPass : CONSOLE_COPY.gateVerdictFail}
                  </TonePill>
                </div>
              ))}
            </div>
          ) : null}
        </Section>
        <EvidenceSection entry={entry} snapshot={snapshot} />
        <EscalationDecisionSection item={item} snapshot={snapshot} runId={runId} onDone={onDone} />
      </div>
    </>
  );
}

function failedConditionCount(entry: InboxEntry): number {
  if (entry.kind !== "signoff") return 0;
  return entry.data.conditions.filter((condition) => gateConditionState(condition) === "fail").length;
}

function StuckDetail({
  entry,
  snapshot,
  onOpenRun,
  issueHref,
  onDone,
}: {
  entry: { kind: "stuck"; key: string; data: InboxStuck };
  snapshot: ConsoleSnapshot;
  onOpenRun?: (runId: string, nodeId: string) => void;
  issueHref?: (issue: InboxIssueLink) => string | null;
  onDone: (message: string) => void;
}) {
  const item = entry.data;
  const run = runForItem(snapshot, item);
  const runId = runIdForItem(snapshot, item);
  const href = issueHref?.({ id: item.issue_id, identifier: item.issue_identifier }) ?? null;
  const defaultActor = run?.initiator && run.initiator !== "—" ? run.initiator : "";
  const [actor, setActor] = useState(defaultActor);
  const [comment, setComment] = useState("");
  const [choice, setChoice] = useState<"redispatch" | "manual_takeover" | "terminate" | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = [
    {
      choice: "redispatch" as const,
      label: CONSOLE_COPY.inboxStuckRedispatchLabel,
      desc: CONSOLE_COPY.inboxStuckRedispatchDesc,
      enabled: item.can_redispatch,
    },
    {
      choice: "manual_takeover" as const,
      label: CONSOLE_COPY.inboxStuckTakeoverLabel,
      desc: CONSOLE_COPY.inboxStuckTakeoverDesc,
      enabled: item.can_takeover,
    },
    {
      choice: "terminate" as const,
      label: CONSOLE_COPY.inboxStuckTerminateLabel,
      desc: CONSOLE_COPY.inboxStuckTerminateDesc,
      enabled: item.can_terminate,
    },
  ].filter((option) => option.enabled);
  const selected = options.find((option) => option.choice === choice) ?? null;
  const recommendation = recommendStuckAction(item);
  const recommendationLabel = recommendation ? STUCK_ACTION_LABEL[recommendation.choice] : "";
  const recommendationReason = recommendation
    ? CONSOLE_COPY.inboxStuckRecommendReason[recommendation.code]
    : "";
  const kindLabel =
    item.kind === "dispatched_no_evidence"
      ? CONSOLE_COPY.inboxStuckKindDispatched
      : item.kind === "evidence_pending"
        ? CONSOLE_COPY.inboxStuckKindEvidencePending
        : CONSOLE_COPY.inboxStuckKindChainInvalid;
  const taskRun = item.latest_task_run ?? null;
  const runStatusLabel = item.run_status ? RUN_STATUS_LABEL[item.run_status] ?? item.run_status : "";
  const originLabel = item.origin_node_identifier
    ? `${item.origin_node_identifier}${item.origin_node_status_label ? `（${item.origin_node_status_label}）` : ""}`
    : "";
  const node = snapshot.nodes.find((candidate) => candidate.id === item.node_id) ?? null;
  const station =
    snapshot.workflow.stations.find((candidate) => candidate.status_key === item.station_key) ?? null;
  const statusLabel = displayStatusName(snapshot, item.issue_status || item.status_key);
  const agentLabel =
    taskRun?.agent_name?.trim() || formatAssignee(node?.assignee ?? "").label || CONSOLE_COPY.uncertainty;
  const acceptance = node?.acs ?? [];
  const requiredEvidence =
    node?.work_package?.evidence_required && node.work_package.evidence_required.length > 0
      ? node.work_package.evidence_required
      : station?.evidence_required ?? [];
  const outputRequirements = node?.work_package?.output_requirements ?? [];
  const evidenceLabels = requiredEvidence.map((type) => {
    const requirement = outputRequirements.find((candidate) => candidate.type === type);
    if (requirement?.label) return requirement.label;
    return EVIDENCE_TYPE_LABEL[type as keyof typeof EVIDENCE_TYPE_LABEL] ?? type;
  });
  const nextStationKey = station?.next_status_key ?? null;

  const submit = async () => {
    if (!choice || submitting || !actor.trim()) return;
    setSubmitting(true);
    setError(null);
    const payload: DecisionRequest = {
      kind: "intervention",
      run_id: runId,
      node_id: item.node_id,
      node_identifier: item.node_identifier,
      issue_id: item.issue_id,
      issue_identifier: item.issue_identifier,
      gate_name: item.gate_name,
      status_from: item.status_key,
      choice,
      actor: actor.trim(),
      comment,
      reason: item.reason,
      evidence_path: null,
      gate_hash: null,
    };
    try {
      await postDecision(payload);
      onDone(`${CONSOLE_COPY.inboxSubmitted} · ${item.node_identifier} · ${selected?.label ?? choice}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "处理写回失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div className="px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <TonePill tone="amber">{CONSOLE_COPY.inboxStuckBadge}</TonePill>
            <span className="rounded-md border border-[#fedf89] bg-[#fffaeb] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#b54708]">
              {item.gate_name}
            </span>
            <span className="text-[11.5px] font-semibold text-[#334155]">{item.issue_identifier}</span>
            <span className="inline-flex items-center gap-1 text-[11px] text-[#64748b]">
              <Clock className="size-3" aria-hidden="true" />
              {CONSOLE_COPY.inboxWaiting(formatDuration(item.waited_seconds))}
            </span>
          </div>
          {onOpenRun && runId ? (
            <button
              type="button"
              onClick={() => onOpenRun(runId, item.node_id)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-[#4f46e5] hover:bg-[#eef2ff] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
            >
              {CONSOLE_COPY.inboxOpenRun}
              <ExternalLink className="size-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <h2 className="mt-2 text-[15px] font-bold text-[#0f172a]">
          {href ? (
            <a
              href={href}
              className="inline-flex items-center gap-1 text-[#0f172a] hover:text-[#3730a3] hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
            >
              <span>{`${item.node_identifier} ${item.node_title}`}</span>
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          ) : (
            `${item.node_identifier} ${item.node_title}`
          )}
        </h2>
        <p className="mt-1 text-[11.5px] leading-5 text-[#64748b]">{item.reason}</p>
        <InboxTechDetails>
          {item.status_key ? <span>{`status_key: ${item.status_key}`}</span> : null}
          <span>{`node_id: ${item.node_id}`}</span>
          {runId ? <span>{`run_id: ${runId}`}</span> : null}
        </InboxTechDetails>
      </div>
      <div className="divide-y divide-[#eef2f7] border-t border-[#eef2f7]">
        <Section title={CONSOLE_COPY.inboxStuckTaskTitle} right={<span>{CONSOLE_COPY.inboxTaskSource}</span>}>
          <div className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-3 py-2.5">
            <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-[11px]">
              <KV label={CONSOLE_COPY.inboxTaskIssueStatus} value={statusLabel} />
              <KV label={CONSOLE_COPY.inboxTaskAssignee} value={agentLabel} />
              <KV label={CONSOLE_COPY.inboxTaskCurrentNode} value={item.station_name} />
            </div>
            <RequirementsBlock
              item={item}
              href={href}
              acceptance={acceptance}
              declaredRefs={[]}
              requirements={item.requirements}
              showCoverage={false}
            />
            {evidenceLabels.length > 0 || nextStationKey ? (
              <div className="mt-2 border-t border-dashed border-[#e6ebf2] pt-2 text-[11px]">
                {evidenceLabels.length > 0 ? (
                  <div className="font-semibold text-[#475569]">
                    {CONSOLE_COPY.inboxStuckRequiredEvidence(evidenceLabels.join("、"))}
                  </div>
                ) : null}
                {outputRequirements
                  .filter((requirement) => requirement.fields.length > 0)
                  .map((requirement) => (
                    <div
                      key={requirement.type}
                      className="mt-1 break-words text-[10.5px] leading-4 text-[#64748b]"
                    >
                      {CONSOLE_COPY.inboxStuckRequiredFields(
                        requirement.label,
                        requirement.fields.join("、"),
                      )}
                    </div>
                  ))}
                {nextStationKey ? (
                  <div className="mt-1 text-[10.5px] text-[#94a3b8]">
                    {CONSOLE_COPY.inboxStuckNextStation(stationName(snapshot, nextStationKey))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </Section>
        <Section title={CONSOLE_COPY.inboxStuckReasonTitle}>
          <div className="grid gap-1.5 rounded-lg border border-[#fecdca] bg-[#fff5f4] px-3 py-2.5 text-[11px] text-[#7a271a] sm:grid-cols-2">
            <KV label={CONSOLE_COPY.inboxStuckMetaKind} value={kindLabel} />
            <KV label={CONSOLE_COPY.inboxStuckMetaStation} value={`${item.station_name}（${item.station_key}）`} />
            <KV label={CONSOLE_COPY.inboxStuckMetaEvidence} value={CONSOLE_COPY.inboxStuckEvidenceValue(item.evidence_count)} />
            <KV label={CONSOLE_COPY.inboxTaskIssueStatus} value={statusLabel} />
            {item.chain_error ? (
              <div className="break-words sm:col-span-2 text-[10.5px]">{item.chain_error}</div>
            ) : null}
          </div>
        </Section>
        <Section title={CONSOLE_COPY.inboxStuckContextTitle}>
          <div className="grid gap-1.5 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2.5 text-[11px] text-[#334155] sm:grid-cols-2">
            {item.run_status ? (
              <KV
                label={CONSOLE_COPY.inboxStuckMetaRun}
                value={`${runStatusLabel}${item.run_status_reason ? ` · ${item.run_status_reason}` : ""}`}
              />
            ) : null}
            <KV
              label={CONSOLE_COPY.inboxStuckMetaDispatched}
              value={formatClock(item.dispatched_at ?? item.waiting_since)}
            />
            {originLabel ? (
              <KV label={CONSOLE_COPY.inboxStuckMetaOrigin} value={originLabel} />
            ) : null}
            {item.origin_reason ? (
              <div className="break-words text-[#475569] sm:col-span-2">
                <span className="text-[#94a3b8]">{`${CONSOLE_COPY.inboxStuckOriginReason}：`}</span>
                {item.origin_reason}
              </div>
            ) : null}
          </div>
          {item.run_status === "in_progress" ? (
            <p className="mt-1.5 text-[10.5px] leading-4 text-[#64748b]">
              {CONSOLE_COPY.inboxStuckRunHint}
            </p>
          ) : null}
          {item.run_status === "delivered" ? (
            <p className="mt-1.5 text-[11px] leading-4 text-[#b54708]">
              {CONSOLE_COPY.inboxStuckDeliveredHint}
            </p>
          ) : null}
        </Section>
        <InboxLastStopSection item={item} snapshot={snapshot} />
        <InboxRunProcessSection item={item} snapshot={snapshot} />
        <Section title={CONSOLE_COPY.inboxStuckActionTitle}>
          {recommendation ? (
            <div className="mb-2 rounded-lg border border-[#c7d2fe] bg-[#f7f8ff] px-2.5 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11.5px] font-bold text-[#3730a3]">
                  {`${CONSOLE_COPY.inboxStuckRecommendTitle}：${recommendationLabel}`}
                </span>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setChoice(recommendation.choice)}
                  className="inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold text-[#4f46e5] hover:bg-[#eef2ff] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60"
                >
                  {CONSOLE_COPY.inboxStuckRecommendUse}
                </button>
              </div>
              <p className="mt-1 text-[10.5px] leading-4 text-[#475569]">{recommendationReason}</p>
            </div>
          ) : null}
          <fieldset>
            <legend className="sr-only">{CONSOLE_COPY.inboxStuckActionTitle}</legend>
            <div className="grid gap-1.5">
              {options.map((option) => {
                const active = choice === option.choice;
                const recommended = recommendation?.choice === option.choice;
                return (
                  <label
                    key={option.choice}
                    className={cn(
                      "flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2",
                      active
                        ? "border-[#818cf8] bg-[#f7f8ff]"
                        : "border-[#eef2f7] bg-[#fbfcfe] hover:border-[#e2e8f0]",
                    )}
                  >
                    <input
                      type="radio"
                      name={`stuck-${item.id}`}
                      checked={active}
                      disabled={submitting}
                      onChange={() => setChoice(option.choice)}
                      className="mt-1 size-3.5 accent-[#4f46e5]"
                    />
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[12px] font-semibold text-[#0f172a]">{option.label}</span>
                        {recommended ? (
                          <span className="rounded-md border border-[#c7d2fe] bg-[#eef2ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#3730a3]">
                            {CONSOLE_COPY.inboxStuckRecommendBadge}
                          </span>
                        ) : null}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-4 text-[#64748b]">{option.desc}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          <textarea
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            disabled={submitting}
            rows={2}
            placeholder={CONSOLE_COPY.inboxStuckCommentPlaceholder}
            aria-label="处理说明"
            className="mt-2.5 w-full resize-y rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-[12px] text-[#0f172a] outline-none placeholder:text-[#94a3b8] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60"
          />
          {error ? (
            <div
              role="alert"
              className="mt-2 flex items-start gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11.5px] text-[#b42318]"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="break-words">{error}</span>
            </div>
          ) : null}
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <ActorInput
              value={actor}
              onChange={(value) => setActor(value)}
              disabled={submitting}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setChoice(null);
                  setComment("");
                }}
                className={cn(buttonClass.base, buttonClass.default)}
              >
                {CONSOLE_COPY.inboxCancel}
              </button>
              <button
                type="button"
                disabled={submitting || !choice || !actor.trim()}
                onClick={() => void submit()}
                className={cn(buttonClass.base, buttonClass.primary)}
              >
                {submitting ? CONSOLE_COPY.inboxSubmitting : CONSOLE_COPY.inboxStuckSubmit}
              </button>
            </div>
          </div>
        </Section>
      </div>
    </>
  );
}

function GroupHeader({ label, count }: { label: string; count: number }) {
  return (
    <div className="flex items-center justify-between bg-[#fbfcfe] px-3 py-2 text-[10.5px] font-bold tracking-[0.3px] text-[#94a3b8]">
      <span>{label}</span>
      <span className="tabular-nums">{count}</span>
    </div>
  );
}

function InboxListItem({
  entry,
  active,
  onSelect,
}: {
  entry: InboxEntry;
  active: boolean;
  onSelect: () => void;
}) {
  const item = entry.data;
  const failed = failedConditionCount(entry);
  const identifier = item.issue_identifier || item.node_identifier;
  const title = item.node_title || item.issue_identifier;
  const waitingSince =
    "waiting_since" in item
      ? item.waiting_since
      : "";
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onSelect}
      className={cn(
        "block w-full border-l-[3px] px-3 py-2.5 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none",
        active
          ? "border-l-[#4f46e5] bg-[#f4f6ff]"
          : "border-l-transparent hover:bg-[#f8fafc]",
      )}
    >
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            entry.kind === "signoff"
              ? "bg-[#d97706]"
              : entry.kind === "stuck"
                ? "bg-[#7c3aed]"
                : "bg-[#dc2626]",
          )}
        />
        <b className="text-[12px] font-bold text-[#0f172a]">{identifier}</b>
        {failed > 0 ? (
          <span className="ml-auto rounded-md border border-[#fecdca] bg-[#fef3f2] px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap text-[#b42318]">
            {CONSOLE_COPY.inboxFailedChip(failed)}
          </span>
        ) : entry.kind === "stuck" ? (
          <span className="ml-auto rounded-md border border-[#ddd6fe] bg-[#f5f3ff] px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap text-[#5b21b6]">
            {CONSOLE_COPY.inboxStuckBadge}
          </span>
        ) : null}
      </span>
      <span className="mt-1 line-clamp-2 block text-[11.5px] leading-4 text-[#334155]">{title}</span>
      <span className="mt-1.5 flex flex-wrap items-center gap-1 text-[10.5px] text-[#94a3b8]">
        <span>{item.gate_name}</span>
        <span aria-hidden="true">{"·"}</span>
        <span>{CONSOLE_COPY.inboxWaiting(formatDuration(waitSeconds(waitingSince)))}</span>
        {entry.kind === "stuck"
          ? (() => {
              const recommendation = recommendStuckAction(entry.data);
              if (!recommendation) return null;
              return (
                <>
                  <span aria-hidden="true">{"·"}</span>
                  <span className="font-semibold text-[#4f46e5]">
                    {`${CONSOLE_COPY.inboxStuckRecommendBadge} ${STUCK_ACTION_LABEL[recommendation.choice]}`}
                  </span>
                </>
              );
            })()
          : null}
      </span>
    </button>
  );
}

function InboxList({
  filter,
  entries,
  selectedKey,
  onSelect,
}: {
  filter: InboxFilter;
  entries: InboxEntry[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
}) {
  const signoffEntries = entries.filter((entry) => entry.kind === "signoff");
  const escalationEntries = entries.filter((entry) => entry.kind === "escalation");
  const stuckEntries = entries.filter((entry) => entry.kind === "stuck");
  const showSignoff = filter === "all" || filter === "signoff";
  const showStuck = filter === "all" || filter === "stuck";
  const showEscalation = filter === "all" || filter === "escalation";
  const renderGroup = (label: string, group: InboxEntry[]) => (
    <div>
      <GroupHeader label={label} count={group.length} />
      {group.length > 0 ? (
        <div className="divide-y divide-[#eef2f7]">
          {group.map((entry) => (
            <InboxListItem
              key={entry.key}
              entry={entry}
              active={entry.key === selectedKey}
              onSelect={() => onSelect(entry.key)}
            />
          ))}
        </div>
      ) : (
        <div className="px-3 pb-2.5 text-[11px] text-[#94a3b8]">{CONSOLE_COPY.inboxListEmptyGroup}</div>
      )}
    </div>
  );
  return (
    <Panel as="aside" className="divide-y divide-[#eef2f7] overflow-hidden">
      {showSignoff ? renderGroup(CONSOLE_COPY.inboxListSignoffGroup, signoffEntries) : null}
      {showStuck ? renderGroup(CONSOLE_COPY.inboxListStuckGroup, stuckEntries) : null}
      {showEscalation ? renderGroup(CONSOLE_COPY.inboxListEscalationGroup, escalationEntries) : null}
    </Panel>
  );
}

function RecentDecisionRow({
  decision,
  onOpenRun,
}: {
  decision: DecisionRecord;
  onOpenRun?: (runId: string, nodeId: string) => void;
}) {
  const tone =
    decision.kind === "signoff"
      ? decision.choice === "approve"
        ? "green"
        : "red"
      : "amber";
  const body = (
    <>
      <TonePill tone={tone} className="mt-0.5 px-1.5 text-[10px]">
        {decision.choice_label || decision.choice}
      </TonePill>
      <div className="min-w-0">
        <div className="truncate text-[11.5px] font-semibold text-[#334155]">
          {`${decision.gate_name} · ${decision.node_identifier}`}
        </div>
        <div className="mt-0.5 font-mono text-[10.5px] font-semibold break-all text-[#475569]">
          {decision.run_id}
        </div>
        <div className="mt-0.5 text-[10.5px] text-[#94a3b8]">
          {`${decision.actor} · ${formatClock(decision.at)}`}
          {decision.status_to ? ` · → ${decision.status_to}` : ""}
        </div>
      </div>
    </>
  );
  if (!onOpenRun) {
    return (
      <div className="flex items-start gap-2 border-b border-[#f1f5f9] py-2 last:border-b-0">{body}</div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onOpenRun(decision.run_id, decision.node_id)}
      className="flex w-full items-start gap-2 border-b border-[#f1f5f9] py-2 text-left transition-colors duration-150 last:border-b-0 hover:bg-[#f8fafc] focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
    >
      {body}
    </button>
  );
}

export function InboxView({ snapshot, onRefresh, onOpenRun, issueHref, focus }: InboxViewProps) {
  const hasInitialFocus = Boolean(focus && (focus.issue || focus.status || focus.signoffId));
  const [activeFocus, setActiveFocus] = useState<InboxFocusTarget | null>(() =>
    hasInitialFocus ? focus ?? null : null,
  );
  const [filter, setFilter] = useState<InboxFilter>(() => (hasInitialFocus ? "signoff" : "all"));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const signoffs = snapshot.inbox.waiting_signoffs;
  const escalations = snapshot.inbox.escalations;
  const focusIssue = focus?.issue ?? null;
  const focusStatus = focus?.status ?? null;
  const focusSignoffId = focus?.signoffId ?? null;
  useEffect(() => {
    const next = focusIssue || focusStatus || focusSignoffId ? { issue: focusIssue, status: focusStatus, signoffId: focusSignoffId } : null;
    setActiveFocus(next);
    if (next) setFilter("signoff");
  }, [focusIssue, focusStatus, focusSignoffId]);
  const focusMatch = useMemo(() => {
    if (!activeFocus) return null;
    const norm = (value: string | null | undefined) => (value ?? "").trim().toLowerCase();
    if (activeFocus.signoffId) {
      const id = activeFocus.signoffId.trim();
      const byId = signoffs.find((item) => item.id === id || `signoff:${item.id}` === id);
      if (byId) return byId;
    }
    if (activeFocus.issue) {
      const issue = norm(activeFocus.issue);
      const status = norm(activeFocus.status);
      return (
        signoffs.find(
          (item) =>
            (norm(item.issue_identifier) === issue || norm(item.issue_id) === issue) &&
            (!status || norm(item.status_key) === status),
        ) ?? null
      );
    }
    return null;
  }, [activeFocus, signoffs]);
  const focusKey = focusMatch ? `signoff:${focusMatch.id}` : null;
  useEffect(() => {
    if (focusKey) setSelectedId(focusKey);
  }, [focusKey]);
  const stuck = useMemo<InboxStuck[]>(
    () => snapshot.inbox.stuck ?? [],
    [snapshot.inbox.stuck],
  );

  const allEntries = useMemo<InboxEntry[]>(
    () => [
      ...signoffs.map((data) => ({ kind: "signoff" as const, key: `signoff:${data.id}`, data })),
      ...stuck.map((data) => ({ kind: "stuck" as const, key: `stuck:${data.id}`, data })),
      ...escalations.map((data) => ({ kind: "escalation" as const, key: `escalation:${data.id}`, data })),
    ],
    [signoffs, stuck, escalations],
  );
  const visibleEntries = useMemo(
    () => allEntries.filter((entry) => filter === "all" || entry.kind === filter),
    [allEntries, filter],
  );
  const selected = visibleEntries.find((entry) => entry.key === selectedId) ?? visibleEntries[0] ?? null;

  const waitMetric = useMemo(() => {
    const starts = [...signoffs, ...escalations, ...stuck]
      .map((item) => Date.parse(item.waiting_since))
      .filter((value) => Number.isFinite(value));
    const longest =
      starts.length > 0
        ? Math.max(...starts.map((start) => Math.max(0, Math.round((Date.now() - start) / 1000))))
        : null;
    return {
      total: signoffs.length + escalations.length + stuck.length,
      longest,
      avg: snapshot.metrics.avg_wait_seconds,
    };
  }, [signoffs, escalations, stuck, snapshot.metrics.avg_wait_seconds]);

  const handleDone = (message: string) => {
    setNotice(message);
    setSelectedId(null);
    setActiveFocus(null);
    onRefresh();
  };

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className={headingClass}>{CONSOLE_COPY.inboxTitle}</h1>
          <p className={cn("mt-1 max-w-[760px]", subTextClass)}>{CONSOLE_COPY.inboxSubtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1 rounded-[9px] bg-[#f1f5f9] p-1" role="group" aria-label={CONSOLE_COPY.inboxTitle}>
          {(
            [
              { key: "all", label: CONSOLE_COPY.inboxFilterAll, count: signoffs.length + escalations.length + stuck.length },
              { key: "signoff", label: CONSOLE_COPY.inboxFilterSignoff, count: signoffs.length },
              { key: "stuck", label: CONSOLE_COPY.inboxFilterStuck, count: stuck.length },
              { key: "escalation", label: CONSOLE_COPY.inboxFilterEscalation, count: escalations.length },
            ] as Array<{ key: InboxFilter; label: string; count: number }>
          ).map((item) => {
            const active = filter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(item.key)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                  active ? "bg-white text-[#0f172a] shadow-sm" : "text-[#64748b] hover:text-[#0f172a]",
                )}
              >
                {item.label}
                <span className={cn("rounded-full px-1 text-[10px] tabular-nums", active ? "bg-[#eef2ff] text-[#4f46e5]" : "text-[#94a3b8]")}>
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {activeFocus && !focusMatch ? (
        <div
          data-inbox-focus-missing="true"
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#fedf89] bg-[#fffaeb] px-3 py-2 text-[12px] text-[#92400e]"
        >
          <span>{CONSOLE_COPY.inboxFocusMissing}</span>
          <button
            type="button"
            onClick={() => {
              setActiveFocus(null);
              setFilter("all");
              setSelectedId(null);
            }}
            className="rounded-md border border-[#f7c77a] bg-white px-2 py-1 text-[11px] font-semibold text-[#92400e] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          >
            {CONSOLE_COPY.inboxFocusViewAll}
          </button>
        </div>
      ) : null}

      {notice ? (
        <div role="status" className="flex items-center gap-2 rounded-lg border border-[#abefc6] bg-[#ecfdf3] px-3 py-2 text-[12px] text-[#067647]">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      ) : null}

      <div className="grid items-start gap-3.5 min-[1180px]:grid-cols-[minmax(0,1fr)_300px]">
        {visibleEntries.length === 0 ? (
          filter === "escalation" ? (
            <Panel className="px-4 py-8 text-center">
              <ShieldCheck className="mx-auto size-5 text-[#cbd5e1]" aria-hidden="true" />
              <div className="mt-2 text-[12.5px] font-bold text-[#0f172a]">{CONSOLE_COPY.inboxEscalationEmptyTitle}</div>
              <p className="mt-1 text-[11.5px] text-[#64748b]">{CONSOLE_COPY.inboxEscalationEmptyHint}</p>
            </Panel>
          ) : filter === "stuck" ? (
            <Panel className="px-4 py-8 text-center">
              <AlertTriangle className="mx-auto size-5 text-[#cbd5e1]" aria-hidden="true" />
              <div className="mt-2 text-[12.5px] font-bold text-[#0f172a]">{CONSOLE_COPY.inboxStuckEmptyTitle}</div>
              <p className="mt-1 text-[11.5px] text-[#64748b]">{CONSOLE_COPY.inboxStuckEmptyHint}</p>
            </Panel>
          ) : (
            <Panel className="px-4 py-8 text-center">
              <Inbox className="mx-auto size-5 text-[#cbd5e1]" aria-hidden="true" />
              <div className="mt-2 text-[12.5px] font-bold text-[#0f172a]">{CONSOLE_COPY.inboxSignoffEmptyTitle}</div>
              <p className="mt-1 text-[11.5px] text-[#64748b]">{CONSOLE_COPY.inboxSignoffEmptyHint}</p>
            </Panel>
          )
        ) : (
          <div className="grid items-start gap-3.5 min-[1280px]:grid-cols-[264px_minmax(0,1fr)]">
            <InboxList
              filter={filter}
              entries={visibleEntries}
              selectedKey={selected?.key ?? null}
              onSelect={(key) => setSelectedId(key)}
            />
            {selected ? (
              <div
                data-inbox-focus={focusKey && selected.key === focusKey ? "true" : undefined}
                className="min-w-0"
              >
              <Panel as="section" className="min-w-0 overflow-hidden">
                {selected.kind === "signoff" ? (
                  <SignoffDetail
                    key={selected.key}
                    entry={selected}
                    snapshot={snapshot}
                    onOpenRun={onOpenRun}
                    issueHref={issueHref}
                    onDone={handleDone}
                  />
                ) : selected.kind === "stuck" ? (
                  <StuckDetail
                    key={selected.key}
                    entry={selected}
                    snapshot={snapshot}
                    onOpenRun={onOpenRun}
                    issueHref={issueHref}
                    onDone={handleDone}
                  />
                ) : (
                  <EscalationDetail
                    key={selected.key}
                    entry={selected}
                    snapshot={snapshot}
                    onOpenRun={onOpenRun}
                    issueHref={issueHref}
                    onDone={handleDone}
                  />
                )}
              </Panel>
              </div>
            ) : null}
          </div>
        )}

        <div className="space-y-3.5">
          <Panel className="p-3.5">
            <h3 className="text-[12px] font-bold text-[#0f172a]">{CONSOLE_COPY.inboxRailRulesTitle}</h3>
            <ol className="mt-2 space-y-2 text-[11px] leading-4 text-[#64748b]">
              <li className="flex gap-2">
                <span className="grid size-4 shrink-0 place-items-center rounded-full bg-[#eef2ff] text-[9.5px] font-bold text-[#4f46e5]">1</span>
                <span>{CONSOLE_COPY.inboxRailRule1(snapshot.source.state_branch)}</span>
              </li>
              <li className="flex gap-2">
                <span className="grid size-4 shrink-0 place-items-center rounded-full bg-[#eef2ff] text-[9.5px] font-bold text-[#4f46e5]">2</span>
                <span>{CONSOLE_COPY.inboxRailRule2}</span>
              </li>
              <li className="flex gap-2">
                <span className="grid size-4 shrink-0 place-items-center rounded-full bg-[#eef2ff] text-[9.5px] font-bold text-[#4f46e5]">3</span>
                <span>{CONSOLE_COPY.inboxRailRule3}</span>
              </li>
            </ol>
            <p className="mt-2 border-t border-dashed border-[#e2e8f0] pt-2 text-[10.5px] leading-4 text-[#94a3b8]">
              {CONSOLE_COPY.inboxRailRuleNote}
            </p>
          </Panel>

          <Panel className="p-3.5">
            <h3 className="text-[12px] font-bold text-[#0f172a]">{CONSOLE_COPY.inboxRailRecentTitle}</h3>
            {snapshot.decisions.length === 0 ? (
              <p className="mt-2 text-[11px] text-[#94a3b8]">{CONSOLE_COPY.inboxRailRecentEmpty}</p>
            ) : (
              <div className="mt-1">
                {snapshot.decisions.slice(0, 5).map((decision) => (
                  <RecentDecisionRow key={decision.id} decision={decision} onOpenRun={onOpenRun} />
                ))}
              </div>
            )}
          </Panel>

          <Panel className="p-3.5">
            <h3 className="text-[12px] font-bold text-[#0f172a]">{CONSOLE_COPY.inboxRailMetricsTitle}</h3>
            <div className="mt-2 space-y-1.5 text-[11.5px]">
              <div className="flex items-center justify-between">
                <span className="text-[#64748b]">{CONSOLE_COPY.inboxRailWaiting}</span>
                <span className="font-semibold text-[#0f172a]">{`${waitMetric.total} 项`}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#64748b]">{CONSOLE_COPY.inboxRailLongest}</span>
                <span className="font-semibold text-[#dc2626]">{formatDuration(waitMetric.longest)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#64748b]">{CONSOLE_COPY.inboxRailAvg}</span>
                <span className="font-semibold text-[#334155]">{formatDuration(waitMetric.avg)}</span>
              </div>
            </div>
            <p className="mt-2 text-[10px] text-[#94a3b8]">
              {CONSOLE_COPY.inboxBranchUpdatedAt(formatRelative(snapshot.health.last_sync_at))}
            </p>
          </Panel>
        </div>
      </div>
    </div>
  );
}
