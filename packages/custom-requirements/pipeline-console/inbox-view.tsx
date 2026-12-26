import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "@multica/core/api";
import { Markdown } from "@multica/ui/markdown";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Inbox,
  ShieldCheck,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { CONSOLE_COPY } from "./copy";
import { MAX_NUDGE_NOTE_CHARS } from "./followup-model";
import {
  blockedRouteTargets,
  followupActionAvailable,
  formatAssignee,
  gateConditionState,
  isQueuedTaskStatus,
  nodeAcceptanceRefs,
  queuedTooLong,
  recommendFollowupAction,
  recommendStuckAction,
  stuckStateSignature,
  type FollowupActionKind,
  type StuckActionChoice,
} from "./inbox-model";
import {
  describeStuckGuidance,
  isInboxOverdue,
  resolveWaitedSeconds,
  type InboxSummary,
  type StuckOwner,
} from "./inbox-summary";
import {
  RUN_STATUS_LABEL,
  formatClock,
  formatDuration,
  formatRelative,
  runDisplayKeyById,
  type ConsoleSnapshot,
  type DecisionRecord,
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

export interface InboxViewProps {
  snapshot: ConsoleSnapshot;
  inboxSummary: InboxSummary;
  onRefresh: () => void;
  onOpenRun?: (runId: string, nodeId: string) => void;
  issueHref?: (issue: InboxIssueLink) => string | null;
}

const DECISION_ENDPOINT = "/pipeline-console/decision";
const FOLLOWUP_ENDPOINT = "/pipeline-console/followup";
const FOLLOWUP_WAIT_POLL_MS = 5000;
const FOLLOWUP_WAIT_MAX_MS = 60000;
const FOLLOWUP_WAIT_SLOW_MS = 120000;
const BRANCH_STALE_MS = 5 * 60 * 1000;

const STUCK_ACTION_LABEL: Record<StuckActionChoice, string> = {
  redispatch: CONSOLE_COPY.inboxStuckRedispatchLabel,
  manual_takeover: CONSOLE_COPY.inboxStuckTakeoverLabel,
  terminate: CONSOLE_COPY.inboxStuckTerminateLabel,
};

const FOLLOWUP_ACTION_LABEL: Record<Exclude<FollowupActionKind, "cancel_task">, string> = {
  resume: CONSOLE_COPY.inboxStuckFollowupResumeLabel,
  redispatch: CONSOLE_COPY.inboxStuckFollowupRedispatchLabel,
  terminate: CONSOLE_COPY.inboxStuckFollowupTerminateLabel,
  trigger_loop: CONSOLE_COPY.inboxStuckFollowupTrigger,
};

function stationName(snapshot: ConsoleSnapshot, statusKey: string | null): string {
  if (!statusKey) return "—";
  return snapshot.workflow.stations.find((station) => station.status_key === statusKey)?.name ?? statusKey;
}

function displayStatusName(snapshot: ConsoleSnapshot, statusKey: string | null): string {
  if (!statusKey) return CONSOLE_COPY.uncertainty;
  return (
    snapshot.workflow.stations.find((station) => station.status_key === statusKey)?.name ??
    CONSOLE_COPY.statusLabels[statusKey] ??
    statusKey
  );
}

const INBOX_CLOCK_TICK_MS = 30_000;

function waitSeconds(since: string): number | null {
  return resolveWaitedSeconds({ waitingSince: since });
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

interface FollowupSubmitPayload {
  action: FollowupActionKind;
  run_id: string;
  node_id: string;
  node_identifier: string;
  issue_id: string;
  issue_identifier: string;
  gate_name?: string;
  task_id?: string;
  resume_status_key?: string;
  actor: string;
  comment?: string;
  expected: {
    node_status: string;
    issue_status: string;
    active_task_id?: string | null;
  };
}

function conflictStatus(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("status" in error)) return false;
  return (error as { status?: unknown }).status === 409;
}

class FollowupConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FollowupConflictError";
  }
}

