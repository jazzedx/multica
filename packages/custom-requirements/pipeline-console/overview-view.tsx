import { useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCheck,
  Clock,
  LayoutDashboard,
  RefreshCw,
  Zap,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { CONSOLE_COPY } from "./copy";
import {
  evidenceSyncGap,
  filterRuns,
  formatDuration,
  formatPercent,
  formatRelative,
  passRateDistribution,
  runCounts,
  RUN_STATUS_LABEL,
  RUN_STATUS_TONE,
  type ConsoleSnapshot,
  type RunStatus,
  type RunSummary,
} from "./model";
import {
  buttonClass,
  cardLabelClass,
  headingClass,
  MonoTag,
  Panel,
  PanelHeader,
  subTextClass,
  TonePill,
  toneDotClass,
} from "./primitives";

const FILTERS: Array<{ key: RunStatus | "all"; label: string }> = [
  { key: "all", label: CONSOLE_COPY.filterAll },
  { key: "in_progress", label: CONSOLE_COPY.filterInProgress },
  { key: "waiting_confirmation", label: CONSOLE_COPY.filterWaiting },
  { key: "escalated", label: CONSOLE_COPY.filterEscalated },
  { key: "delivered", label: CONSOLE_COPY.filterDelivered },
  { key: "cancelled", label: CONSOLE_COPY.filterCancelled },
];

const STATION_DOT: Record<string, string> = {
  done: "bg-[#16a34a]",
  current: "bg-[#4f46e5]",
  wait: "bg-[#d97706]",
  fail: "bg-[#dc2626]",
  pending: "bg-[#e2e8f0]",
};

function MetricCard({
  label,
  value,
  unit,
  hint,
  icon,
  iconClass,
}: {
  label: string;
  value: string;
  unit?: string;
  hint: string;
  icon: ReactNode;
  iconClass: string;
}) {
  return (
    <Panel className="p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className={cardLabelClass}>{label}</div>
        <div className={cn("grid size-7 place-items-center rounded-lg", iconClass)}>{icon}</div>
      </div>
      <div className="mt-1 flex items-baseline gap-1 text-[22px] leading-7 font-bold tracking-[-0.2px] text-[#0f172a]">
        <span>{value}</span>
        {unit ? <span className="text-[12px] font-semibold text-[#64748b]">{unit}</span> : null}
      </div>
      <div className="mt-0.5 text-[11px] text-[#64748b]">{hint}</div>
    </Panel>
  );
}

function StationDots({ run }: { run: RunSummary }) {
  return (
    <div className="flex items-center gap-1" aria-hidden="true">
      {run.stations.map((station) => (
        <span
          key={station.status_key}
          className={cn("h-2 w-4 rounded-[3px]", STATION_DOT[station.state] ?? STATION_DOT.pending)}
        />
      ))}
    </div>
  );
}

function RunRow({
  snapshot,
  run,
  onOpen,
}: {
  snapshot: ConsoleSnapshot;
  run: RunSummary;
  onOpen: (id: string) => void;
}) {
  const currentStation =
    run.stations[Math.min(run.station_index, Math.max(0, run.stations.length - 1))];
  const tone = RUN_STATUS_TONE[run.status];
  const syncGap = evidenceSyncGap(snapshot, run);
  return (
    <button
      type="button"
      onClick={() => onOpen(run.id)}
      className="grid w-full grid-cols-1 items-center gap-3 border-b border-[#eef2f7] px-4 py-3 text-left transition-colors duration-150 last:border-b-0 hover:bg-[#f8fafc] focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none min-[1180px]:grid-cols-[minmax(0,1.5fr)_minmax(160px,1fr)_110px_100px_16px]"
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-[13px] font-semibold text-[#0f172a]">{run.title}</span>
          {run.retry_limit_exceeded ? (
            <span className="rounded-md border border-[#fecdca] bg-[#fef3f2] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#b42318]">
              {CONSOLE_COPY.retryChip(run.retry_count, 2)}
            </span>
          ) : null}
          {run.rework_count > 0 && !run.retry_limit_exceeded ? (
            <span className="rounded-md border border-[#fedf89] bg-[#fffaeb] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#b54708]">
              {CONSOLE_COPY.reworkChip(run.rework_count)}
            </span>
          ) : null}
          {syncGap ? (
            <span
              className="rounded-md border border-[#fedf89] bg-[#fffaeb] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#b54708]"
              title={CONSOLE_COPY.syncGapHint}
            >
              {CONSOLE_COPY.syncGapChip}
            </span>
          ) : null}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[#64748b]">
          <span className="font-mono text-[10.5px] text-[#475569]">{run.id}</span>
          {run.root_issue.identifier ? (
            <span className="rounded-md border border-[#e2e8f0] bg-[#f8fafc] px-1.5 font-mono text-[10px] text-[#475569]">
              {run.root_issue.identifier}
            </span>
          ) : null}
          <span aria-hidden="true" className="text-[#94a3b8]">{"·"}</span>
          <span>{run.repo || run.project || CONSOLE_COPY.uncertainty}</span>
          <span aria-hidden="true" className="text-[#94a3b8]">{"·"}</span>
          <span>{CONSOLE_COPY.initiatedBy(run.initiator)}</span>
        </div>
      </div>

      <div className="min-w-0">
        <StationDots run={run} />
        <div className="mt-1 truncate text-[11px] text-[#64748b]">
          {currentStation
            ? `${currentStation.name} · ${currentStation.gate} ${CONSOLE_COPY.gateStateLabels[currentStation.state] ?? ""}`
            : CONSOLE_COPY.uncertainty}
        </div>
      </div>

      <div>
        <TonePill tone={tone}>{RUN_STATUS_LABEL[run.status]}</TonePill>
      </div>

      <div className="text-right min-[1180px]:text-left">
        <div className="text-[12px] font-semibold text-[#334155]">
          {formatDuration(run.duration_seconds)}
        </div>
        <div className="text-[10.5px] text-[#94a3b8]">{formatRelative(run.updated_at)}</div>
      </div>

      <div className="hidden text-[#94a3b8] min-[1180px]:block" aria-hidden="true">
        {"›"}
      </div>
    </button>
  );
}

export function OverviewView({
  snapshot,
  refreshing,
  onRefresh,
  onOpenRun,
}: {
  snapshot: ConsoleSnapshot;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenRun: (runId: string) => void;
}) {
  const [filter, setFilter] = useState<RunStatus | "all">("all");
  const counts = useMemo(() => runCounts(snapshot.runs), [snapshot.runs]);
  const visibleRuns = useMemo(() => filterRuns(snapshot.runs, filter), [snapshot.runs, filter]);
  const distribution = useMemo(
    () => passRateDistribution(snapshot.metrics.pass_rate_7d),
    [snapshot.metrics.pass_rate_7d],
  );
  const passTotal =
    snapshot.metrics.pass_rate_7d.first_pass +
    snapshot.metrics.pass_rate_7d.rework_pass +
    snapshot.metrics.pass_rate_7d.manual +
    snapshot.metrics.pass_rate_7d.failed;
  const events = useMemo(() => snapshot.timeline.slice(0, 7), [snapshot.timeline]);

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className={headingClass}>{CONSOLE_COPY.overviewTitle}</h1>
          <p className={cn("mt-1 max-w-[720px]", subTextClass)}>{CONSOLE_COPY.overviewSubtitle}</p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className={cn(buttonClass.base, buttonClass.default)}
        >
          <RefreshCw
            className={cn("size-3.5", refreshing ? "animate-spin motion-reduce:animate-none" : "")}
            aria-hidden="true"
          />
          {refreshing ? CONSOLE_COPY.refreshing : CONSOLE_COPY.refreshReconcile}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 min-[1180px]:grid-cols-4">
        <MetricCard
          label={CONSOLE_COPY.metricActive}
          value={String(snapshot.metrics.active_runs)}
          hint={CONSOLE_COPY.metricActiveHint(snapshot.runs.length)}
          icon={<LayoutDashboard className="size-3.5 text-[#4f46e5]" aria-hidden="true" />}
          iconClass="bg-[#eef2ff]"
        />
        <MetricCard
          label={CONSOLE_COPY.metricWaiting}
          value={String(snapshot.metrics.waiting_confirmation)}
          hint={CONSOLE_COPY.metricWaitingHint(
            formatDuration(snapshot.metrics.avg_wait_seconds),
            snapshot.health.unresolved_escalations,
          )}
          icon={<Clock className="size-3.5 text-[#d97706]" aria-hidden="true" />}
          iconClass="bg-[#fef3c7]"
        />
        <MetricCard
          label={CONSOLE_COPY.metricDelivered}
          value={String(snapshot.metrics.delivered_this_week)}
          hint={CONSOLE_COPY.metricDeliveredHint(formatPercent(snapshot.metrics.auto_pass_rate))}
          icon={<CheckCheck className="size-3.5 text-[#16a34a]" aria-hidden="true" />}
          iconClass="bg-[#dcfce7]"
        />
        <MetricCard
          label={CONSOLE_COPY.metricDuration}
          value={formatDuration(snapshot.metrics.avg_delivery_seconds)}
          hint={CONSOLE_COPY.metricDurationHint(formatPercent(snapshot.metrics.rework_rate))}
          icon={<Zap className="size-3.5 text-[#7c3aed]" aria-hidden="true" />}
          iconClass="bg-[#ede9fe]"
        />
      </div>

      <div className="grid items-start gap-3.5 min-[1180px]:grid-cols-[minmax(0,1fr)_300px]">
        <Panel className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#eef2f7] px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-1 rounded-[9px] bg-[#f1f5f9] p-1" role="group" aria-label={CONSOLE_COPY.overviewTitle}>
              {FILTERS.map((item) => {
                const active = filter === item.key;
                const count = counts[item.key];
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFilter(item.key)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                      active
                        ? "bg-white text-[#0f172a] shadow-sm"
                        : "text-[#64748b] hover:text-[#0f172a]",
                    )}
                  >
                    {item.label}
                    <span
                      className={cn(
                        "rounded-full px-1 text-[10px] tabular-nums",
                        active ? "bg-[#eef2ff] text-[#4f46e5]" : "text-[#94a3b8]",
                      )}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
            <span className="text-[12px] text-[#94a3b8]">{CONSOLE_COPY.sortHint}</span>
          </div>
          {visibleRuns.length === 0 ? (
            <div className="px-4 py-12 text-center text-[12.5px] text-[#64748b]">
              {CONSOLE_COPY.emptyFiltered}
            </div>
          ) : (
            visibleRuns.map((run) => (
              <RunRow key={run.id} snapshot={snapshot} run={run} onOpen={onOpenRun} />
            ))
          )}
        </Panel>

        <div className="space-y-3.5">
          <Panel className="overflow-hidden">
            <PanelHeader title={CONSOLE_COPY.recentEvents} />
            {events.length === 0 ? (
              <div className="px-4 py-6 text-[12px] text-[#94a3b8]">{CONSOLE_COPY.noEvents}</div>
            ) : (
              <div className="divide-y divide-[#f1f5f9] px-4 py-1">
                {events.map((event) => (
                  <div key={event.id} className="flex gap-2.5 py-2.5">
                    <span
                      aria-hidden="true"
                      className={cn("mt-1.5 size-2 shrink-0 rounded-full", toneDotClass(event.tone))}
                    />
                    <div className="min-w-0">
                      <div className="text-[12px] leading-5 text-[#334155]">{event.title}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#94a3b8]">
                        <span>{formatRelative(event.at)}</span>
                        {event.node_id ? <MonoTag>{event.node_id.slice(0, 8)}</MonoTag> : null}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <Panel className="p-3.5">
            <div className="flex items-center justify-between text-[11.5px] text-[#64748b]">
              <span>{CONSOLE_COPY.passRate7d}</span>
              <span className="font-semibold text-[#0f172a]">
                {formatPercent(snapshot.metrics.auto_pass_rate)}
              </span>
            </div>
            {passTotal === 0 ? (
              <div className="mt-2 text-[11px] text-[#94a3b8]">{CONSOLE_COPY.passRateEmpty}</div>
            ) : (
              <>
                <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-[#eef2f7]">
                  <span style={{ width: `${distribution.firstPass}%` }} className="bg-[#16a34a]" />
                  <span style={{ width: `${distribution.reworkPass}%` }} className="bg-[#4f46e5]" />
                  <span style={{ width: `${distribution.manual}%` }} className="bg-[#d97706]" />
                  <span style={{ width: `${distribution.failed}%` }} className="bg-[#dc2626]" />
                </div>
                <div className="mt-2 grid grid-cols-2 gap-1 text-[10.5px] text-[#64748b]">
                  <span>{`${CONSOLE_COPY.passRateFirst} ${snapshot.metrics.pass_rate_7d.first_pass}`}</span>
                  <span>{`${CONSOLE_COPY.passRateRework} ${snapshot.metrics.pass_rate_7d.rework_pass}`}</span>
                  <span>{`${CONSOLE_COPY.passRateManual} ${snapshot.metrics.pass_rate_7d.manual}`}</span>
                  <span>{`${CONSOLE_COPY.passRateFailed} ${snapshot.metrics.pass_rate_7d.failed}`}</span>
                </div>
              </>
            )}
          </Panel>

          <Panel className="space-y-2 p-3.5">
            <div className="text-[12px] font-bold text-[#0f172a]">{CONSOLE_COPY.healthTitle}</div>
            <HealthRow label={CONSOLE_COPY.sidebarBranch} value={snapshot.source.state_branch} mono />
            <HealthRow label={CONSOLE_COPY.healthRevision} value={snapshot.source.revision_short || CONSOLE_COPY.uncertainty} mono />
            <HealthRow
              label={CONSOLE_COPY.healthBranchUpdated}
              value={formatRelative(snapshot.source.state_branch_updated_at)}
            />
            <HealthRow label={CONSOLE_COPY.sidebarSync} value={formatRelative(snapshot.health.last_sync_at)} />
            <HealthRow
              label={CONSOLE_COPY.sidebarLoop}
              value={snapshot.health.control_loop_label || CONSOLE_COPY.uncertainty}
            />
            <HealthRow
              label={CONSOLE_COPY.healthHashChain}
              value={CONSOLE_COPY.hashChainValue(
                snapshot.health.hash_chain_ok,
                snapshot.health.hash_chain_verified,
                snapshot.health.hash_chain_total,
              )}
              tone={snapshot.health.hash_chain_ok ? "green" : "red"}
            />
            <HealthRow label={CONSOLE_COPY.healthDrift} value={String(snapshot.health.drift_count)} />
            {!snapshot.health.hash_chain_ok ? (
              <div className="flex items-center gap-1.5 rounded-lg bg-[#fee2e2] px-2 py-1.5 text-[11px] text-[#991b1b]">
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                {CONSOLE_COPY.hashChainBroken}
              </div>
            ) : null}
          </Panel>
        </div>
      </div>
    </div>
  );
}

function HealthRow({
  label,
  value,
  mono,
  tone,
}: {
  label: string;
  value: string;
  mono?: boolean;
  tone?: "green" | "red";
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-[11.5px]">
      <span className="text-[#64748b]">{label}</span>
      <span
        className={cn(
          "truncate text-right text-[#334155]",
          mono ? "font-mono text-[11px]" : "",
          tone === "green" ? "font-semibold text-[#16a34a]" : "",
          tone === "red" ? "font-semibold text-[#dc2626]" : "",
        )}
      >
        {value}
      </span>
    </div>
  );
}
