import { useMemo, useState } from "react";
import { api } from "@multica/core/api";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Inbox,
  ShieldCheck,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { CONSOLE_COPY } from "./copy";
import {
  formatClock,
  formatDuration,
  formatRelative,
  type ConsoleSnapshot,
  type DecisionRecord,
  type InboxEscalation,
  type InboxSignoff,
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

type InboxFilter = "all" | "signoff" | "escalation";

const DECISION_ENDPOINT = "/pipeline-console/decision";

function stationName(snapshot: ConsoleSnapshot, statusKey: string | null): string {
  if (!statusKey) return "—";
  return snapshot.workflow.stations.find((station) => station.status_key === statusKey)?.name ?? statusKey;
}

function waitSeconds(since: string): number | null {
  const started = Date.parse(since);
  if (!Number.isFinite(started)) return null;
  return Math.max(0, Math.round((Date.now() - started) / 1000));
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

function ConfirmPanel({
  text,
  disabled,
  onConfirm,
  onCancel,
}: {
  text: string;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="mt-2 rounded-lg border border-[#f7c77a] bg-[#fffaeb] p-2.5" role="group" aria-label={CONSOLE_COPY.inboxConfirmTitle}>
      <div className="text-[11px] font-bold tracking-[0.4px] text-[#b54708]">{CONSOLE_COPY.inboxConfirmTitle}</div>
      <p className="mt-1 text-[11.5px] leading-5 text-[#475569]">{text}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={onConfirm}
          className={cn(buttonClass.base, buttonClass.primary, buttonClass.small)}
        >
          {disabled ? CONSOLE_COPY.inboxSubmitting : CONSOLE_COPY.inboxConfirmYes}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onCancel}
          className={cn(buttonClass.base, buttonClass.default, buttonClass.small)}
        >
          {CONSOLE_COPY.inboxConfirmNo}
        </button>
      </div>
    </div>
  );
}

function SignoffCard({
  item,
  snapshot,
  onDone,
}: {
  item: InboxSignoff;
  snapshot: ConsoleSnapshot;
  onDone: (message: string) => void;
}) {
  const runId = item.run_id || snapshot.runs[0]?.id || "";
  const run = snapshot.runs.find((candidate) => candidate.id === runId) ?? snapshot.runs[0];
  const defaultActor = run?.initiator && run.initiator !== "—" ? run.initiator : "";
  const [actor, setActor] = useState(defaultActor);
  const [comment, setComment] = useState("");
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [checked, setChecked] = useState<boolean[]>(() => item.conditions.map((condition) => condition.checked));
  const [pendingChoice, setPendingChoice] = useState<"approve" | "reject" | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allChecked = item.conditions.length === 0 || checked.every(Boolean);
  const targetStatus = pendingChoice === "approve" ? item.next_status_key : item.back_status_key;
  const targetName = autoAdvance ? stationName(snapshot, targetStatus) : null;
  const canSubmit = actor.trim().length > 0 && !submitting && (pendingChoice === "reject" || allChecked);

  const submit = async () => {
    if (!pendingChoice || !canSubmit) return;
    setSubmitting(true);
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
      choice: pendingChoice,
      actor: actor.trim(),
      comment,
      auto_advance: autoAdvance,
      conditions: item.conditions.map((condition, index) => ({
        label: condition.label,
        checked: checked[index] ?? false,
      })),
      evidence_path: item.evidence_path,
      gate_hash: item.gate_hash,
    };
    try {
      await postDecision(payload);
      setPendingChoice(null);
      onDone(`${CONSOLE_COPY.inboxSubmitted} · ${item.node_identifier} · ${pendingChoice === "approve" ? "通过签认" : "退回修改"}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "决策写回失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Panel className="overflow-hidden" as="section">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#eef2f7] px-4 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <TonePill tone="amber">{CONSOLE_COPY.inboxSignoffBadge}</TonePill>
          <span className="rounded-md border border-[#fedf89] bg-[#fffaeb] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#b54708]">
            {item.gate_name}
          </span>
          <span className="text-[11.5px] font-semibold text-[#334155]">{item.issue_identifier}</span>
          <MonoTag>{runId}</MonoTag>
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] text-[#64748b]">
          <Clock className="size-3" aria-hidden="true" />
          {CONSOLE_COPY.inboxWaiting(formatDuration(waitSeconds(item.waiting_since)))}
        </span>
      </div>
      <div className="space-y-3 px-4 py-3.5">
        <div>
          <h3 className="text-[14px] font-bold text-[#0f172a]">
            {`${item.node_identifier} ${item.node_title}`}
          </h3>
          <p className="mt-1 text-[11.5px] leading-5 text-[#64748b]">
            {`门禁 ${item.gate_name} 等待人工签认；当前状态 ${item.status_key}`}
            {item.next_status_key ? ` → ${item.next_status_key}（${stationName(snapshot, item.next_status_key)}）` : ""}
            {item.back_status_key ? `；退回 → ${item.back_status_key}（${stationName(snapshot, item.back_status_key)}）` : ""}
            {"。"}
          </p>
        </div>

        <div>
          <div className="text-[11px] font-bold text-[#475569]">{CONSOLE_COPY.inboxConditionsTitle}</div>
          <div className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
            {item.conditions.map((condition, index) => (
              <label
                key={`${condition.id}-${index}`}
                className="flex cursor-pointer items-start gap-2 rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-1.5"
              >
                <input
                  type="checkbox"
                  checked={checked[index] ?? false}
                  disabled={submitting}
                  onChange={(event) => {
                    const next = [...checked];
                    next[index] = event.target.checked;
                    setChecked(next);
                  }}
                  className="mt-0.5 size-3.5 accent-[#4f46e5]"
                />
                <span className="min-w-0">
                  <span className="block text-[11.5px] font-semibold text-[#334155]">{condition.label}</span>
                  <span className="mt-0.5 block break-words text-[10.5px] leading-4 text-[#94a3b8]">{condition.detail || "—"}</span>
                </span>
              </label>
            ))}
            {item.conditions.length === 0 ? (
              <div className="text-[11px] text-[#94a3b8]">{CONSOLE_COPY.inboxNoConditions}</div>
            ) : null}
          </div>
        </div>

        {item.changed_files.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-2 text-[11px] text-[#64748b]">
            <span className="font-semibold text-[#475569]">{CONSOLE_COPY.inboxChangedFiles}</span>
            {item.changed_files.slice(0, 6).map((file) => (
              <MonoTag key={file.path}>{file.path}</MonoTag>
            ))}
            {item.changed_files.length > 6 ? <span>{`+${item.changed_files.length - 6}`}</span> : null}
          </div>
        ) : null}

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
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11.5px] text-[#b42318]">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="break-words">{error}</span>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <ActorInput value={actor} onChange={setActor} disabled={submitting} />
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
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={submitting || !actor.trim()}
              onClick={() => {
                setPendingChoice("reject");
                setError(null);
              }}
              className={cn(buttonClass.base, buttonClass.default)}
            >
              {CONSOLE_COPY.inboxReject}
            </button>
            <button
              type="button"
              disabled={submitting || !actor.trim() || !allChecked}
              onClick={() => {
                setPendingChoice("approve");
                setError(null);
              }}
              className={cn(buttonClass.base, buttonClass.primary)}
            >
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              {CONSOLE_COPY.inboxApprove}
            </button>
          </div>
        </div>

        {pendingChoice ? (
          <ConfirmPanel
            text={CONSOLE_COPY.inboxConfirmSignoff(
              pendingChoice === "approve" ? "通过签认" : "退回修改",
              autoAdvance ? targetName : null,
              snapshot.source.state_branch,
            )}
            disabled={submitting || !canSubmit}
            onConfirm={() => void submit()}
            onCancel={() => setPendingChoice(null)}
          />
        ) : null}
      </div>
    </Panel>
  );
}

const ESCALATION_OPTIONS: Array<{ choice: DecisionChoice; letter: string; label: string; desc: string }> = [
  { choice: "retry_extra", letter: "A", label: CONSOLE_COPY.inboxEscOptionARetryLabel, desc: CONSOLE_COPY.inboxEscOptionARetryDesc },
  { choice: "adjust_acceptance", letter: "B", label: CONSOLE_COPY.inboxEscOptionBAdjustLabel, desc: CONSOLE_COPY.inboxEscOptionBAdjustDesc },
  { choice: "manual_takeover", letter: "C", label: CONSOLE_COPY.inboxEscOptionCManualLabel, desc: CONSOLE_COPY.inboxEscOptionCManualDesc },
  { choice: "terminate", letter: "D", label: CONSOLE_COPY.inboxEscOptionDTerminateLabel, desc: CONSOLE_COPY.inboxEscOptionDTerminateDesc },
];

function EscalationCard({
  item,
  snapshot,
  onDone,
}: {
  item: InboxEscalation;
  snapshot: ConsoleSnapshot;
  onDone: (message: string) => void;
}) {
  const runId = item.run_id || snapshot.runs[0]?.id || "";
  const run = snapshot.runs.find((candidate) => candidate.id === runId) ?? snapshot.runs[0];
  const defaultActor = run?.initiator && run.initiator !== "—" ? run.initiator : "";
  const [actor, setActor] = useState(defaultActor);
  const [comment, setComment] = useState("");
  const [choice, setChoice] = useState<DecisionChoice | null>(null);
  const [confirming, setConfirming] = useState(false);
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
      setConfirming(false);
      onDone(`${CONSOLE_COPY.inboxSubmitted} · ${item.node_identifier} · ${selectedOption?.label ?? choice}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "决策写回失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Panel className="overflow-hidden" as="section">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#eef2f7] px-4 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <TonePill tone="red">{CONSOLE_COPY.inboxEscalationBadge}</TonePill>
          <span className="rounded-md border border-[#fecdca] bg-[#fef3f2] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#b42318]">
            {item.gate_name}
          </span>
          <span className="text-[11.5px] font-semibold text-[#334155]">{item.issue_identifier}</span>
          <MonoTag>{runId}</MonoTag>
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] text-[#64748b]">
          <Clock className="size-3" aria-hidden="true" />
          {CONSOLE_COPY.inboxWaiting(formatDuration(waitSeconds(item.waiting_since)))}
        </span>
      </div>
      <div className="space-y-3 px-4 py-3.5">
        <div>
          <h3 className="text-[14px] font-bold text-[#0f172a]">
            {`${item.node_identifier}「${item.node_title}」${item.attempts.length} 次尝试未通过，需要人工决策`}
          </h3>
          <p className="mt-1 text-[11.5px] leading-5 text-[#64748b]">{CONSOLE_COPY.inboxEscalationDesc}</p>
        </div>

        <div className="rounded-lg border border-[#fecdca] bg-[#fef3f2] px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#b42318]">
            <AlertTriangle className="size-3.5" aria-hidden="true" />
            {CONSOLE_COPY.inboxReasonTitle}
          </div>
          <p className="mt-1 break-words text-[11.5px] leading-5 text-[#7a271a]">{item.reason}</p>
        </div>

        {item.attempts.length > 0 ? (
          <div className="space-y-1.5">
            <div className="text-[11px] font-bold text-[#475569]">{CONSOLE_COPY.inboxAttemptsTitle}</div>
            {item.attempts.map((attempt) => (
              <div
                key={attempt.attempt}
                className="grid grid-cols-1 gap-1 rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-1.5 text-[11px] sm:grid-cols-[54px_minmax(0,1fr)_auto]"
              >
                <span className="text-[#64748b]">{`尝试 ${attempt.attempt}`}</span>
                <span className="min-w-0 break-words text-[#334155]">
                  {attempt.reason || "见门禁报告"}
                  <span className="ml-1 font-mono text-[10px] text-[#94a3b8]">
                    {attempt.evidence_path ? `${attempt.evidence_path.split("/").pop() ?? ""}` : ""}
                  </span>
                </span>
                <TonePill tone={attempt.verdict === "pass" ? "green" : "red"} className="justify-self-start px-2 text-[10px] sm:justify-self-end">
                  {attempt.verdict === "pass" ? "通过" : "未通过"}
                </TonePill>
              </div>
            ))}
          </div>
        ) : null}

        <fieldset>
          <legend className="text-[11px] font-bold text-[#475569]">{CONSOLE_COPY.inboxOptionsTitle}</legend>
          <div className="mt-1.5 grid gap-1.5">
            {ESCALATION_OPTIONS.map((option) => {
              const active = choice === option.choice;
              return (
                <label
                  key={option.choice}
                  className={cn(
                    "flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2",
                    active ? "border-[#818cf8] bg-[#f7f8ff]" : "border-[#eef2f7] bg-[#fbfcfe] hover:border-[#e2e8f0]",
                  )}
                >
                  <input
                    type="radio"
                    name={`escalation-${item.id}`}
                    checked={active}
                    disabled={submitting}
                    onChange={() => {
                      setChoice(option.choice);
                      setConfirming(false);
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

        <div className="rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-2.5 py-2 text-[10.5px] leading-4 text-[#64748b]">
          {CONSOLE_COPY.inboxEscOptionNote}
        </div>

        <textarea
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          disabled={submitting}
          rows={2}
          placeholder={CONSOLE_COPY.inboxCommentPlaceholderEscalation}
          aria-label="决策说明"
          className="w-full resize-y rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-[12px] text-[#0f172a] outline-none placeholder:text-[#94a3b8] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60"
        />

        {error ? (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-2.5 py-2 text-[11.5px] text-[#b42318]">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="break-words">{error}</span>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <ActorInput value={actor} onChange={setActor} disabled={submitting} />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setChoice(null);
                setConfirming(false);
                setComment("");
              }}
              className={cn(buttonClass.base, buttonClass.default)}
            >
              {CONSOLE_COPY.inboxCancel}
            </button>
            <button
              type="button"
              disabled={submitting || !choice || !actor.trim()}
              onClick={() => setConfirming(true)}
              className={cn(buttonClass.base, buttonClass.primary)}
            >
              {CONSOLE_COPY.inboxSubmitDecision}
            </button>
          </div>
        </div>

        {confirming && selectedOption ? (
          <ConfirmPanel
            text={CONSOLE_COPY.inboxConfirmEscalation(selectedOption.label, snapshot.source.state_branch)}
            disabled={submitting}
            onConfirm={() => void submit()}
            onCancel={() => setConfirming(false)}
          />
        ) : null}
      </div>
    </Panel>
  );
}

function RecentDecisionRow({ decision }: { decision: DecisionRecord }) {
  const tone =
    decision.kind === "signoff"
      ? decision.choice === "approve"
        ? "green"
        : "red"
      : "amber";
  return (
    <div className="flex items-start gap-2 border-b border-[#f1f5f9] py-2 last:border-b-0">
      <TonePill tone={tone} className="mt-0.5 px-1.5 text-[10px]">
        {decision.choice_label || decision.choice}
      </TonePill>
      <div className="min-w-0">
        <div className="truncate text-[11.5px] font-semibold text-[#334155]">
          {`${decision.gate_name} · ${decision.node_identifier}`}
        </div>
        <div className="mt-0.5 text-[10.5px] text-[#94a3b8]">
          {`${decision.actor} · ${formatClock(decision.at)} · ${decision.run_id}`}
          {decision.status_to ? ` · → ${decision.status_to}` : ""}
        </div>
      </div>
    </div>
  );
}

export function InboxView({
  snapshot,
  onRefresh,
}: {
  snapshot: ConsoleSnapshot;
  onRefresh: () => void;
}) {
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [notice, setNotice] = useState("");
  const signoffs = snapshot.inbox.waiting_signoffs;
  const escalations = snapshot.inbox.escalations;
  const showSignoff = filter === "all" || filter === "signoff";
  const showEscalation = filter === "all" || filter === "escalation";
  const waitMetric = useMemo(() => {
    const starts = [...signoffs, ...escalations]
      .map((item) => Date.parse(item.waiting_since))
      .filter((value) => Number.isFinite(value));
    const longest = starts.length > 0 ? Math.max(...starts.map((start) => Math.max(0, Math.round((Date.now() - start) / 1000)))) : null;
    return {
      total: signoffs.length + escalations.length,
      longest,
      avg: snapshot.metrics.avg_wait_seconds,
    };
  }, [signoffs, escalations, snapshot.metrics.avg_wait_seconds]);

  const handleDone = (message: string) => {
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
              { key: "all", label: CONSOLE_COPY.inboxFilterAll, count: signoffs.length + escalations.length },
              { key: "signoff", label: CONSOLE_COPY.inboxFilterSignoff, count: signoffs.length },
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
        <div className="space-y-3.5">
          {showSignoff ? (
            signoffs.length > 0 ? (
              signoffs.map((item) => (
                <SignoffCard key={item.id} item={item} snapshot={snapshot} onDone={handleDone} />
              ))
            ) : (
              <Panel className="px-4 py-8 text-center">
                <Inbox className="mx-auto size-5 text-[#cbd5e1]" aria-hidden="true" />
                <div className="mt-2 text-[12.5px] font-bold text-[#0f172a]">{CONSOLE_COPY.inboxSignoffEmptyTitle}</div>
                <p className="mt-1 text-[11.5px] text-[#64748b]">{CONSOLE_COPY.inboxSignoffEmptyHint}</p>
              </Panel>
            )
          ) : null}

          {showEscalation ? (
            escalations.length > 0 ? (
              escalations.map((item) => (
                <EscalationCard key={item.id} item={item} snapshot={snapshot} onDone={handleDone} />
              ))
            ) : (
              <Panel className="px-4 py-8 text-center">
                <ShieldCheck className="mx-auto size-5 text-[#cbd5e1]" aria-hidden="true" />
                <div className="mt-2 text-[12.5px] font-bold text-[#0f172a]">{CONSOLE_COPY.inboxEscalationEmptyTitle}</div>
                <p className="mt-1 text-[11.5px] text-[#64748b]">{CONSOLE_COPY.inboxEscalationEmptyHint}</p>
              </Panel>
            )
          ) : null}
        </div>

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
                  <RecentDecisionRow key={decision.id} decision={decision} />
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
            <p className="mt-2 text-[10px] text-[#94a3b8]">{`状态分支更新于 ${formatRelative(snapshot.health.last_sync_at)}`}</p>
          </Panel>
        </div>
      </div>
    </div>
  );
}
