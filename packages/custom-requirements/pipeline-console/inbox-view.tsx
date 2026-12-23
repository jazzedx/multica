import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "@multica/core/api";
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
  parseArtifactEnvelope,
  type ArtifactEnvelope,
} from "./artifact-model";
import { CONSOLE_COPY } from "./copy";
import {
  evidenceCommandKindLabel,
  evidenceCommands,
  evidenceFiles,
  evidenceFindings,
  evidenceGateChecks,
  evidenceReproCommand,
  evidenceReviewInfo,
  evidenceVerificationSummary,
  followupActionAvailable,
  formatAssignee,
  gateConditionState,
  inboxArtifacts,
  inboxEvidenceOverview,
  isDesignGate,
  isQueuedTaskStatus,
  latestImplementationEvidence,
  nodeAcceptanceRefs,
  nodeEvidenceFiles,
  queuedTooLong,
  recommendFollowupAction,
  recommendStuckAction,
  signoffReviewState,
  stuckEvidenceReadiness,
  stuckStateSignature,
  type EvidenceRelatedFiles,
  type FollowupActionKind,
  type InboxArtifactRef,
  type InboxEvidenceEntry,
  type StuckActionChoice,
  type StuckEvidenceRow,
} from "./inbox-model";
import {
  EVIDENCE_TYPE_LABEL,
  RUN_STATUS_LABEL,
  evidenceForNode,
  formatClock,
  formatDuration,
  formatRelative,
  shortHash,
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

export interface InboxViewProps {
  snapshot: ConsoleSnapshot;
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
          {runId ? <MonoTag>{runId}</MonoTag> : null}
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
            {artifact.commit ? (
              <span>{CONSOLE_COPY.inboxArtifactCommit(shortHash(artifact.commit, 8))}</span>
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
              <div className="mt-0.5 font-mono text-[10px] text-[#94a3b8]">{state.envelope.code}</div>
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

function EvidenceCard({
  evidence,
  entry,
  designGate = false,
  defaultOpen = true,
}: {
  evidence: EvidenceDetail;
  entry: InboxEvidenceEntry;
  designGate?: boolean;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [copied, setCopied] = useState(false);
  const commands = useMemo(() => evidenceCommands(evidence), [evidence]);
  const findings = useMemo(() => evidenceFindings(evidence), [evidence]);
  const ownFiles = useMemo(() => evidenceFiles(evidence), [evidence]);
  const verification = useMemo(() => evidenceVerificationSummary(commands), [commands]);
  const gateChecks = useMemo(() => evidenceGateChecks(evidence), [evidence]);
  const review = useMemo(() => evidenceReviewInfo(evidence), [evidence]);
  const typeLabel =
    designGate && evidence.type === "implementation"
      ? CONSOLE_COPY.inboxDesignEvidenceLabel
      : evidence.type_label || EVIDENCE_TYPE_LABEL[evidence.type];
  const chainOk = evidence.chain_ok;
  const author = payloadString(evidence, "author");
  const commit = payloadString(evidence, "commit");
  const prUrl = payloadString(evidence, "pr_url");
  const failedChecks = gateChecks.filter((check) => !check.passed && !check.skipped);
  const passedChecks = gateChecks.filter((check) => check.passed && !check.skipped).length;
  const skippedChecks = gateChecks.filter((check) => check.skipped).length;
  const meta =
    evidence.type === "gate" && gateChecks.length > 0
      ? failedChecks.length > 0
        ? CONSOLE_COPY.inboxEvidenceGateSummaryFail(passedChecks, failedChecks.length, skippedChecks)
        : CONSOLE_COPY.inboxEvidenceGateSummaryPass(passedChecks, skippedChecks)
      : evidence.summary ||
        (evidence.type === "implementation" && author
          ? `${author} · ${CONSOLE_COPY.inboxEvidenceOwnFiles(ownFiles.length)}`
          : typeLabel);
  const duplicateTimes = entry.duplicates.map((item) => formatClock(item.created_at)).join("、");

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
        <span
          className={cn(
            "shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold",
            entry.current ? "bg-[#ecfdf3] text-[#067647]" : "bg-[#f1f5f9] text-[#64748b]",
          )}
        >
          {entry.current ? CONSOLE_COPY.inboxEvidenceBadgeLatest : CONSOLE_COPY.inboxEvidenceBadgeHistory}
        </span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-[#64748b]">{meta}</span>
        <span className="shrink-0 font-mono text-[10px] text-[#94a3b8]">{formatClock(evidence.created_at)}</span>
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
          {entry.duplicates.length > 0 ? (
            <div
              data-evidence-duplicates
              className="rounded-md border border-[#eef2f7] bg-[#fbfcfe] px-2 py-1.5 text-[10.5px] leading-4 text-[#64748b]"
            >
              {CONSOLE_COPY.inboxEvidenceDuplicatesNote(entry.duplicates.length, duplicateTimes)}
            </div>
          ) : null}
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
                {ownFiles.length > 0 ? <span>{CONSOLE_COPY.inboxEvidenceOwnFiles(ownFiles.length)}</span> : null}
              </div>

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
              {gateChecks.length > 0 ? (
                <div className="space-y-1">
                  {gateChecks.map((check, index) => {
                    const state = check.skipped ? "skip" : check.passed ? "pass" : "fail";
                    return (
                      <div
                        key={`${check.id}-${index}`}
                        className={cn(
                          "rounded-md border px-2 py-1.5",
                          state === "fail"
                            ? "border-[#fecdca] bg-[#fff5f4]"
                            : state === "skip"
                              ? "border-[#e2e8f0] bg-[#f8fafc]"
                              : "border-[#eef2f7] bg-[#fbfcfe]",
                        )}
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className={cn(
                              "shrink-0",
                              state === "pass"
                                ? "text-[#16a34a]"
                                : state === "fail"
                                  ? "text-[#dc2626]"
                                  : "text-[#94a3b8]",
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
                          <span className="min-w-0 flex-1 text-[11px] font-semibold text-[#334155]">
                            {check.label}
                          </span>
                          <span
                            className={cn(
                              "shrink-0 text-[10px] font-semibold",
                              state === "pass"
                                ? "text-[#067647]"
                                : state === "fail"
                                  ? "text-[#b42318]"
                                  : "text-[#64748b]",
                            )}
                          >
                            {state === "pass"
                              ? CONSOLE_COPY.inboxEvidenceGateCheckPass
                              : state === "fail"
                                ? CONSOLE_COPY.inboxEvidenceGateCheckFail
                                : CONSOLE_COPY.inboxEvidenceGateCheckSkip}
                          </span>
                        </div>
                        {check.detail ? (
                          <div className="mt-0.5 break-words pl-5 text-[10px] leading-4 text-[#64748b]">
                            {check.detail}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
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

function NodeEvidenceBasis({
  acceptance,
  files,
  showAcceptance,
}: {
  acceptance: readonly string[];
  files: EvidenceRelatedFiles;
  showAcceptance: boolean;
}) {
  const hasFiles = files.changed.length > 0 || files.reference.length > 0;
  if (!showAcceptance && !hasFiles) return null;
  return (
    <div className="space-y-2 rounded-lg border border-[#eef2f7] bg-[#fbfcfe] p-2.5" data-evidence-basis>
      {showAcceptance ? (
        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="text-[10.5px] font-bold text-[#475569]">{CONSOLE_COPY.inboxEvidenceContractTitle}</div>
            {acceptance.length > 0 ? (
              <span className="text-[10px] text-[#94a3b8]">
                {CONSOLE_COPY.inboxTaskAcceptanceCount(acceptance.length)}
              </span>
            ) : null}
          </div>
          {acceptance.length > 0 ? (
            <div className="mt-1 flex flex-wrap gap-1">
              {acceptance.map((ref) => (
                <span
                  key={ref}
                  className="rounded-md border border-[#c7d2fe] bg-[#eef2ff] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#3730a3]"
                >
                  {ref}
                </span>
              ))}
            </div>
          ) : (
            <div className="mt-1 text-[10.5px] text-[#64748b]">{CONSOLE_COPY.inboxEvidenceContractNone}</div>
          )}
        </div>
      ) : null}
      {hasFiles ? (
        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="text-[10.5px] font-bold text-[#475569]">{CONSOLE_COPY.inboxEvidenceContractFiles}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[#94a3b8]">
              {files.changed.length > 0 ? (
                <span>{CONSOLE_COPY.inboxEvidenceFilesChanged(files.changed.length)}</span>
              ) : null}
              {files.reference.length > 0 ? (
                <span>{CONSOLE_COPY.inboxEvidenceFilesReference(files.reference.length)}</span>
              ) : null}
            </div>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1 text-[10.5px] text-[#64748b]">
            {files.changed.map((file) => (
              <span key={file} className="inline-flex min-w-0 items-center gap-1">
                <span className="shrink-0 rounded-md border border-[#c7d2fe] bg-[#eef2ff] px-1.5 py-0.5 text-[10px] font-bold text-[#3730a3]">
                  {CONSOLE_COPY.inboxEvidenceTagChanged}
                </span>
                <MonoTag>{file}</MonoTag>
              </span>
            ))}
            {files.reference.map((file) => (
              <span key={file} className="inline-flex min-w-0 items-center gap-1">
                <span className="shrink-0 rounded-md border border-[#e2e8f0] bg-[#f1f5f9] px-1.5 py-0.5 text-[10px] font-bold text-[#64748b]">
                  {CONSOLE_COPY.inboxEvidenceTagReference}
                </span>
                <MonoTag>{file}</MonoTag>
              </span>
            ))}
          </div>
          {files.reference.length > 0 ? (
            <div className="mt-1 text-[10px] leading-4 text-[#94a3b8]">{CONSOLE_COPY.inboxEvidenceFilesHint}</div>
          ) : null}
        </div>
      ) : null}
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
  const overview = useMemo(() => inboxEvidenceOverview(evidence), [evidence]);
  const artifacts = useMemo(
    () => inboxArtifacts(item, evidence).filter((artifact) => artifact.previewable),
    [item, evidence],
  );
  const files = useMemo(() => nodeEvidenceFiles(item, evidence), [item, evidence]);
  const acceptance = useMemo(() => nodeAcceptanceRefs(evidence), [evidence]);
  const isEmpty =
    artifacts.length === 0 &&
    evidence.length === 0 &&
    files.changed.length === 0 &&
    files.reference.length === 0;
  const designGate = isDesignGate(item);
  const [showRestRecords, setShowRestRecords] = useState(false);
  const primaryEntries = designGate
    ? overview.entries.filter((record) => record.evidence.type === "review" && record.current)
    : overview.entries.filter((record) => record.current);
  const restEntries = overview.entries.filter((record) => !primaryEntries.includes(record));
  const overviewParts = overview.typeCounts
    .map((item) => CONSOLE_COPY.inboxEvidenceOverviewPart(item.label, item.count))
    .join("、");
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
          {overview.total > 0 ? (
            <div
              data-evidence-overview
              className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-2 text-[11px] leading-5 text-[#475569]"
            >
              {CONSOLE_COPY.inboxEvidenceOverview(overviewParts)}
              {overview.duplicates > 0 ? ` ${CONSOLE_COPY.inboxEvidenceOverviewMerged(overview.duplicates)}` : null}
            </div>
          ) : null}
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
          <NodeEvidenceBasis
            acceptance={acceptance}
            files={files}
            showAcceptance={acceptance.length > 0 || designGate}
          />
          {primaryEntries.map((record) => (
            <EvidenceCard
              key={record.evidence.id}
              evidence={record.evidence}
              entry={record}
              designGate={designGate}
              defaultOpen
            />
          ))}
          {restEntries.length > 0 ? (
            <div className="overflow-hidden rounded-lg border border-[#e2e8f0] bg-white">
              <button
                type="button"
                onClick={() => setShowRestRecords((value) => !value)}
                aria-expanded={showRestRecords}
                className="flex w-full items-center gap-2 px-2.5 py-2 text-left hover:bg-[#f8fafc] focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                <span className="min-w-0 flex-1 truncate text-[11px] text-[#64748b]">
                  {designGate
                    ? CONSOLE_COPY.inboxEvidenceAuditToggle(restEntries.length)
                    : CONSOLE_COPY.inboxEvidenceHistoryToggle(restEntries.length)}
                </span>
                <span className="inline-flex shrink-0 items-center gap-0.5 text-[10.5px] text-[#64748b]">
                  {showRestRecords ? CONSOLE_COPY.inboxEvidenceCollapse : CONSOLE_COPY.inboxEvidenceExpand}
                  {showRestRecords ? (
                    <ChevronUp className="size-3" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="size-3" aria-hidden="true" />
                  )}
                </span>
              </button>
              {showRestRecords ? (
                <div className="space-y-2 border-t border-[#eef2f7] p-2">
                  {restEntries.map((record) => (
                    <EvidenceCard
                      key={record.evidence.id}
                      evidence={record.evidence}
                      entry={record}
                      designGate={designGate}
                      defaultOpen={designGate}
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
        <span className="block text-[11.5px] font-semibold text-[#334155]">{condition.label}</span>
        <span className="mt-0.5 block break-words text-[10.5px] leading-4 text-[#64748b]">
          {condition.detail || CONSOLE_COPY.uncertainty}
        </span>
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
  const defaultActor = run?.initiator && run.initiator !== "—" ? run.initiator : "";
  const [actor, setActor] = useState(defaultActor);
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
  const canApprove = hasActor && !submitting && failedCount === 0;
  const canReject = hasActor && !submitting;
  const hint = !hasActor
    ? CONSOLE_COPY.inboxHintActor
    : failedCount > 0
      ? CONSOLE_COPY.inboxHintFailed(failedCount)
      : "";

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
                disabled={!canReject}
                onClick={() => void submit("reject")}
                className={cn(buttonClass.base, buttonClass.default)}
              >
                {submittingChoice === "reject" ? CONSOLE_COPY.inboxSubmitting : CONSOLE_COPY.inboxReject}
              </button>
              <button
                type="button"
                disabled={!canApprove}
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
  onRefresh,
  onDone,
}: {
  entry: { kind: "stuck"; key: string; data: InboxStuck };
  snapshot: ConsoleSnapshot;
  onOpenRun?: (runId: string, nodeId: string) => void;
  issueHref?: (issue: InboxIssueLink) => string | null;
  onRefresh: () => void;
  onDone: (message: string) => void;
}) {
  const item = entry.data;
  const run = runForItem(snapshot, item);
  const runId = runIdForItem(snapshot, item);
  const href = issueHref?.({ id: item.issue_id, identifier: item.issue_identifier }) ?? null;
  const defaultActor = run?.initiator && run.initiator !== "—" ? run.initiator : "";
  const followup = item.followup;
  const followupActive = followup?.active === true;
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
    item.kind === "dispatched_no_evidence"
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
  const statusKey = item.issue_status || item.status_key;
  const statusLabelRaw = displayStatusName(snapshot, statusKey);
  const statusLabel = statusLabelRaw === statusKey && item.station_name ? item.station_name : statusLabelRaw;
  const agentLabel =
    taskRun?.agent_name?.trim() || formatAssignee(node?.assignee ?? "").label || CONSOLE_COPY.uncertainty;
  const taskRunError = taskRun?.error?.trim() || taskRun?.failure_reason?.trim() || "";
  const latestRunOutput = taskRun?.output?.trim() ?? "";
  const taskRunStatusKey = (taskRun?.status ?? "").toLowerCase();
  const taskRunCompleted = ["completed", "succeeded", "done"].includes(taskRunStatusKey);
  const taskRunActive = ["running", "in_progress", "queued", "pending"].includes(taskRunStatusKey);
  const taskRunDuration =
    taskRun?.duration_seconds !== null && taskRun?.duration_seconds !== undefined
      ? CONSOLE_COPY.inboxStuckTaskRunDuration(formatDuration(taskRun.duration_seconds))
      : "";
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
  const nodeEvidence = useMemo(
    () =>
      snapshot.evidence
        .filter((record) => record.node_id === item.node_id && record.type !== "gate")
        .slice()
        .sort((left, right) => left.seq - right.seq || left.created_at.localeCompare(right.created_at)),
    [item.node_id, snapshot.evidence],
  );
  const readiness = stuckEvidenceReadiness({
    required: requiredEvidence.map((type) => {
      const requirement = outputRequirements.find((candidate) => candidate.type === type);
      return {
        type,
        label: requirement?.label || EVIDENCE_TYPE_LABEL[type as keyof typeof EVIDENCE_TYPE_LABEL] || type,
      };
    }),
    evidence: nodeEvidence,
    gate: node?.gate ?? null,
  });
  const missingEvidenceLabels = readiness.rows.filter((row) => !row.present).map((row) => row.label);
  const missingEvidenceText = missingEvidenceLabels.join("、");
  const recommendationReason = recommendation
    ? recommendation.code === "evidence_pending"
      ? readiness.complete
        ? CONSOLE_COPY.inboxStuckRecommendReasonEvidenceReady
        : CONSOLE_COPY.inboxStuckRecommendReasonEvidenceIncomplete(missingEvidenceText || "必需证据")
      : CONSOLE_COPY.inboxStuckRecommendReason[recommendation.code]
    : "";
  const redispatchDesc =
    item.kind === "evidence_chain_invalid"
      ? CONSOLE_COPY.inboxStuckRedispatchDescInvalid
      : taskRunActive
        ? CONSOLE_COPY.inboxStuckRedispatchDescRunning
        : item.evidence_count === 0
          ? CONSOLE_COPY.inboxStuckRedispatchDescNoEvidence(item.station_name || "当前工位")
          : !readiness.complete
            ? CONSOLE_COPY.inboxStuckRedispatchDescIncomplete(missingEvidenceText || "必需证据")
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
      desc: CONSOLE_COPY.inboxStuckTerminateDesc(runId || item.run_id || "本次运行"),
      enabled: item.can_terminate,
    },
  ].filter((option) => option.enabled);
  const selected = options.find((option) => option.choice === choice) ?? null;
  const conclusion = (() => {
    if (item.kind === "evidence_chain_invalid") return CONSOLE_COPY.inboxStuckConclusionInvalid;
    if (taskRunActive) return CONSOLE_COPY.inboxStuckConclusionRunning;
    if (readiness.gate?.verdict === "fail") {
      return CONSOLE_COPY.inboxStuckConclusionGateFailed(readiness.gate.reason);
    }
    if (readiness.gate?.verdict === "pass") return CONSOLE_COPY.inboxStuckConclusionGatePassed;
    if (!readiness.complete) {
      return missingEvidenceText
        ? CONSOLE_COPY.inboxStuckConclusionIncomplete(missingEvidenceText)
        : CONSOLE_COPY.inboxStuckConclusionNoEvidence;
    }
    if (readiness.reviewRejected) return CONSOLE_COPY.inboxStuckConclusionRejected;
    return CONSOLE_COPY.inboxStuckConclusionReady(readiness.presentCount || readiness.received);
  })();
  const evidenceRowDetail = (row: StuckEvidenceRow): string => {
    if (row.implementation) {
      const impl = row.implementation;
      const commandText =
        impl.commands === 0
          ? CONSOLE_COPY.inboxStuckEvidenceCommandsNone
          : impl.failedCommands > 0
            ? CONSOLE_COPY.inboxStuckEvidenceCommandsFailed(impl.commands, impl.failedCommands)
            : impl.docOnly
              ? CONSOLE_COPY.inboxStuckEvidenceCommandsDocOnly(impl.commands)
              : CONSOLE_COPY.inboxStuckEvidenceCommandsOk(impl.commands, impl.automatedCommands);
      return `${CONSOLE_COPY.inboxStuckEvidenceFiles(impl.files)}；${commandText}`;
    }
    if (row.review) {
      const verdictText =
        row.review.verdict === "approve"
          ? CONSOLE_COPY.inboxStuckEvidenceReviewApprove
          : row.review.verdict === "reject"
            ? CONSOLE_COPY.inboxStuckEvidenceReviewReject
            : CONSOLE_COPY.inboxStuckEvidenceReviewUnknown;
      const reviewerText = row.review.independent
        ? CONSOLE_COPY.inboxStuckEvidenceReviewIndependent
        : CONSOLE_COPY.inboxStuckEvidenceReviewNotIndependent;
      return `${verdictText} · ${reviewerText}`;
    }
    return row.summary;
  };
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
  const branchUpdatedAt = snapshot.source.state_branch_updated_at ?? snapshot.health.last_sync_at;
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
              {followupActive ? CONSOLE_COPY.inboxStuckFollowupBadge : CONSOLE_COPY.inboxStuckBadge}
            </TonePill>
            <span className="rounded-md border border-[#fedf89] bg-[#fffaeb] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#b54708]">
              {item.gate_name}
            </span>
            <span className="text-[11.5px] font-semibold text-[#334155]">{item.issue_identifier}</span>
            {runId ? <MonoTag>{runId}</MonoTag> : null}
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
            <KV label={CONSOLE_COPY.inboxStuckMetaStation} value={item.station_name} title={item.station_key} />
            <KV label={CONSOLE_COPY.inboxStuckMetaEvidence} value={CONSOLE_COPY.inboxStuckEvidenceValue(item.evidence_count)} />
            <KV label={CONSOLE_COPY.inboxTaskIssueStatus} value={statusLabel} />
            {item.chain_error ? (
              <div className="break-words sm:col-span-2 text-[10.5px]">{item.chain_error}</div>
            ) : null}
          </div>
        </Section>
        <Section
          title={CONSOLE_COPY.inboxStuckEvidenceTitle}
          right={
            readiness.rows.length > 0 ? (
              <span className={readiness.complete ? "font-semibold text-[#067647]" : "font-semibold text-[#b54708]"}>
                {readiness.complete
                  ? CONSOLE_COPY.inboxStuckEvidenceComplete(readiness.presentCount, readiness.requiredCount)
                  : CONSOLE_COPY.inboxStuckEvidenceIncomplete(
                      readiness.presentCount,
                      readiness.requiredCount,
                      missingEvidenceText,
                    )}
              </span>
            ) : (
              <span>{CONSOLE_COPY.inboxStuckEvidenceAny(readiness.received)}</span>
            )
          }
        >
          <div className="grid gap-1.5 rounded-lg border border-[#e2e8f0] bg-white px-3 py-2.5 text-[11px]">
            {readiness.rows.map((row) => {
              const RowIcon = row.present ? CheckCircle2 : XCircle;
              return (
                <div key={row.type} className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <RowIcon
                      className={cn(
                        "size-3.5 shrink-0",
                        row.present ? "text-[#12b76a]" : "text-[#b42318]",
                      )}
                      aria-hidden="true"
                    />
                    <span className="font-semibold text-[#0f172a]">{row.label}</span>
                    <span className={row.present ? "text-[#067647]" : "text-[#b42318]"}>
                      {row.present
                        ? CONSOLE_COPY.inboxStuckEvidencePresent
                        : CONSOLE_COPY.inboxStuckEvidenceAbsent}
                    </span>
                    {row.at ? (
                      <span className="text-[10px] text-[#94a3b8]">{formatClock(row.at)}</span>
                    ) : null}
                  </div>
                  {row.present ? (
                    <div className="mt-0.5 break-words pl-[22px] text-[10.5px] leading-4 text-[#475569]">
                      {evidenceRowDetail(row)}
                    </div>
                  ) : null}
                </div>
              );
            })}
            {readiness.gate ? (
              <div
                className={cn(
                  "border-t border-dashed border-[#e6ebf2] pt-1.5 text-[10.5px] leading-4",
                  readiness.gate.verdict === "pass" ? "text-[#067647]" : "text-[#b42318]",
                )}
              >
                {readiness.gate.verdict === "pass"
                  ? CONSOLE_COPY.inboxStuckEvidenceGatePass
                  : CONSOLE_COPY.inboxStuckEvidenceGateFail(readiness.gate.reason)}
              </div>
            ) : readiness.rows.length > 0 ? (
              <div className="border-t border-dashed border-[#e6ebf2] pt-1.5 text-[10.5px] leading-4 text-[#475569]">
                {!readiness.complete
                  ? CONSOLE_COPY.inboxStuckEvidenceGatePendingIncomplete
                  : readiness.reviewRejected
                    ? CONSOLE_COPY.inboxStuckEvidenceGatePendingRejected
                    : CONSOLE_COPY.inboxStuckEvidenceGatePending}
              </div>
            ) : null}
            <div className="rounded-md bg-[#f7f8ff] px-2 py-1.5 text-[11px] leading-4 font-semibold text-[#3730a3]">
              {conclusion}
            </div>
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
          {nodeEvidence.length > 0 ? (
            <div className="mt-1.5 rounded-lg border border-[#e2e8f0] bg-white px-3 py-2.5 text-[11px] text-[#334155]">
              <div className="text-[10.5px] font-bold text-[#475569]">
                {`${CONSOLE_COPY.inboxStuckMetaEvidenceList}（${nodeEvidence.length}）`}
              </div>
              <div className="mt-1 space-y-1">
                {nodeEvidence.map((record) => (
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
            </div>
          ) : null}
        </Section>
        <Section
          title={followupActive ? CONSOLE_COPY.inboxStuckFollowupTitle : CONSOLE_COPY.inboxStuckActionTitle}
        >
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
            {entry.data.followup?.active
              ? CONSOLE_COPY.inboxStuckFollowupBadge
              : CONSOLE_COPY.inboxStuckBadge}
          </span>
        ) : null}
      </span>
      <span className="mt-1 line-clamp-2 block text-[11.5px] leading-4 text-[#334155]">{title}</span>
      <span className="mt-1.5 flex flex-wrap items-center gap-1 text-[10.5px] text-[#94a3b8]">
        <span>{item.gate_name}</span>
        <span aria-hidden="true">{"·"}</span>
        <span>{CONSOLE_COPY.inboxWaiting(formatDuration(waitSeconds(waitingSince)))}</span>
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

export function InboxView({ snapshot, onRefresh, onOpenRun, issueHref }: InboxViewProps) {
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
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