async function postFollowup(payload: FollowupSubmitPayload): Promise<void> {
  let response: unknown;
  try {
    response = await api.request(FOLLOWUP_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (caught) {
    if (conflictStatus(caught)) {
      const message = caught instanceof Error && caught.message ? caught.message : "";
      throw new FollowupConflictError(message || CONSOLE_COPY.inboxStuckFollowupConflict);
    }
    throw caught;
  }
  const record = response && typeof response === "object" ? (response as Record<string, unknown>) : null;
  if (!record || record.ok !== true) {
    const message = record && typeof record.error === "string" ? record.error : "后续操作写回失败";
    if (record && record.stage === "conflict") throw new FollowupConflictError(message);
    throw new Error(message);
  }
}

interface NudgePayload {
  action: "nudge";
  run_id: string;
  node_id: string;
  node_identifier: string;
  issue_id: string;
  issue_identifier: string;
  gate_name?: string;
  actor: string;
  comment?: string;
  waited_seconds?: number;
  reason?: string;
  next_owner?: string;
}

async function postNudge(payload: NudgePayload): Promise<void> {
  const response = await api.request(FOLLOWUP_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const record = response && typeof response === "object" ? (response as Record<string, unknown>) : null;
  if (!record || record.ok !== true) {
    const message =
      record && typeof record.error === "string" && record.error
        ? record.error
        : CONSOLE_COPY.inboxNudgeFailed;
    throw new Error(message);
  }
}

function ActorInput({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex items-center gap-1.5 text-[11px] text-[#64748b]">
      <span>{CONSOLE_COPY.inboxSigner}</span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        aria-label={CONSOLE_COPY.inboxSigner}
        placeholder={CONSOLE_COPY.inboxSignerPlaceholder}
        className="h-7 w-[110px] rounded-md border border-[#e2e8f0] bg-white px-2 text-[11.5px] text-[#0f172a] outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60"
      />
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

function KV({
  label,
  value,
  mono,
  title,
  tone,
}: {
  label: string;
  value: string;
  mono?: boolean;
  title?: string;
  tone?: "danger";
}) {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1.5">
      <span className="shrink-0 text-[#94a3b8]">{label}</span>
      <span
        title={title}
        className={cn(
          "min-w-0 break-words text-[#334155]",
          mono ? "font-mono text-[10.5px]" : "",
          tone === "danger" ? "font-bold text-[#dc2626]" : "",
        )}
      >
        {value}
      </span>
    </span>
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
  const runLabel = runId ? runDisplayKeyById(snapshot, runId) : "";
  const isSignoff = entry.kind === "signoff";
  const escalation = entry.kind === "escalation" ? entry.data : null;
  const href = issueHref?.({ id: item.issue_id, identifier: item.issue_identifier }) ?? null;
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
          {runLabel ? <MonoTag>{runLabel}</MonoTag> : null}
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
      <p className="mt-1 text-[11.5px] leading-5 text-[#64748b]">{flowLine}</p>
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
  const defaultActor = run?.initiator && run.initiator !== "—" ? run.initiator : "";
  const [actor, setActor] = useState(defaultActor);
  const [comment, setComment] = useState("");
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [submittingChoice, setSubmittingChoice] = useState<"approve" | "reject" | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasActor = actor.trim().length > 0;
  const canSubmit = hasActor && !submitting;
  const hint = hasActor ? "" : CONSOLE_COPY.inboxHintActor;

  const submit = async (choice: "approve" | "reject") => {
    if (!hasActor || submitting) return;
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
      conditions: [],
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
                  setActor(value);
                }}
                disabled={submitting}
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
              {hint ? <span className="text-[10.5px] text-[#b54708]">{hint}</span> : null}
              <button
                type="button"
                disabled={!canSubmit}
                onClick={() => void submit("reject")}
                className={cn(buttonClass.base, buttonClass.default)}
              >
                {submittingChoice === "reject" ? CONSOLE_COPY.inboxSubmitting : CONSOLE_COPY.inboxReject}
              </button>
              <button
                type="button"
                disabled={!canSubmit}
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
        <EscalationDecisionSection item={item} snapshot={snapshot} runId={runId} onDone={onDone} />
      </div>
    </>
  );
}

function blockedTargetLabel(role: "next" | "back"): string {
  return role === "next"
    ? CONSOLE_COPY.inboxStuckBlockedTargetNext
    : CONSOLE_COPY.inboxStuckBlockedTargetBack;
}

type BlockedSubmit =
  | { kind: "route"; targetKey: string }
  | { kind: "terminate" };

export function BlockedActionSection({
  item,
  snapshot,
  runId,
  onDone,
  onRefresh,
}: {
  item: InboxStuck;
  snapshot: ConsoleSnapshot;
  runId: string;
  onDone: (message: string) => void;
  onRefresh: () => void;
}) {
  const run = runForItem(snapshot, item);
  const defaultActor = run?.initiator && run.initiator !== "—" ? run.initiator : "";
  const [actor, setActor] = useState(defaultActor);
  const [comment, setComment] = useState("");
  const [pending, setPending] = useState<BlockedSubmit | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [waiting, setWaiting] = useState<{ startedAt: number; baseline: string; message: string } | null>(
    null,
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const stateSignature = stuckStateSignature(item);
  const station =
    snapshot.workflow.stations.find((candidate) => candidate.status_key === item.status_key) ??
    snapshot.workflow.stations.find((candidate) => candidate.status_key === item.issue_status) ??
    null;
  const targets = blockedRouteTargets(station, item.issue_status || item.status_key);
  const waitingElapsed = waiting ? Math.max(0, Math.round((nowMs - waiting.startedAt) / 1000)) : 0;
  const waitingSlow = waiting !== null && waitingElapsed * 1000 >= FOLLOWUP_WAIT_SLOW_MS;
  const pendingLabel = pending
    ? pending.kind === "route"
      ? {
          title: CONSOLE_COPY.inboxStuckBlockedConfirmTitle(
            `${blockedTargetLabel(
              targets.find((target) => target.key === pending.targetKey)?.role ?? "next",
            )}「${stationName(snapshot, pending.targetKey)}」`,
          ),
          body: CONSOLE_COPY.inboxStuckBlockedConfirmBody,
        }
      : {
          title: CONSOLE_COPY.inboxStuckBlockedConfirmTitle(CONSOLE_COPY.inboxStuckTerminateLabel),
          body: CONSOLE_COPY.inboxStuckBlockedConfirmBody,
        }
    : null;

  useEffect(() => {
    if (!waiting) return;
    if (stateSignature !== waiting.baseline) setWaiting(null);
  }, [stateSignature, waiting]);

  useEffect(() => {
    if (!waiting) return;
    setNowMs(Date.now());
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    const poll = setInterval(() => {
      if (Date.now() - waiting.startedAt >= FOLLOWUP_WAIT_MAX_MS) return;
      onRefreshRef.current();
    }, FOLLOWUP_WAIT_POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [waiting]);

  const submit = async (choice: BlockedSubmit) => {
    if (submitting || !actor.trim()) return;
    setSubmitting(true);
    setError(null);
    setConflict(false);
    setPending(null);
    const payload: FollowupSubmitPayload = {
      action: choice.kind === "route" ? "resume" : "terminate",
      run_id: runId,
      node_id: item.node_id,
      node_identifier: item.node_identifier,
      issue_id: item.issue_id,
      issue_identifier: item.issue_identifier,
      gate_name: item.gate_name,
      ...(choice.kind === "route" ? { resume_status_key: choice.targetKey } : {}),
      actor: actor.trim(),
      comment,
      expected: {
        node_status: "blocked",
        issue_status: item.issue_status || item.status_key,
        active_task_id: null,
      },
    };
    try {
      await postFollowup(payload);
      const message =
        choice.kind === "route"
          ? CONSOLE_COPY.inboxStuckBlockedSubmitted(
              stationName(snapshot, choice.targetKey),
              choice.targetKey,
            )
          : CONSOLE_COPY.inboxStuckFollowupSubmitted(CONSOLE_COPY.inboxStuckTerminateLabel);
      setWaiting({ startedAt: Date.now(), baseline: stuckStateSignature(item), message });
      setNowMs(Date.now());
      onDone(message);
    } catch (caught) {
      if (caught instanceof FollowupConflictError) {
        setConflict(true);
        setError(caught.message);
      } else {
        setError(caught instanceof Error ? caught.message : "后续操作写回失败");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      {waiting ? (
        <div
          role="status"
          className="mb-2 rounded-lg border border-[#c7d2fe] bg-[#f7f8ff] px-2.5 py-2 text-[11px] text-[#3730a3]"
        >
          <div className="font-semibold">{waiting.message}</div>
          <div className="mt-0.5 text-[10.5px] text-[#475569]">
            {CONSOLE_COPY.inboxStuckBlockedWaitingElapsed(formatDuration(waitingElapsed))}
          </div>
          {waitingSlow ? (
            <div className="mt-1 rounded-md border border-[#fedf89] bg-[#fffaeb] px-2 py-1.5 text-[10.5px] leading-4 text-[#b54708]">
              <div className="font-semibold">{CONSOLE_COPY.inboxStuckBlockedWaitingSlow}</div>
              <div>{CONSOLE_COPY.inboxStuckBlockedWaitingHint}</div>
            </div>
          ) : null}
          <div className="mt-1.5">
            <button
              type="button"
              onClick={() => onRefresh()}
              className={cn(buttonClass.base, buttonClass.default)}
            >
              {CONSOLE_COPY.inboxStuckFollowupRefresh}
            </button>
          </div>
        </div>
      ) : null}
      <div className="rounded-lg border border-[#fedf89] bg-[#fffaeb] px-3 py-2.5 text-[11px] text-[#7a2e0e]">
        <div className="font-semibold">{CONSOLE_COPY.inboxStuckBlockedCallout}</div>
        <div className="mt-1 text-[10.5px] text-[#b54708]">
          {CONSOLE_COPY.inboxStuckBlockedCalloutHint(item.station_name || station?.name || item.status_key)}
        </div>
      </div>
      {targets.length === 0 ? (
        <div className="mt-2 rounded-lg border border-[#fedf89] bg-[#fffaeb] px-2.5 py-2 text-[10.5px] leading-4 text-[#b54708]">
          {CONSOLE_COPY.inboxStuckBlockedNoTarget}
        </div>
      ) : null}
      <textarea
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        disabled={submitting}
        rows={2}
        placeholder={CONSOLE_COPY.inboxStuckFollowupCommentPlaceholder}
        aria-label="阻塞处理说明"
        className="mt-2.5 w-full resize-y rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-[12px] text-[#0f172a] outline-none placeholder:text-[#94a3b8] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60"
      />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <ActorInput value={actor} onChange={(value) => setActor(value)} disabled={submitting} />
      </div>
      <div className="mt-2.5 text-[11px] font-bold text-[#0f172a]">
        {CONSOLE_COPY.inboxStuckFollowupNextTitle}
      </div>
      <div className="mt-1.5 grid gap-1.5">
        {targets.map((target) => {
          const label = blockedTargetLabel(target.role);
          const name = stationName(snapshot, target.key);
          return (
            <div
              key={target.key}
              className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-2"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[12px] font-semibold text-[#0f172a]">
                    {`${label} · ${name}`}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-4 text-[#64748b]">
                    {CONSOLE_COPY.inboxStuckBlockedTargetDesc(name, target.key)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={submitting || !actor.trim()}
                  onClick={() => setPending({ kind: "route", targetKey: target.key })}
                  className={cn(buttonClass.base, buttonClass.default)}
                >
                  {label}
                </button>
              </div>
            </div>
          );
        })}
        <div className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[12px] font-semibold text-[#0f172a]">
                {CONSOLE_COPY.inboxStuckTerminateLabel}
              </div>
              <p className="mt-0.5 text-[11px] leading-4 text-[#64748b]">
                {CONSOLE_COPY.inboxStuckFollowupTerminateDesc}
              </p>
            </div>
            <button
              type="button"
              disabled={submitting || !actor.trim()}
              onClick={() => setPending({ kind: "terminate" })}
              className={cn(buttonClass.base, buttonClass.default)}
            >
              {CONSOLE_COPY.inboxStuckTerminateLabel}
            </button>
          </div>
        </div>
      </div>
      {pending && pendingLabel ? (
        <div
          role="alertdialog"
          aria-label={pendingLabel.title}
          className="mt-2 rounded-lg border border-[#c7d2fe] bg-[#f7f8ff] px-2.5 py-2 text-[11px] text-[#3730a3]"
        >
          <div className="font-semibold">{pendingLabel.title}</div>
          <p className="mt-0.5 text-[10.5px] leading-4 text-[#475569]">{pendingLabel.body}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setPending(null)}
              className={cn(buttonClass.base, buttonClass.default)}
            >
              {CONSOLE_COPY.inboxStuckFollowupConfirmCancel}
            </button>
            <button
              type="button"
              disabled={submitting || !actor.trim()}
              onClick={() => void submit(pending)}
              className={cn(buttonClass.base, buttonClass.primary)}
            >
              {submitting ? CONSOLE_COPY.inboxSubmitting : CONSOLE_COPY.inboxStuckFollowupConfirmOk}
            </button>
          </div>
        </div>
      ) : null}
      {conflict ? (
        <div
          role="alert"
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11.5px] text-[#b42318]"
        >
          <span className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="break-words">{error || CONSOLE_COPY.inboxStuckFollowupConflict}</span>
          </span>
          <button
            type="button"
            onClick={() => {
              setConflict(false);
              setError(null);
              onRefresh();
            }}
            className={cn(buttonClass.base, buttonClass.default)}
          >
            {CONSOLE_COPY.inboxStuckFollowupRefresh}
          </button>
        </div>
      ) : error ? (
        <div
          role="alert"
          className="mt-2 flex items-start gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11.5px] text-[#b42318]"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="break-words">{error}</span>
        </div>
      ) : null}
    </>
  );
}

function failedConditionCount(entry: InboxEntry): number {
  if (entry.kind !== "signoff") return 0;
  return entry.data.conditions.filter((condition) => gateConditionState(condition) === "fail").length;
}

function StuckNudgeForm({
  item,
  nextOwner,
  runId,
  defaultActor,
  waitedSeconds,
  demoMode,
  onRefresh,
}: {
  item: InboxStuck;
  nextOwner: StuckOwner;
  runId: string;
  defaultActor: string;
  waitedSeconds: number | null;
  demoMode: boolean;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [actor, setActor] = useState(defaultActor);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const noteTooLong = note.length > MAX_NUDGE_NOTE_CHARS;
  const targetLabel = `${nextOwner.descriptor} ${nextOwner.label}`;

  const submit = async () => {
    if (submitting || demoMode) return;
    const trimmedActor = actor.trim();
    if (!trimmedActor) return;
    if (noteTooLong) {
      setError(CONSOLE_COPY.inboxNudgeNoteTooLong(MAX_NUDGE_NOTE_CHARS));
      return;
    }
    setSubmitting(true);
    setError(null);
    setSuccess(false);
    const payload: NudgePayload = {
      action: "nudge",
      run_id: runId,
      node_id: item.node_id,
      node_identifier: item.node_identifier,
      issue_id: item.issue_id,
      issue_identifier: item.issue_identifier,
      gate_name: item.gate_name,
      actor: trimmedActor,
      ...(note.trim() ? { comment: note.trim() } : {}),
      ...(waitedSeconds !== null
        ? { waited_seconds: Math.max(0, Math.round(waitedSeconds)) }
        : {}),
      ...(item.reason.trim() ? { reason: item.reason.trim().slice(0, 500) } : {}),
      next_owner: targetLabel.slice(0, 120),
    };
    try {
      await postNudge(payload);
      setOpen(false);
      setNote("");
      setSuccess(true);
      onRefresh();
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message ? caught.message : CONSOLE_COPY.inboxNudgeFailed,
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mt-2.5 rounded-lg border border-[#e2e8f0] bg-[#fbfcfe] px-2.5 py-2 text-[11px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[#64748b]">
          {`${CONSOLE_COPY.inboxNudgeTarget}：`}
          <b className="font-semibold text-[#0f172a]">{targetLabel}</b>
        </span>
        <button
          type="button"
          data-stuck-nudge-button="true"
          disabled={demoMode}
          onClick={() => {
            setOpen((value) => !value);
            setError(null);
          }}
          className={cn(buttonClass.base, buttonClass.small, buttonClass.default)}
        >
          {CONSOLE_COPY.inboxNudgeButton}
        </button>
      </div>
      {demoMode ? (
        <div className="mt-1 text-[10.5px] text-[#b54708]">
          {CONSOLE_COPY.inboxNudgeDemoReadonly}
        </div>
      ) : null}
      {success ? (
        <div
          role="status"
          className="mt-1.5 rounded-md border border-[#abefc6] bg-[#ecfdf3] px-2 py-1.5 text-[10.5px] text-[#067647]"
        >
          {CONSOLE_COPY.inboxNudgeSuccess}
        </div>
      ) : null}
      {open ? (
        <div data-stuck-nudge-form="true" className="mt-2 space-y-2">
          <textarea
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              setError(null);
            }}
            disabled={submitting}
            rows={2}
            placeholder={CONSOLE_COPY.inboxNudgePlaceholder}
            aria-label={CONSOLE_COPY.inboxNudgeButton}
            className="w-full resize-y rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-[12px] text-[#0f172a] outline-none placeholder:text-[#94a3b8] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[#64748b]">
            <span className={cn(noteTooLong ? "font-semibold text-[#b42318]" : "")}>
              {CONSOLE_COPY.inboxNudgeNoteLimit(note.length, MAX_NUDGE_NOTE_CHARS)}
            </span>
            {noteTooLong ? (
              <span className="text-[#b42318]">
                {CONSOLE_COPY.inboxNudgeNoteTooLong(MAX_NUDGE_NOTE_CHARS)}
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ActorInput value={actor} onChange={setActor} disabled={submitting} />
            <button
              type="button"
              disabled={submitting || !actor.trim() || noteTooLong}
              onClick={() => void submit()}
              className={cn(buttonClass.base, buttonClass.primary)}
            >
              {submitting ? CONSOLE_COPY.inboxNudgeSubmitting : CONSOLE_COPY.inboxNudgeSubmit}
            </button>
          </div>
          {error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11px] text-[#b42318]"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="break-words">{error}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function StuckDetail({
  entry,
  snapshot,
  onOpenRun,
  issueHref,
  onRefresh,
  onDone,
  clockNowMs,
}: {
  entry: { kind: "stuck"; key: string; data: InboxStuck };
  snapshot: ConsoleSnapshot;
  onOpenRun?: (runId: string, nodeId: string) => void;
  issueHref?: (issue: InboxIssueLink) => string | null;
  onRefresh: () => void;
  onDone: (message: string) => void;
  clockNowMs: number;
}) {
  const item = entry.data;
  const run = runForItem(snapshot, item);
  const runId = runIdForItem(snapshot, item);
  const runLabel = runId ? runDisplayKeyById(snapshot, runId) : "";
  const href = issueHref?.({ id: item.issue_id, identifier: item.issue_identifier }) ?? null;
  const defaultActor = run?.initiator && run.initiator !== "—" ? run.initiator : "";
  const followup = item.followup;
  const followupActive = followup?.active === true;
  const blockedMode = item.kind === "blocked";
  const demoMode = snapshot.source.mode === "demo";
  const [actor, setActor] = useState(() => followup?.actor || defaultActor);
  const [comment, setComment] = useState("");
  const [choice, setChoice] = useState<"redispatch" | "manual_takeover" | "terminate" | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [pendingAction, setPendingAction] = useState<FollowupActionKind | null>(null);
  const [waiting, setWaiting] = useState<{ startedAt: number; baseline: string; message: string } | null>(
    null,
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const stateSignature = stuckStateSignature(item);
  const recommendation = recommendStuckAction(item);
  const recommendationLabel = recommendation ? STUCK_ACTION_LABEL[recommendation.choice] : "";
  const followupRecommendation = followupActive ? recommendFollowupAction(item) : null;
  const kindLabel =
    item.kind === "blocked"
      ? CONSOLE_COPY.inboxStuckKindBlocked
      : item.kind === "dispatched_no_evidence"
        ? CONSOLE_COPY.inboxStuckKindDispatched
        : item.kind === "evidence_pending"
          ? CONSOLE_COPY.inboxStuckKindEvidencePending
          : CONSOLE_COPY.inboxStuckKindChainInvalid;
  const taskRun = item.latest_task_run ?? null;
  const taskRunStatus = taskRun?.status
    ? CONSOLE_COPY.inboxStuckTaskRunStatus[taskRun.status] ?? taskRun.status
    : "";
  const taskRunMeta = taskRun
    ? [
        taskRunStatus || CONSOLE_COPY.uncertainty,
        taskRun.attempt !== null &&
        taskRun.attempt !== undefined &&
        taskRun.max_attempts !== null &&
        taskRun.max_attempts !== undefined
          ? CONSOLE_COPY.inboxStuckTaskRunAttempt(taskRun.attempt, taskRun.max_attempts)
          : null,
        taskRun.at ? formatClock(taskRun.at) : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const latestComment = item.latest_comment ?? null;
  const runStatusLabel = item.run_status ? RUN_STATUS_LABEL[item.run_status] ?? item.run_status : "";
  const originLabel = item.origin_node_identifier
    ? `${item.origin_node_identifier}${item.origin_node_status_label ? `（${item.origin_node_status_label}）` : ""}`
    : "";
  const node = snapshot.nodes.find((candidate) => candidate.id === item.node_id) ?? null;
  const station =
    snapshot.workflow.stations.find((candidate) => candidate.status_key === item.station_key) ?? null;
  const guidance = describeStuckGuidance({
    item,
    node,
    station,
    runInitiator: run?.initiator,
  });
  const slaNowMs = Math.max(clockNowMs, nowMs);
  const waited = resolveWaitedSeconds({
    waitingSince: item.waiting_since,
    waitedSeconds: item.waited_seconds,
    now: slaNowMs,
  });
  const slaOverdue = isInboxOverdue(waited);
  const waitedLabel = formatDuration(waited);
  const statusKey = item.issue_status || item.status_key;
  const statusLabelRaw = displayStatusName(snapshot, statusKey);
  const statusLabel = statusLabelRaw === statusKey && item.station_name ? item.station_name : statusLabelRaw;
  const agentLabel =
    taskRun?.agent_name?.trim() || formatAssignee(node?.assignee ?? "").label || CONSOLE_COPY.uncertainty;
  const taskRunError = taskRun?.error?.trim() || taskRun?.failure_reason?.trim() || "";
  const latestRunOutput = taskRun?.output?.trim() ?? "";
  const taskRunStatusKey = (taskRun?.status ?? "").toLowerCase();
  const taskRunCompleted = ["completed", "succeeded", "done"].includes(taskRunStatusKey);
  const taskRunActive = [
    "running",
    "in_progress",
    "queued",
    "dispatched",
    "waiting_local_directory",
    "pending",
  ].includes(taskRunStatusKey);
  const taskRunDuration =
    taskRun?.duration_seconds !== null && taskRun?.duration_seconds !== undefined
      ? CONSOLE_COPY.inboxStuckTaskRunDuration(formatDuration(taskRun.duration_seconds))
      : "";
  const acceptance = node?.acs ?? [];
  const recommendationReason = recommendation
    ? CONSOLE_COPY.inboxStuckRecommendReason[recommendation.code]
    : "";
  const redispatchDesc =
    item.kind === "evidence_chain_invalid"
      ? CONSOLE_COPY.inboxStuckRedispatchDescInvalid
      : taskRunActive
        ? CONSOLE_COPY.inboxStuckRedispatchDescRunning
        : item.evidence_count === 0
          ? CONSOLE_COPY.inboxStuckRedispatchDescNoEvidence(item.station_name || "当前工位")
          : CONSOLE_COPY.inboxStuckRedispatchDescReady(
              (node?.kind ?? item.node_kind) === "fix",
              station?.next_status_key ? stationName(snapshot, station.next_status_key) : null,
            );
  const options = [
    {
      choice: "redispatch" as const,
      label: CONSOLE_COPY.inboxStuckRedispatchLabel,
      desc: redispatchDesc,
      enabled: item.can_redispatch,
    },
    {
      choice: "manual_takeover" as const,
      label: CONSOLE_COPY.inboxStuckTakeoverLabel,
      desc: CONSOLE_COPY.inboxStuckTakeoverDesc(item.issue_identifier || item.node_identifier),
      enabled: item.can_takeover,
    },
    {
      choice: "terminate" as const,
      label: CONSOLE_COPY.inboxStuckTerminateLabel,
      desc: CONSOLE_COPY.inboxStuckTerminateDesc(runLabel || item.run_id || "本次运行"),
      enabled: item.can_terminate,
    },
  ].filter((option) => option.enabled);
  const selected = options.find((option) => option.choice === choice) ?? null;
  const commentAuthor = latestComment
    ? latestComment.author_name ||
      (latestComment.author_type === "agent"
        ? CONSOLE_COPY.inboxStuckCommentAgent
        : latestComment.author_type === "member"
          ? CONSOLE_COPY.inboxStuckCommentMember
          : latestComment.author_type || CONSOLE_COPY.uncertainty)
    : "";
  const activeTask = followup?.active_task ?? null;
  const activeTaskQueued = isQueuedTaskStatus(activeTask?.status);
  const activeTaskStatusLabel = activeTask
    ? CONSOLE_COPY.inboxStuckTaskRunStatus[activeTask.status] ?? activeTask.status
    : "";
  const activeTaskAttempt =
    activeTask &&
    activeTask.attempt !== null &&
    activeTask.max_attempts !== null
      ? CONSOLE_COPY.inboxStuckTaskRunAttempt(activeTask.attempt, activeTask.max_attempts)
      : "";
  const activeTaskMeta = activeTask
    ? [
        activeTaskStatusLabel || CONSOLE_COPY.uncertainty,
        activeTaskAttempt,
        activeTask.at ? formatClock(activeTask.at) : null,
        activeTask.waited_seconds !== null && activeTask.waited_seconds !== undefined
          ? CONSOLE_COPY.inboxWaiting(formatDuration(activeTask.waited_seconds))
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const cancelLabel = activeTaskQueued
    ? CONSOLE_COPY.inboxStuckFollowupCancelQueued
    : CONSOLE_COPY.inboxStuckFollowupCancelRunning;
  const waitingElapsed = waiting ? Math.max(0, Math.round((nowMs - waiting.startedAt) / 1000)) : 0;
  const branchUpdatedAt = snapshot.health.last_sync_at;
  const branchUpdatedMs = branchUpdatedAt ? Date.parse(branchUpdatedAt) : Number.NaN;
  const branchStale = Number.isFinite(branchUpdatedMs) && nowMs - branchUpdatedMs > BRANCH_STALE_MS;
  const waitingSlow =
    waiting !== null && (waitingElapsed * 1000 >= FOLLOWUP_WAIT_SLOW_MS || branchStale);
  const pendingActionLabel = pendingAction
    ? pendingAction === "cancel_task"
      ? cancelLabel
      : FOLLOWUP_ACTION_LABEL[pendingAction]
    : "";
  const followupCards: Array<{
    action: "redispatch" | "resume" | "terminate";
    label: string;
    desc: string;
    warning: string | null;
  }> = [
    {
      action: "redispatch",
      label: CONSOLE_COPY.inboxStuckFollowupRedispatchLabel,
      desc: CONSOLE_COPY.inboxStuckFollowupRedispatchDesc,
      warning: activeTask ? CONSOLE_COPY.inboxStuckFollowupRedispatchWarning : null,
    },
    {
      action: "resume",
      label: CONSOLE_COPY.inboxStuckFollowupResumeLabel,
      desc: activeTask
        ? CONSOLE_COPY.inboxStuckFollowupResumeDescWithTask
        : CONSOLE_COPY.inboxStuckFollowupResumeDescNoTask,
      warning: null,
    },
    {
      action: "terminate",
      label: CONSOLE_COPY.inboxStuckFollowupTerminateLabel,
      desc: CONSOLE_COPY.inboxStuckFollowupTerminateDesc,
      warning: null,
    },
  ];

  useEffect(() => {
    if (!waiting) return;
    if (stateSignature !== waiting.baseline) setWaiting(null);
  }, [stateSignature, waiting]);

  useEffect(() => {
    if (!waiting) return;
    setNowMs(Date.now());
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    const poll = setInterval(() => {
      if (Date.now() - waiting.startedAt >= FOLLOWUP_WAIT_MAX_MS) return;
      onRefreshRef.current();
    }, FOLLOWUP_WAIT_POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [waiting]);

  const submit = async () => {
    if (!choice || submitting || !actor.trim()) return;
    setSubmitting(true);
    setError(null);
    setConflict(false);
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
      const message = `${CONSOLE_COPY.inboxSubmitted} · ${item.node_identifier} · ${selected?.label ?? choice}`;
      setWaiting({ startedAt: Date.now(), baseline: stuckStateSignature(item), message });
      setNowMs(Date.now());
      onDone(message);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "处理写回失败");
    } finally {
      setSubmitting(false);
    }
  };

  const runFollowup = async (action: FollowupActionKind) => {
    if (!followup || !followupActive || submitting || !actor.trim()) return;
    const label = action === "cancel_task" ? cancelLabel : FOLLOWUP_ACTION_LABEL[action];
    setSubmitting(true);
    setError(null);
    setConflict(false);
    setPendingAction(null);
    const taskId = action === "cancel_task" ? activeTask?.task_id : undefined;
    const payload: FollowupSubmitPayload = {
      action,
      run_id: runId,
      node_id: item.node_id,
      node_identifier: item.node_identifier,
      issue_id: item.issue_id,
      issue_identifier: item.issue_identifier,
      gate_name: item.gate_name,
      ...(taskId ? { task_id: taskId } : {}),
      ...(action === "resume" || action === "redispatch"
        ? { resume_status_key: followup.resume_status_key ?? "" }
        : {}),
      actor: actor.trim(),
      comment,
      expected: {
        node_status: "blocked",
        issue_status: item.issue_status || item.status_key,
        active_task_id: activeTask?.task_id ?? null,
      },
    };
    try {
      await postFollowup(payload);
      const message = CONSOLE_COPY.inboxStuckFollowupSubmitted(label);
      setWaiting({ startedAt: Date.now(), baseline: stuckStateSignature(item), message });
      setNowMs(Date.now());
      onDone(message);
    } catch (caught) {
      if (caught instanceof FollowupConflictError) {
        setConflict(true);
        setError(caught.message);
      } else {
        setError(caught instanceof Error ? caught.message : "后续操作写回失败");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div className="px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <TonePill tone="amber">
              {followupActive
                ? CONSOLE_COPY.inboxStuckFollowupBadge
                : blockedMode
                  ? CONSOLE_COPY.inboxStuckKindBlocked
                  : CONSOLE_COPY.inboxStuckBadge}
            </TonePill>
            <span className="rounded-md border border-[#fedf89] bg-[#fffaeb] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#b54708]">
              {item.gate_name}
            </span>
            <span className="text-[11.5px] font-semibold text-[#334155]">{item.issue_identifier}</span>
            {runLabel ? <MonoTag>{runLabel}</MonoTag> : null}
            <span
              className={cn(
                "inline-flex items-center gap-1 text-[11px]",
                slaOverdue ? "rounded-md bg-[#fef3f2] px-1.5 py-0.5 font-bold text-[#dc2626]" : "text-[#64748b]",
              )}
            >
              <Clock className="size-3" aria-hidden="true" />
              {CONSOLE_COPY.inboxWaiting(waitedLabel)}
            </span>
            {slaOverdue ? (
              <span className="rounded-md border border-[#fecdca] bg-[#fef3f2] px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap text-[#b42318]">
                {CONSOLE_COPY.inboxSlaChip}
              </span>
            ) : null}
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
        {slaOverdue ? (
          <div
            data-inbox-sla="overdue"
            role="status"
            className="mt-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11px] text-[#b42318]"
          >
            <div className="font-semibold">{CONSOLE_COPY.inboxSlaBannerTitle}</div>
            <div className="mt-0.5 text-[10.5px] text-[#912018]">
              {CONSOLE_COPY.inboxSlaBannerBody(waitedLabel)}
            </div>
          </div>
        ) : null}
      </div>
      <div className="divide-y divide-[#eef2f7] border-t border-[#eef2f7]">
        <section data-stuck-guidance="true" className="px-4 py-3.5">
          <h4 className="text-[12px] font-bold text-[#0f172a]">
            {CONSOLE_COPY.inboxGuidanceTitle}
          </h4>
          <div className="mt-2.5 grid gap-1.5 rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-3 py-2.5 text-[11px] leading-4 text-[#334155]">
            <div className="break-words">
              {`${CONSOLE_COPY.inboxGuidanceWhyLabel}：${kindLabel}：${guidance.why}`}
            </div>
            <div className="break-words">
              {`${CONSOLE_COPY.inboxGuidanceNextOwner}：${guidance.nextOwner.descriptor} ${guidance.nextOwner.label}`}
            </div>
            <div className="break-words">{`${CONSOLE_COPY.inboxGuidanceNextStep}：${guidance.nextStep}`}</div>
          </div>
          <StuckNudgeForm
            item={item}
            nextOwner={guidance.nextOwner}
            runId={runId}
            defaultActor={followup?.actor || defaultActor}
            waitedSeconds={waited}
            demoMode={demoMode}
            onRefresh={onRefresh}
          />
        </section>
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
          </div>
        </Section>
        <Section title={CONSOLE_COPY.inboxStuckReasonTitle}>
          <div className="grid gap-1.5 rounded-lg border border-[#fecdca] bg-[#fff5f4] px-3 py-2.5 text-[11px] text-[#7a271a] sm:grid-cols-2">
            <KV label={CONSOLE_COPY.inboxStuckMetaKind} value={kindLabel} />
            <KV label={CONSOLE_COPY.inboxStuckMetaStation} value={item.station_name} title={item.station_key} />
            <KV label={CONSOLE_COPY.inboxStuckMetaWaited} value={waitedLabel} tone={slaOverdue ? "danger" : undefined} />            <KV label={CONSOLE_COPY.inboxTaskIssueStatus} value={statusLabel} />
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
          {blockedMode ? (
            <p className="mt-1.5 text-[10.5px] leading-4 text-[#64748b]">
              {CONSOLE_COPY.inboxStuckBlockedHint}
            </p>
          ) : item.run_status === "in_progress" ? (
            <p className="mt-1.5 text-[10.5px] leading-4 text-[#64748b]">
              {CONSOLE_COPY.inboxStuckRunHint}
            </p>
          ) : null}
          {item.run_status === "delivered" ? (
            <p className="mt-1.5 text-[11px] leading-4 text-[#b54708]">
              {CONSOLE_COPY.inboxStuckDeliveredHint}
            </p>
          ) : null}
          {item.latest_task_run !== undefined || item.latest_comment !== undefined ? (
            <div className="mt-1.5 grid gap-2 rounded-lg border border-[#e2e8f0] bg-white px-3 py-2.5 text-[11px] text-[#334155]">
              {item.latest_task_run !== undefined ? (
                <div className="min-w-0 break-words">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="text-[#94a3b8]">{`${CONSOLE_COPY.inboxStuckMetaTaskRun}：`}</span>
                    {taskRun ? (
                      <>
                        <span className="font-semibold text-[#0f172a]">{taskRunMeta}</span>
                        {taskRun.agent_name ? (
                          <span className="text-[10.5px] text-[#64748b]">
                            {`${CONSOLE_COPY.inboxStuckTaskRunAgent}：${taskRun.agent_name}`}
                          </span>
                        ) : null}
                        {taskRunDuration ? (
                          <span className="text-[10.5px] text-[#64748b]">{taskRunDuration}</span>
                        ) : null}
                      </>
                    ) : (
                      <span>{CONSOLE_COPY.inboxStuckNoTaskRun}</span>
                    )}
                  </div>
                  {taskRunError ? (
                    <div className="mt-1 break-words rounded-md border border-[#fecdca] bg-[#fff5f4] px-2 py-1 text-[10.5px] leading-4 text-[#b42318]">
                      <span className="font-semibold">{`${CONSOLE_COPY.inboxStuckTaskRunFailure}：`}</span>
                      {taskRunError}
                    </div>
                  ) : null}
                  {taskRunCompleted && item.evidence_count === 0 ? (
                    <div className="mt-1 text-[10.5px] leading-4 text-[#b54708]">
                      {CONSOLE_COPY.inboxStuckTaskRunNoEvidenceNote}
                    </div>
                  ) : null}
                  {taskRunActive ? (
                    <div className="mt-1 text-[10.5px] leading-4 text-[#b54708]">
                      {CONSOLE_COPY.inboxStuckTaskRunRunningNote}
                    </div>
                  ) : null}
                  {latestRunOutput ? (
                    <div className="mt-1.5">
                      <div className="text-[10.5px] font-bold text-[#475569]">
                        {CONSOLE_COPY.inboxStuckTaskRunOutput}
                      </div>
                      <div className="mt-1 max-h-[200px] overflow-auto rounded-md border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-2 text-[11px] leading-5 text-[#334155]">
                        <Markdown mode="minimal">{latestRunOutput}</Markdown>
                      </div>
                    </div>
                  ) : taskRun && taskRunCompleted ? (
                    <div className="mt-1 text-[10.5px] text-[#94a3b8]">
                      {CONSOLE_COPY.inboxStuckTaskRunNoOutput}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {item.latest_comment !== undefined ? (
                <div className="min-w-0 break-words">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="text-[#94a3b8]">{`${CONSOLE_COPY.inboxStuckMetaComment}：`}</span>
                    {latestComment ? (
                      <span className="font-semibold text-[#0f172a]">
                        {`${commentAuthor} · ${formatClock(latestComment.at)}`}
                      </span>
                    ) : (
                      <span>{CONSOLE_COPY.inboxStuckNoComment}</span>
                    )}
                  </div>
                  {latestComment ? <div className="mt-0.5 text-[#475569]">{latestComment.excerpt}</div> : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </Section>
        <Section
          title={
            blockedMode
              ? CONSOLE_COPY.inboxStuckBlockedActionTitle
              : followupActive
                ? CONSOLE_COPY.inboxStuckFollowupTitle
                : CONSOLE_COPY.inboxStuckActionTitle
          }
        >
          {blockedMode ? (
            <BlockedActionSection
              item={item}
              snapshot={snapshot}
              runId={runId}
              onDone={onDone}
              onRefresh={onRefresh}
            />
          ) : (
            <>
          {waiting ? (
            <div
              role="status"
              className="mb-2 rounded-lg border border-[#c7d2fe] bg-[#f7f8ff] px-2.5 py-2 text-[11px] text-[#3730a3]"
            >
              <div className="font-semibold">{CONSOLE_COPY.inboxStuckFollowupWaiting}</div>
              <div className="mt-0.5 text-[10.5px] text-[#475569]">
                {CONSOLE_COPY.inboxStuckFollowupWaitingElapsed(formatDuration(waitingElapsed))}
              </div>
              <div className="mt-0.5 text-[10.5px] text-[#475569]">
                {CONSOLE_COPY.inboxStuckFollowupLastSync(
                  formatRelative(snapshot.health.last_sync_at, nowMs),
                )}
              </div>
              {waitingSlow ? (
                <div className="mt-1 rounded-md border border-[#fedf89] bg-[#fffaeb] px-2 py-1.5 text-[10.5px] leading-4 text-[#b54708]">
                  <div className="font-semibold">{CONSOLE_COPY.inboxStuckFollowupWaitingSlow}</div>
                  <div>{CONSOLE_COPY.inboxStuckFollowupWaitingHint}</div>
                </div>
              ) : null}
              <div className="mt-1.5">
                <button
                  type="button"
                  onClick={() => onRefresh()}
                  className={cn(buttonClass.base, buttonClass.default)}
                >
                  {CONSOLE_COPY.inboxStuckFollowupRefresh}
                </button>
              </div>
            </div>
          ) : null}
          {followupActive && followup ? (
            <>
              <div className="rounded-lg border border-[#fedf89] bg-[#fffaeb] px-3 py-2.5 text-[11px] text-[#7a2e0e]">
                <div className="font-semibold">{CONSOLE_COPY.inboxStuckFollowupTakeoverDesc}</div>
                <div className="mt-1 text-[10.5px] text-[#b54708]">
                  {CONSOLE_COPY.inboxStuckFollowupBlockedMeta(
                    formatClock(followup.blocked_at ?? item.waiting_since),
                    followup.actor || CONSOLE_COPY.uncertainty,
                  )}
                </div>
              </div>
              {activeTask ? (
                <div className="mt-2 rounded-lg border border-[#e2e8f0] bg-white px-3 py-2.5 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#0f172a]">
                      {CONSOLE_COPY.inboxStuckFollowupActiveTask}
                    </span>
                    <button
                      type="button"
                      disabled={
                        submitting ||
                        !followupActionAvailable(item, "cancel_task", { demo: demoMode }) ||
                        !actor.trim()
                      }
                      onClick={() => setPendingAction("cancel_task")}
                      className={cn(buttonClass.base, buttonClass.default)}
                    >
                      {cancelLabel}
                    </button>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[#475569]">
                    <MonoTag>{activeTask.task_id}</MonoTag>
                    <span className="font-semibold text-[#0f172a]">{activeTaskMeta}</span>
                    <span className="text-[10.5px] text-[#64748b]">
                      {`${CONSOLE_COPY.inboxStuckTaskRunAgent}：${agentLabel}`}
                    </span>
                  </div>
                  {activeTaskQueued && queuedTooLong(activeTask.waited_seconds) ? (
                    <div className="mt-1.5 rounded-md border border-[#fedf89] bg-[#fffaeb] px-2 py-1.5 text-[10.5px] leading-4 text-[#b54708]">
                      {CONSOLE_COPY.inboxStuckFollowupQueuedLong}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="mt-2 rounded-lg border border-[#e2e8f0] bg-[#fbfcfe] px-3 py-2 text-[11px] text-[#64748b]">
                  {CONSOLE_COPY.inboxStuckFollowupNoActiveTask}
                </div>
              )}
              {followup.resume_status_key === null ? (
                <div className="mt-2 rounded-lg border border-[#fedf89] bg-[#fffaeb] px-2.5 py-2 text-[10.5px] leading-4 text-[#b54708]">
                  {CONSOLE_COPY.inboxStuckFollowupNoResumeTarget}
                </div>
              ) : null}
              <textarea
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                disabled={submitting}
                rows={2}
                placeholder={CONSOLE_COPY.inboxStuckFollowupCommentPlaceholder}
                aria-label="后续操作说明"
                className="mt-2.5 w-full resize-y rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-[12px] text-[#0f172a] outline-none placeholder:text-[#94a3b8] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60"
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <ActorInput
                  value={actor}
                  onChange={(value) => setActor(value)}
                  disabled={submitting}
                />
                {demoMode ? (
                  <span className="text-[10.5px] text-[#b54708]">
                    {CONSOLE_COPY.inboxStuckFollowupDemoReadonly}
                  </span>
                ) : null}
              </div>
              <div className="mt-2.5 text-[11px] font-bold text-[#0f172a]">
                {CONSOLE_COPY.inboxStuckFollowupNextTitle}
              </div>
              <div className="mt-1.5 grid gap-1.5">
                {followupCards.map((card) => {
                  const recommended = followupRecommendation === card.action;
                  const enabled =
                    followupActionAvailable(item, card.action, { demo: demoMode }) &&
                    !submitting &&
                    actor.trim().length > 0;
                  return (
                    <div
                      key={card.action}
                      className={cn(
                        "rounded-lg border px-2.5 py-2",
                        recommended
                          ? "border-[#818cf8] bg-[#f7f8ff]"
                          : "border-[#eef2f7] bg-[#fbfcfe]",
                      )}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[12px] font-semibold text-[#0f172a]">
                              {card.label}
                            </span>
                            {recommended ? (
                              <span className="rounded-md border border-[#c7d2fe] bg-[#eef2ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#3730a3]">
                                {CONSOLE_COPY.inboxStuckRecommendBadge}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 text-[11px] leading-4 text-[#64748b]">{card.desc}</p>
                          {card.warning ? (
                            <p className="mt-1 text-[10.5px] leading-4 text-[#b54708]">
                              {card.warning}
                            </p>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          disabled={!enabled}
                          onClick={() => setPendingAction(card.action)}
                          className={cn(buttonClass.base, buttonClass.default)}
                        >
                          {card.label}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              {pendingAction ? (
                <div
                  role="alertdialog"
                  aria-label={CONSOLE_COPY.inboxStuckFollowupConfirmTitle(pendingActionLabel)}
                  className="mt-2 rounded-lg border border-[#c7d2fe] bg-[#f7f8ff] px-2.5 py-2 text-[11px] text-[#3730a3]"
                >
                  <div className="font-semibold">
                    {CONSOLE_COPY.inboxStuckFollowupConfirmTitle(pendingActionLabel)}
                  </div>
                  <p className="mt-0.5 text-[10.5px] leading-4 text-[#475569]">
                    {CONSOLE_COPY.inboxStuckFollowupConfirmBody}
                  </p>
                  {pendingAction === "cancel_task" ? (
                    <p className="mt-1 text-[10.5px] leading-4 text-[#b54708]">
                      {CONSOLE_COPY.inboxStuckFollowupCancelDesc}
                    </p>
                  ) : null}
                  {pendingAction === "redispatch" && activeTask ? (
                    <p className="mt-1 text-[10.5px] leading-4 text-[#b54708]">
                      {CONSOLE_COPY.inboxStuckFollowupRedispatchWarning}
                    </p>
                  ) : null}
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setPendingAction(null)}
                      className={cn(buttonClass.base, buttonClass.default)}
                    >
                      {CONSOLE_COPY.inboxStuckFollowupConfirmCancel}
                    </button>
                    <button
                      type="button"
                      disabled={submitting || !actor.trim()}
                      onClick={() => void runFollowup(pendingAction)}
                      className={cn(buttonClass.base, buttonClass.primary)}
                    >
                      {submitting ? CONSOLE_COPY.inboxSubmitting : CONSOLE_COPY.inboxStuckFollowupConfirmOk}
                    </button>
                  </div>
                </div>
              ) : null}
              {conflict ? (
                <div
                  role="alert"
                  className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11.5px] text-[#b42318]"
                >
                  <span className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span className="break-words">{error || CONSOLE_COPY.inboxStuckFollowupConflict}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setConflict(false);
                      setError(null);
                      onRefresh();
                    }}
                    className={cn(buttonClass.base, buttonClass.default)}
                  >
                    {CONSOLE_COPY.inboxStuckFollowupRefresh}
                  </button>
                </div>
              ) : error ? (
                <div
                  role="alert"
                  className="mt-2 flex items-start gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11.5px] text-[#b42318]"
                >
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span className="break-words">{error}</span>
                </div>
              ) : null}
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-[#e2e8f0] pt-2 text-[10.5px] text-[#64748b]">
                <span>
                  {`${CONSOLE_COPY.inboxStuckFollowupBranchUpdated(
                    formatRelative(branchUpdatedAt, nowMs),
                  )} · ${CONSOLE_COPY.inboxStuckFollowupLastSync(
                    formatRelative(snapshot.health.last_sync_at, nowMs),
                  )}`}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {!followupActionAvailable(item, "trigger_loop", { demo: demoMode }) ? (
                    <span>{CONSOLE_COPY.inboxStuckFollowupTriggerDisabled}</span>
                  ) : null}
                  <button
                    type="button"
                    disabled={
                      submitting ||
                      !followupActionAvailable(item, "trigger_loop", { demo: demoMode }) ||
                      !actor.trim()
                    }
                    onClick={() => setPendingAction("trigger_loop")}
                    className={cn(buttonClass.base, buttonClass.default)}
                  >
                    {CONSOLE_COPY.inboxStuckFollowupTrigger}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <>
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
              <p className="mt-1.5 text-[10.5px] leading-4 text-[#64748b]">{CONSOLE_COPY.inboxStuckSubmitNote}</p>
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
            </>
          )}
            </>
          )}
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
  now,
}: {
  entry: InboxEntry;
  active: boolean;
  onSelect: () => void;
  now: number;
}) {
  const item = entry.data;
  const failed = failedConditionCount(entry);
  const identifier = item.issue_identifier || item.node_identifier;
  const title = item.node_title || item.issue_identifier;
  const waitingSince =
    "waiting_since" in item
      ? item.waiting_since
      : "";
  const waited = resolveWaitedSeconds({
    waitingSince,
    waitedSeconds: entry.kind === "stuck" ? entry.data.waited_seconds : undefined,
    now,
  });
  const overdue = entry.kind === "stuck" && isInboxOverdue(waited);
  return (
    <button
      type="button"
      aria-pressed={active}
      data-inbox-sla={overdue ? "overdue" : undefined}
      onClick={onSelect}
      className={cn(
        "block w-full border-l-[3px] px-3 py-2.5 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none",
        overdue
          ? "border-l-[#dc2626]"
          : active
            ? "border-l-[#4f46e5]"
            : "border-l-transparent",
        active ? "bg-[#f4f6ff]" : "hover:bg-[#f8fafc]",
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
            {entry.data.followup?.active
              ? CONSOLE_COPY.inboxStuckFollowupBadge
              : entry.data.kind === "blocked"
                ? CONSOLE_COPY.inboxStuckKindBlocked
                : CONSOLE_COPY.inboxStuckBadge}
          </span>
        ) : null}
      </span>
      <span className="mt-1 line-clamp-2 block text-[11.5px] leading-4 text-[#334155]">{title}</span>
      <span className="mt-1.5 flex flex-wrap items-center gap-1 text-[10.5px] text-[#94a3b8]">
        <span>{item.gate_name}</span>
        <span aria-hidden="true">{"·"}</span>
        <span className={cn(overdue && "font-bold text-[#dc2626]")}>
          {CONSOLE_COPY.inboxWaiting(formatDuration(waited))}
        </span>
        {overdue ? (
          <span className="rounded-md border border-[#fecdca] bg-[#fef3f2] px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap text-[#b42318]">
            {CONSOLE_COPY.inboxSlaChip}
          </span>
        ) : null}
        {entry.kind === "stuck"
          ? entry.data.followup?.active
            ? (
                <>
                  <span aria-hidden="true">{"·"}</span>
                  <span className="font-semibold text-[#b54708]">
                    {CONSOLE_COPY.inboxStuckFollowupBadge}
                  </span>
                </>
              )
            : (() => {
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
  now,
}: {
  filter: InboxFilter;
  entries: InboxEntry[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  now: number;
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
              now={now}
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
  runLabel,
  onOpenRun,
}: {
  decision: DecisionRecord;
  runLabel: string;
  onOpenRun?: (runId: string, nodeId: string) => void;
}) {
  const tone =
    decision.kind === "signoff"
      ? decision.choice === "approve"
        ? "green"
        : "red"
      : decision.kind === "followup"
        ? "indigo"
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
          {runLabel}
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

export function InboxView({
  snapshot,
  inboxSummary,
  onRefresh,
  onOpenRun,
  issueHref,
}: InboxViewProps) {
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [clockNowMs, setClockNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setClockNowMs(Date.now()), INBOX_CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const signoffs = snapshot.inbox.waiting_signoffs;
  const escalations = snapshot.inbox.escalations;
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

  const handleDone = (message: string) => {
    setNotice(message);
    setSelectedId(null);
    onRefresh();
  };

  const handleStuckDone = (message: string) => {
    setNotice(message);
    onRefresh();
  };

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className={headingClass}>{CONSOLE_COPY.inboxTitle}</h1>
          <p className={cn("mt-1 max-w-[760px]", subTextClass)}>{CONSOLE_COPY.inboxSubtitle}</p>
          <p
            data-inbox-summary="true"
            className="mt-1 text-[11.5px] font-semibold text-[#475569]"
          >
            {CONSOLE_COPY.inboxTodoSummary(
              inboxSummary.total,
              inboxSummary.signoff,
              inboxSummary.stuck,
              inboxSummary.escalation,
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 rounded-[9px] bg-[#f1f5f9] p-1" role="group" aria-label={CONSOLE_COPY.inboxTitle}>
          {(
            [
              { key: "all", label: CONSOLE_COPY.inboxFilterAll, count: inboxSummary.total },
              { key: "signoff", label: CONSOLE_COPY.inboxFilterSignoff, count: inboxSummary.signoff },
              { key: "stuck", label: CONSOLE_COPY.inboxFilterStuck, count: inboxSummary.stuck },
              {
                key: "escalation",
                label: CONSOLE_COPY.inboxFilterEscalation,
                count: inboxSummary.escalation,
              },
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
              now={clockNowMs}
            />
            {selected ? (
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
                    onRefresh={onRefresh}
                    onDone={handleStuckDone}
                    clockNowMs={clockNowMs}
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
            ) : null}
          </div>
        )}

        <div className="space-y-3.5">
          <Panel className="p-3.5">
            <h3 className="text-[12px] font-bold text-[#0f172a]">{CONSOLE_COPY.inboxRailRulesTitle}</h3>
            <ol className="mt-2 space-y-2 text-[11px] leading-4 text-[#64748b]">
              <li className="flex gap-2">
                <span className="grid size-4 shrink-0 place-items-center rounded-full bg-[#eef2ff] text-[9.5px] font-bold text-[#4f46e5]">1</span>
                <span>{CONSOLE_COPY.inboxRailRule1}</span>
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
                  <RecentDecisionRow
                    key={decision.id}
                    decision={decision}
                    runLabel={runDisplayKeyById(snapshot, decision.run_id)}
                    onOpenRun={onOpenRun}
                  />
                ))}
              </div>
            )}
          </Panel>

          <Panel className="p-3.5">
            <h3 className="text-[12px] font-bold text-[#0f172a]">{CONSOLE_COPY.inboxRailMetricsTitle}</h3>
            <div className="mt-2 space-y-1.5 text-[11.5px]">
              <div className="flex items-center justify-between">
                <span className="text-[#64748b]">{CONSOLE_COPY.inboxRailWaiting}</span>
                <span className="font-semibold text-[#0f172a]">{`${inboxSummary.total} 项`}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#64748b]">{CONSOLE_COPY.inboxRailLongest}</span>
                <span className="font-semibold text-[#dc2626]">
                  {formatDuration(inboxSummary.longestWaitSeconds)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#64748b]">{CONSOLE_COPY.inboxRailAvg}</span>
                <span className="font-semibold text-[#334155]">
                  {formatDuration(inboxSummary.avgWaitSeconds)}
                </span>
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
