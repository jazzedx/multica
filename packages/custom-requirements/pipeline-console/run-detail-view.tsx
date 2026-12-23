import { useEffect, useMemo, useState } from "react";
import { prefersReducedMotion } from "@multica/core/appearance";
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Check,
  Clock,
  GitMerge,
  RefreshCw,
  X,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { CONSOLE_COPY } from "./copy";
import { layoutDag } from "./dag-layout";
import { EscalationDecisionSection, SignoffDetail, type InboxIssueLink, type SignoffResult } from "./inbox-view";
import {
  formatClock,
  formatDuration,
  formatRelative,
  NODE_STATUS_LABEL,
  NODE_STATUS_TONE,
  nodeDisplayKey,
  RUN_STATUS_LABEL,
  RUN_STATUS_TONE,
  runDisplayKey,
  shortHash,
  type ConsoleNode,
  type ConsoleSnapshot,
  type ConsoleTimelineItem,
  type InboxSignoff,
  type RunSummary,
  type RunTab,
  type Tone,
  type WorkPackage,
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

const STEPPER_STATE_CLASS: Record<string, string> = {
  done: "border-[#8fd9b2] bg-[#f6fdf9]",
  current: "border-[#818cf8] bg-[#f7f8ff]",
  wait: "border-[#f7c77a] bg-[#fffcf5]",
  fail: "border-[#f7c77a] bg-[#fffcf5]",
  pending: "border-[#e2e8f0] bg-white",
};

const STEPPER_ICON_CLASS: Record<string, string> = {
  done: "bg-[#16a34a] text-white",
  current: "bg-[#4f46e5] text-white",
  wait: "bg-[#d97706] text-white",
  fail: "bg-[#dc2626] text-white",
  pending: "bg-[#f1f5f9] text-[#64748b]",
};

function nodeCardClass(node: ConsoleNode, selected: boolean): string {
  const base =
    "absolute flex flex-col justify-between rounded-[10px] border px-2.5 py-2 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none";
  const status =
    node.status === "passed"
      ? "border-[#8fd9b2] bg-[#f6fdf9] text-[#067647]"
      : node.status === "running"
        ? "border-[#818cf8] bg-[#f7f8ff] text-[#3730a3]"
        : node.status === "failed"
          ? "border-[#fecdca] bg-[#fef3f2] text-[#b42318]"
          : node.status === "blocked"
            ? "border-[#f7c77a] bg-[#fffcf5] text-[#b54708]"
            : node.status === "cancelled"
              ? "border-[#e2e8f0] bg-[#f8fafc] text-[#94a3b8]"
              : "border-dashed border-[#d0d5dd] bg-white text-[#667085]";
  return cn(base, status, selected ? "ring-2 ring-[#4f46e5] ring-offset-2" : "");
}

function Chevron() {
  return <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />;
}

function Stepper({
  run,
  snapshot,
}: {
  run: RunSummary;
  snapshot: ConsoleSnapshot;
}) {
  const manualStationKeys = new Set(
    snapshot.workflow.stations.filter((station) => station.manual_gate).map((station) => station.status_key),
  );
  return (
    <Panel className="p-2">
      <div
        role="list"
        aria-label={CONSOLE_COPY.stepperLabel}
        className="flex items-stretch gap-1 overflow-x-auto"
      >
        {run.stations.map((station, index) => {
          const stateClass = STEPPER_STATE_CLASS[station.state] ?? STEPPER_STATE_CLASS.pending;
          const iconClass = STEPPER_ICON_CLASS[station.state] ?? STEPPER_ICON_CLASS.pending;
          const isManual = manualStationKeys.has(station.status_key);
          return (
            <div
              key={station.status_key}
              role="listitem"
              data-station-state={station.state}
              title={isManual ? CONSOLE_COPY.manualReviewStepperTitle : undefined}
              className="flex min-w-[128px] flex-1"
            >
              <div
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg border px-2.5 py-2",
                  stateClass,
                )}
              >
                <span
                  className={cn(
                    "grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-bold",
                    iconClass,
                  )}
                  aria-hidden="true"
                >
                  {station.state === "done" ? (
                    <Check className="size-3.5" />
                  ) : station.state === "fail" ? (
                    <X className="size-3.5" />
                  ) : (
                    String(index + 1)
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <span className="truncate text-[12px] font-semibold text-[#0f172a]">
                      {station.name}
                    </span>
                    {isManual ? (
                      <span className="shrink-0 rounded bg-white/70 px-1 text-[9px] font-semibold text-[#b54708]">
                        {CONSOLE_COPY.manualReviewMarker}
                      </span>
                    ) : null}
                  </div>
                  <div className="truncate text-[10.5px] text-[#64748b]">
                    {`${station.gate} ${CONSOLE_COPY.gateStateLabels[station.state] ?? station.detail}`}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

function DagCanvas({
  snapshot,
  run,
  selectedNodeId,
  onSelectNode,
}: {
  snapshot: ConsoleSnapshot;
  run: RunSummary;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
}) {
  const runNodes = useMemo(
    () => snapshot.nodes.filter((node) => run.node_ids.includes(node.id)),
    [snapshot.nodes, run.node_ids],
  );
  const runEdges = useMemo(() => {
    const ids = new Set(run.node_ids);
    return snapshot.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
  }, [snapshot.edges, run.node_ids]);
  const layout = useMemo(() => layoutDag(runNodes, runEdges), [runNodes, runEdges]);

  return (
    <div className="overflow-x-auto p-3">
      <div
        className="relative"
        style={{ width: `${layout.width}px`, height: `${layout.height}px`, minWidth: "100%" }}
      >
        <svg
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          className="absolute top-0 left-0 overflow-visible"
          aria-hidden="true"
        >
          {layout.edges.map((edge) => {
            const stroke =
              edge.kind === "rework"
                ? "#f59e0b"
                : edge.state === "done"
                  ? "#8fd9b2"
                  : edge.state === "active"
                    ? "#4f46e5"
                    : "#cbd5e1";
            return (
              <path
                key={edge.id}
                d={edge.path}
                fill="none"
                stroke={stroke}
                strokeWidth={edge.kind === "rework" || edge.state === "active" ? 2 : 1.6}
                strokeDasharray={
                  edge.kind === "rework"
                    ? "6 4"
                    : edge.state === "pending"
                      ? "4 4"
                      : edge.state === "active"
                        ? "6 4"
                        : undefined
                }
                className={
                  edge.state === "active" ? "animate-pulse motion-reduce:animate-none" : undefined
                }
              />
            );
          })}
        </svg>
        {layout.nodes.map((positioned) => {
          const node = runNodes.find((candidate) => candidate.id === positioned.id);
          if (!node) return null;
          const fixSource = node.fix_of
            ? runNodes.find((candidate) => candidate.id === node.fix_of)
            : null;
          const fixLabel = node.fix_of
            ? fixSource
              ? nodeDisplayKey(fixSource)
              : shortHash(node.fix_of, 8)
            : "";
          return (
            <button
              key={node.id}
              type="button"
              data-node-id={node.id}
              aria-pressed={selectedNodeId === node.id}
              onClick={() => onSelectNode(node.id)}
              style={{
                left: `${positioned.x}px`,
                top: `${positioned.y}px`,
                width: `${positioned.width}px`,
                height: `${positioned.height}px`,
              }}
              className={nodeCardClass(node, selectedNodeId === node.id)}
            >
              <span className="flex items-center justify-between gap-1">
                <span className="min-w-0 truncate font-mono text-[10px] opacity-80">
                  {nodeDisplayKey(node)}
                </span>
                <span className="shrink-0 rounded-full bg-white/70 px-1.5 text-[10px] font-semibold whitespace-nowrap">
                  {node.status_label || NODE_STATUS_LABEL[node.status]}
                </span>
              </span>
              <span className="line-clamp-2 text-[11.5px] leading-4 font-semibold text-[#0f172a]">
                {node.title}
              </span>
              <span className="truncate text-[10px] opacity-75">
                {node.kind === "fix"
                  ? `${CONSOLE_COPY.nodeKindFix(fixLabel)} · ${node.station_name}`
                  : node.station_name}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AcceptanceRefs({ refs }: { refs: string[] }) {
  const [expanded, setExpanded] = useState(false);
  if (refs.length === 0) {
    return <div className="mt-1 text-[11px] text-[#94a3b8]">{CONSOLE_COPY.acceptanceEmpty}</div>;
  }
  const visible = expanded ? refs : refs.slice(0, 4);
  return (
    <>
      <ul className="mt-1.5 space-y-1">
        {visible.map((ref) => (
          <li
            key={ref}
            className="flex items-start gap-1.5 rounded-md bg-[#f8fafc] px-2 py-1 text-[11px] text-[#334155]"
          >
            <span className="mt-1.5 size-1 shrink-0 rounded-full bg-[#4f46e5]" aria-hidden="true" />
            <span className="font-mono break-words">{ref}</span>
          </li>
        ))}
      </ul>
      {refs.length > 4 ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="mt-1.5 text-[10.5px] font-semibold text-[#4f46e5] hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        >
          {expanded ? CONSOLE_COPY.acceptanceCollapse : CONSOLE_COPY.acceptanceExpandMore(refs.length - 4)}
        </button>
      ) : null}
    </>
  );
}

function WorkPackagePanel({ workPackage }: { workPackage: WorkPackage }) {
  const signoffStatusLabel =
    workPackage.signoff_status === "signed"
      ? "已签认"
      : workPackage.signoff_status === "pending"
        ? "待签认"
        : workPackage.signoff_status === "not_required"
          ? "无需人工签认"
          : "签认状态待确认";
  return (
    <section
      data-work-package="true"
      className="space-y-2.5 rounded-lg border border-[#e0e7ff] bg-[#f7f8ff] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[12px] font-bold text-[#0f172a]">{CONSOLE_COPY.workPackageTitle}</div>
        <span className="text-[10px] text-[#64748b]">{CONSOLE_COPY.workPackageSource(workPackage.goal_source)}</span>
      </div>

      <div>
        <div className="text-[10.5px] font-semibold text-[#475569]">{CONSOLE_COPY.workPackageGoal}</div>
        <div className="mt-1 text-[11.5px] leading-4 text-[#334155]">{workPackage.goal}</div>
        {workPackage.acceptance.length > 0 ? (
          <ul className="mt-1 space-y-1">
            {workPackage.acceptance.map((item) => (
              <li key={item} className="rounded bg-white px-2 py-0.5 font-mono text-[10.5px] text-[#334155]">
                {item}
              </li>
            ))}
          </ul>
        ) : (
          <div className="mt-1 text-[10.5px] text-[#94a3b8]">{CONSOLE_COPY.workPackageAcceptanceEmpty}</div>
        )}
      </div>

      <div>
        <div className="text-[10.5px] font-semibold text-[#475569]">{CONSOLE_COPY.workPackageUpstream}</div>
        {workPackage.upstream.length === 0 ? (
          <div className="mt-1 text-[10.5px] text-[#94a3b8]">{CONSOLE_COPY.workPackageUpstreamEmpty}</div>
        ) : (
          <ul className="mt-1 space-y-1.5">
            {workPackage.upstream.map((dep) => (
              <li key={dep.node_id} className="rounded-md border border-[#eef2f7] bg-white px-2 py-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <MonoTag>{dep.identifier}</MonoTag>
                  <span className="text-[11px] font-semibold text-[#334155]">{dep.title}</span>
                  <span className="text-[10px] text-[#64748b]">{dep.status_label}</span>
                </div>
                {dep.evidence_summary.length > 0 ? (
                  <div className="mt-1 space-y-0.5 text-[10.5px] text-[#475569]">
                    {dep.evidence_summary.map((summary, index) => (
                      <div key={`${dep.node_id}-${index}`} className="break-words">{summary}</div>
                    ))}
                  </div>
                ) : (
                  <div className="mt-1 text-[10.5px] text-[#94a3b8]">{CONSOLE_COPY.workPackageUpstreamEvidenceEmpty}</div>
                )}
                {dep.contract_refs.length > 0 ? (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {dep.contract_refs.map((ref) => (
                      <MonoTag key={ref}>{ref}</MonoTag>
                    ))}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <div className="text-[10.5px] font-semibold text-[#475569]">{CONSOLE_COPY.workPackageOutput}</div>
        {workPackage.output_requirements.length === 0 ? (
          <div className="mt-1 text-[10.5px] text-[#94a3b8]">{CONSOLE_COPY.workPackageOutputEmpty}</div>
        ) : (
          <ul className="mt-1 space-y-1.5">
            {workPackage.output_requirements.map((requirement) => (
              <li key={requirement.type} className="rounded-md border border-[#eef2f7] bg-white px-2 py-1.5">
                <div className="text-[11px] font-semibold text-[#334155]">
                  {`${requirement.label} (${requirement.type})`}
                </div>
                {requirement.fields.length > 0 ? (
                  <div className="mt-0.5 font-mono text-[10px] break-words text-[#475569]">
                    {requirement.fields.join("、")}
                  </div>
                ) : null}
                <div className="mt-0.5 text-[10px] text-[#64748b]">{requirement.format}</div>
              </li>
            ))}
          </ul>
        )}
        {workPackage.evidence_format ? (
          <div className="mt-1 rounded-md bg-white px-2 py-1 text-[10.5px] leading-4 text-[#475569]">
            {workPackage.evidence_format}
          </div>
        ) : null}
      </div>

      <div className="grid gap-2 min-[1180px]:grid-cols-2">
        <div>
          <div className="text-[10.5px] font-semibold text-[#475569]">{CONSOLE_COPY.workPackageRepoBranch}</div>
          <div className="mt-1 flex flex-wrap gap-1">
            <MonoTag>{workPackage.repo || "—"}</MonoTag>
            <MonoTag className="border-[#c7d2fe] bg-[#eef2ff] text-[#4f46e5]">{workPackage.branch || "—"}</MonoTag>
          </div>
        </div>
        <div>
          <div className="text-[10.5px] font-semibold text-[#475569]">{CONSOLE_COPY.workPackageAllowlist}</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {workPackage.path_allowlist.length > 0 ? (
              workPackage.path_allowlist.map((item) => <MonoTag key={item}>{item}</MonoTag>)
            ) : (
              <span className="text-[10.5px] text-[#b42318]">{CONSOLE_COPY.workPackageAllowlistUnavailable}</span>
            )}
          </div>
          <div className="mt-0.5 text-[10px] text-[#64748b]">{workPackage.path_allowlist_note}</div>
        </div>
      </div>

      <div>
        <div className="text-[10.5px] font-semibold text-[#475569]">{CONSOLE_COPY.workPackageActions}</div>
        <ol className="mt-1 space-y-1">
          {workPackage.next_actions.map((action, index) => (
            <li key={`${action.label}-${index}`} className="rounded-md bg-white px-2 py-1.5">
              <div className="text-[11px] font-semibold text-[#334155]">{`${index + 1}. ${action.label}`}</div>
              <div className="mt-0.5 break-words text-[10.5px] text-[#64748b]">{action.detail}</div>
            </li>
          ))}
        </ol>
      </div>

      <div>
        <div className="text-[10.5px] font-semibold text-[#475569]">{CONSOLE_COPY.workPackageGate}</div>
        {workPackage.manual_gate ? (
          <div className="mt-1 space-y-0.5 text-[10.5px] text-[#334155]">
            <div>{`签认人：${workPackage.signoff_actor || "—"}`}</div>
            <div>{`签认状态：${signoffStatusLabel}`}</div>
            <div className="text-[#64748b]">{workPackage.signoff_note}</div>
          </div>
        ) : (
          <div className="mt-1 text-[10.5px] text-[#64748b]">{CONSOLE_COPY.workPackageGateNone}</div>
        )}
      </div>

      {workPackage.data_gaps.length > 0 ? (
        <div className="rounded-md border border-dashed border-[#f7c77a] bg-[#fffaeb] px-2 py-1.5">
          <div className="text-[10.5px] font-semibold text-[#92400e]">{CONSOLE_COPY.workPackageGaps}</div>
          <ul className="mt-0.5 space-y-0.5 text-[10.5px] leading-4 text-[#92400e]">
            {workPackage.data_gaps.map((gap) => (
              <li key={gap}>{`· ${gap}`}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function NodeDetailPanel({
  snapshot,
  node,
  pendingSignoff,
  onSelectNode,
}: {
  snapshot: ConsoleSnapshot;
  node: ConsoleNode | null;
  pendingSignoff: InboxSignoff | null;
  onSelectNode: (nodeId: string) => void;
}) {
  if (!node) {
    return (
      <Panel className="p-4 text-[12px] text-[#64748b]">{CONSOLE_COPY.nodeDetailEmpty}</Panel>
    );
  }
  const refs = node.acs ?? [];
  const fixSource = node.fix_of
    ? snapshot.nodes.find((candidate) => candidate.id === node.fix_of) ?? null
    : null;
  const fixSourceLabel = node.fix_of
    ? fixSource
      ? nodeDisplayKey(fixSource)
      : shortHash(node.fix_of, 8)
    : "";
  const stationsByKey = new Map(
    snapshot.workflow.stations.map((station) => [station.status_key, station]),
  );
  const currentStation = stationsByKey.get(node.station_key) ?? null;
  const nextStation = currentStation?.next_status_key
    ? stationsByKey.get(currentStation.next_status_key) ?? null
    : null;
  const upcomingManualStation =
    !currentStation?.manual_gate && nextStation?.manual_gate ? nextStation : null;
  const showsManualGate = Boolean(pendingSignoff || currentStation?.manual_gate || upcomingManualStation);
  const metaRows: Array<{ label: string; value: string }> = [
    { label: CONSOLE_COPY.nodeMetaStation, value: node.station_name || CONSOLE_COPY.uncertainty },
    {
      label: CONSOLE_COPY.nodeMetaAttempts,
      value: `${node.attempts.length || node.retries} / ${node.max_retries}`,
    },
    { label: CONSOLE_COPY.nodeMetaAssignee, value: node.assignee || CONSOLE_COPY.nodeMetaNone },
    { label: CONSOLE_COPY.nodeMetaIssue, value: nodeDisplayKey(node) },
    {
      label: CONSOLE_COPY.nodeMetaPR,
      value: node.merge_commit
        ? shortHash(node.merge_commit)
        : node.merge_pr_url || CONSOLE_COPY.nodeMetaNone,
    },
    { label: CONSOLE_COPY.nodeMetaUpdated, value: formatClock(node.updated_at) },
  ];
  return (
    <Panel className="min-[1180px]:sticky min-[1180px]:top-4 min-[1180px]:max-h-[calc(100vh-2rem)] min-[1180px]:overflow-y-auto">
      <PanelHeader
        title={CONSOLE_COPY.nodeDetailTitle}
        action={
          <TonePill tone={NODE_STATUS_TONE[node.status]}>
            {node.status_label || NODE_STATUS_LABEL[node.status]}
          </TonePill>
        }
      />
      <div className="space-y-3.5 p-4">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <MonoTag>{nodeDisplayKey(node)}</MonoTag>
            <span className="text-[10.5px] text-[#64748b]">
              {node.kind === "fix"
                ? CONSOLE_COPY.nodeKindFix(fixSourceLabel)
                : CONSOLE_COPY.nodeKindTask}
            </span>
          </div>
          <div className="mt-1 text-[13.5px] leading-5 font-bold text-[#0f172a]">{node.title}</div>
        </div>

        <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
          {metaRows.map((row) => (
            <div key={row.label} className="min-w-0">
              <dt className={cardLabelClass}>{row.label}</dt>
              <dd className="truncate text-[11.5px] font-medium text-[#334155]">{row.value}</dd>
            </div>
          ))}
        </dl>

        {node.work_package ? <WorkPackagePanel workPackage={node.work_package} /> : null}

        <section>
          <div className="text-[11.5px] font-bold text-[#0f172a]">{CONSOLE_COPY.acceptanceTitle}</div>
          <AcceptanceRefs key={node.id} refs={refs} />
        </section>

        {showsManualGate ? (
          <section data-manual-gate>
            <div className="text-[11.5px] font-bold text-[#0f172a]">{CONSOLE_COPY.manualReviewTitle}</div>
            {pendingSignoff ? (
              <div className="mt-1.5 rounded-lg border border-[#f7c77a] bg-[#fffcf5] p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <TonePill tone="amber">{CONSOLE_COPY.manualReviewCurrentTodo}</TonePill>
                  <span className="text-[10.5px] text-[#64748b]">{pendingSignoff.gate_name}</span>
                </div>
                <div className="mt-1 text-[11px] font-medium text-[#92400e]">
                  {CONSOLE_COPY.manualReviewEntryHint(nextStation?.name ?? null)}
                </div>
                <div className="mt-1 text-[11px] text-[#475569]">
                  {CONSOLE_COPY.manualReviewWaiting(formatClock(pendingSignoff.waiting_since))}
                </div>
                <div className="mt-1.5 text-[10.5px] leading-4 text-[#94a3b8]">
                  {CONSOLE_COPY.manualReviewEntryLocation}
                </div>
              </div>
            ) : (
              <div className="mt-1.5 rounded-lg border border-dashed border-[#f7c77a] bg-[#fffcf5] p-2.5">
                <div className="text-[11px] leading-4 text-[#92400e]">
                  {upcomingManualStation
                    ? CONSOLE_COPY.manualReviewNextHint(upcomingManualStation.name)
                    : node.status === "blocked"
                      ? CONSOLE_COPY.manualReviewBlockedHint
                      : CONSOLE_COPY.manualReviewHint}
                </div>
              </div>
            )}
          </section>
        ) : null}

        <section>
          <div className="text-[11.5px] font-bold text-[#0f172a]">
            {CONSOLE_COPY.fixNodesTitle}
          </div>
          {node.fix_node_ids.length === 0 ? (
            <div className="mt-1 text-[11px] text-[#94a3b8]">{CONSOLE_COPY.fixNodesEmpty}</div>
          ) : (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {node.fix_node_ids.map((fixId) => {
                const fix = snapshot.nodes.find((candidate) => candidate.id === fixId);
                const label = fix ? nodeDisplayKey(fix) : shortHash(fixId, 8);
                return (
                  <button
                    key={fixId}
                    type="button"
                    onClick={() => onSelectNode(fixId)}
                    className={cn(buttonClass.base, buttonClass.default, buttonClass.small)}
                  >
                    {CONSOLE_COPY.openFixNode(label)}
                    <Chevron />
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </Panel>
  );
}

interface SignoffOutcome extends SignoffResult {
  signoffId: string;
  at: string;
}

function SignoffOutcomePanel({
  snapshot,
  outcome,
  onGoInbox,
}: {
  snapshot: ConsoleSnapshot;
  outcome: SignoffOutcome;
  onGoInbox: () => void;
}) {
  const approve = outcome.choice === "approve";
  const targetKey = approve ? outcome.nextStatusKey : outcome.backStatusKey;
  const targetName = targetKey
    ? snapshot.workflow.stations.find((station) => station.status_key === targetKey)?.name ?? targetKey
    : approve
      ? "下一工位"
      : "上一工位";
  const steps = approve ? CONSOLE_COPY.signoffNextApproveSteps : CONSOLE_COPY.signoffNextRejectSteps;
  const title = approve
    ? CONSOLE_COPY.signoffOutcomeApproveTitle(outcome.gateName)
    : CONSOLE_COPY.signoffOutcomeRejectTitle(outcome.gateName);
  const body = approve
    ? CONSOLE_COPY.signoffOutcomeApproveBody(outcome.nodeIdentifier, targetName)
    : CONSOLE_COPY.signoffOutcomeRejectBody(outcome.nodeIdentifier, targetName);
  return (
    <>
      <Panel className="overflow-hidden">
        <div className="px-4 py-6 text-center">
          <span
            className={cn(
              "mx-auto grid size-9 place-items-center rounded-full text-[16px] font-bold",
              approve ? "bg-[#ecfdf3] text-[#067647]" : "bg-[#fffaeb] text-[#b54708]",
            )}
            aria-hidden="true"
          >
            {approve ? "✓" : "↩"}
          </span>
          <div className="mt-2 text-[14px] font-bold text-[#0f172a]">{title}</div>
          <div className="mx-auto mt-1 max-w-[640px] text-[11.5px] leading-5 text-[#64748b]">{body}</div>
        </div>
      </Panel>

      <Panel className="overflow-hidden">
        <PanelHeader
          title={approve ? CONSOLE_COPY.signoffNextApproveTitle : CONSOLE_COPY.signoffNextRejectTitle}
          action={
            <span className="rounded-md border border-[#c7d2fe] bg-[#eef2ff] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#4f46e5]">
              {CONSOLE_COPY.signoffNextAutoBadge}
            </span>
          }
        />
        <div className="grid gap-2 p-3 min-[760px]:grid-cols-3">
          {steps.map((step, index) => (
            <div key={step.title} className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-2">
              <span className="grid size-4 place-items-center rounded-full bg-[#eef2ff] text-[9.5px] font-bold text-[#4f46e5]">
                {index + 1}
              </span>
              <span className="mt-1.5 block text-[11.5px] font-semibold text-[#334155]">{step.title}</span>
              <span className="mt-0.5 block text-[10.5px] leading-4 text-[#64748b]">{step.detail}</span>
            </div>
          ))}
        </div>
      </Panel>

      <Panel className="overflow-hidden">
        <PanelHeader
          title={CONSOLE_COPY.signoffRecordTitle}
          action={
            <span
              className={cn(
                "rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold",
                approve
                  ? "border-[#abefc6] bg-[#ecfdf3] text-[#067647]"
                  : "border-[#fedf89] bg-[#fffaeb] text-[#b54708]",
              )}
            >
              {CONSOLE_COPY.signoffRecordWritten}
            </span>
          }
        />
        <div className="grid grid-cols-2 gap-x-3 gap-y-2 p-4 min-[760px]:grid-cols-4">
          <div>
            <div className={cardLabelClass}>{CONSOLE_COPY.signoffRecordSigner}</div>
            <div className="text-[11.5px] font-medium text-[#334155]">{outcome.actor || CONSOLE_COPY.nodeMetaNone}</div>
          </div>
          <div>
            <div className={cardLabelClass}>{CONSOLE_COPY.signoffRecordTime}</div>
            <div className="text-[11.5px] font-medium text-[#334155]">{formatClock(outcome.at)}</div>
          </div>
          <div>
            <div className={cardLabelClass}>{CONSOLE_COPY.signoffRecordChoice}</div>
            <div className="text-[11.5px] font-medium text-[#334155]">
              {approve ? CONSOLE_COPY.signoffRecordApprove : CONSOLE_COPY.signoffRecordReject}
            </div>
          </div>
          <div>
            <div className={cardLabelClass}>
              {approve ? CONSOLE_COPY.signoffRecordTargetApprove : CONSOLE_COPY.signoffRecordTargetReject}
            </div>
            <div className="text-[11.5px] font-medium text-[#334155]">{targetName}</div>
          </div>
          <div className="col-span-2 mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-[#eef2f7] pt-2.5 min-[760px]:col-span-4">
            <span className="text-[10.5px] text-[#64748b]">
              {CONSOLE_COPY.signoffRecordMeta}
            </span>
            <button
              type="button"
              onClick={onGoInbox}
              className={cn(buttonClass.base, buttonClass.ghost, buttonClass.small)}
            >
              {CONSOLE_COPY.signoffRecordView}
              <Chevron />
            </button>
          </div>
        </div>
      </Panel>
    </>
  );
}

interface EscalationOutcome {
  escalationId: string;
  identifier: string;
  message: string;
  at: string;
}

function EscalationOutcomePanel({
  outcome,
  onGoInbox,
}: {
  outcome: EscalationOutcome;
  onGoInbox: () => void;
}) {
  return (
    <Panel className="overflow-hidden">
      <div className="px-4 py-6 text-center">
        <span
          className="mx-auto grid size-9 place-items-center rounded-full bg-[#ecfdf3] text-[16px] font-bold text-[#067647]"
          aria-hidden="true"
        >
          {"✓"}
        </span>
        <div className="mt-2 text-[14px] font-bold text-[#0f172a]">
          {CONSOLE_COPY.escalationOutcomeTitle(outcome.identifier)}
        </div>
        <div role="status" className="mt-1 text-[11.5px] font-semibold text-[#067647]">
          {outcome.message}
        </div>
        <div className="mx-auto mt-1 max-w-[640px] text-[11.5px] leading-5 text-[#64748b]">
          {CONSOLE_COPY.escalationOutcomeBody}
        </div>
        <button
          type="button"
          onClick={onGoInbox}
          className={cn(buttonClass.base, buttonClass.ghost, buttonClass.small, "mt-3")}
        >
          {CONSOLE_COPY.escalationOutcomeView}
          <Chevron />
        </button>
      </div>
    </Panel>
  );
}

function NodesTab({
  snapshot,
  run,
  onSelectNode,
}: {
  snapshot: ConsoleSnapshot;
  run: RunSummary;
  onSelectNode: (nodeId: string) => void;
}) {
  const nodes = snapshot.nodes.filter((node) => run.node_ids.includes(node.id));
  if (nodes.length === 0) {
    return <Panel className="p-8 text-center text-[12px] text-[#64748b]">{CONSOLE_COPY.nodeListEmpty}</Panel>;
  }
  return (
    <Panel className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] border-collapse text-left">
          <thead>
            <tr className="border-b border-[#eef2f7] bg-[#fbfcfe] text-[10.5px] tracking-[0.6px] text-[#64748b] uppercase">
              <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.nodeListColumns.node}</th>
              <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.nodeListColumns.station}</th>
              <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.nodeListColumns.assignee}</th>
              <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.nodeListColumns.attempts}</th>
              <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.nodeListColumns.merge}</th>
              <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.nodeListColumns.status}</th>
              <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.nodeListColumns.updated}</th>
            </tr>
          </thead>
          <tbody>
            {nodes.map((node) => (
              <tr key={node.id} className="border-b border-[#eef2f7] last:border-b-0 hover:bg-[#f8fafc]">
                <td className="px-3 py-2.5">
                  <button
                    type="button"
                    onClick={() => onSelectNode(node.id)}
                    className="text-left focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                  >
                    <span className="mr-1.5 font-mono text-[10.5px] text-[#94a3b8]">
                      {nodeDisplayKey(node)}
                    </span>
                    <span className="text-[12px] font-semibold text-[#0f172a]">{node.title}</span>
                  </button>
                </td>
                <td className="px-3 py-2.5 text-[12px] text-[#334155]">{node.station_name}</td>
                <td className="px-3 py-2.5 text-[12px] text-[#334155]">{node.assignee || CONSOLE_COPY.nodeMetaNone}</td>
                <td className="px-3 py-2.5 font-mono text-[11px] text-[#334155]">
                  {`${node.attempts.length || node.retries} / ${node.max_retries}`}
                </td>
                <td className="px-3 py-2.5 text-[11.5px] text-[#334155]">
                  {node.merge_commit ? shortHash(node.merge_commit) : node.merge_pr_url || CONSOLE_COPY.nodeMetaNone}
                </td>
                <td className="px-3 py-2.5">
                  <TonePill tone={NODE_STATUS_TONE[node.status]}>
                    {node.status_label || NODE_STATUS_LABEL[node.status]}
                  </TonePill>
                </td>
                <td className="px-3 py-2.5 text-[11px] text-[#64748b]">{formatRelative(node.updated_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function TimelineTab({ items }: { items: ConsoleTimelineItem[] }) {
  if (items.length === 0) {
    return <Panel className="p-8 text-center text-[12px] text-[#64748b]">{CONSOLE_COPY.timelineEmpty}</Panel>;
  }
  return (
    <Panel className="p-4">
      <div className="mb-3 flex items-center gap-2 text-[12px] font-bold text-[#0f172a]">
        <Clock className="size-3.5 text-[#64748b]" aria-hidden="true" />
        {CONSOLE_COPY.timelineTitle}
        <span className="font-normal text-[#94a3b8]">{CONSOLE_COPY.timelineSub}</span>
      </div>
      <ol className="relative ml-1.5 border-l border-[#e2e8f0] pl-4">
        {items.map((item) => (
          <li key={item.id} className="relative pb-4 last:pb-0">
            <span
              aria-hidden="true"
              className={cn(
                "absolute top-1 -left-[21px] size-2.5 rounded-full border-2 border-white",
                toneDotClass(item.tone),
              )}
            />
            <div className="text-[12px] leading-5 text-[#334155]">{item.title}</div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#94a3b8]">
              <span>{formatClock(item.at)}</span>
              {item.detail ? (
                <>
                  <span aria-hidden="true">{"·"}</span>
                  <span>{item.detail}</span>
                </>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

export function RunDetailView({
  snapshot,
  run,
  selectedNodeId,
  tab,
  refreshing,
  onRefresh,
  onBack,
  onGoInbox,
  onSelectNode,
  onSelectTab,
  issueHref,
}: {
  snapshot: ConsoleSnapshot;
  run: RunSummary;
  selectedNodeId: string | null;
  tab: RunTab;
  refreshing: boolean;
  onRefresh: () => void;
  onBack: () => void;
  onGoInbox: () => void;
  onSelectNode: (nodeId: string) => void;
  onSelectTab: (tab: RunTab) => void;
  issueHref?: (issue: InboxIssueLink) => string | null;
}) {
  const [signoffOutcome, setSignoffOutcome] = useState<SignoffOutcome | null>(null);
  const [escalationOutcome, setEscalationOutcome] = useState<EscalationOutcome | null>(null);
  const [locateRequest, setLocateRequest] = useState(0);
  const [locateEscalationRequest, setLocateEscalationRequest] = useState(0);
  const runNodes = useMemo(
    () => snapshot.nodes.filter((node) => run.node_ids.includes(node.id)),
    [snapshot.nodes, run.node_ids],
  );
  const resolvedNode = useMemo(() => {
    if (selectedNodeId) {
      const hit = runNodes.find((node) => node.id === selectedNodeId);
      if (hit) return hit;
    }
    return (
      runNodes.find((node) => node.status === "blocked" || node.status === "failed") ??
      runNodes.find((node) => node.status === "running") ??
      runNodes[0] ??
      null
    );
  }, [runNodes, selectedNodeId]);
  const runTimeline = snapshot.timeline.filter((item) => item.run_id === run.id);
  const runSignoffs = snapshot.inbox.waiting_signoffs.filter(
    (item) => !item.run_id || item.run_id === run.id,
  );
  const pendingRunSignoffs = signoffOutcome
    ? runSignoffs.filter((item) => item.id !== signoffOutcome.signoffId)
    : runSignoffs;
  const activeSignoff = useMemo(() => {
    if (pendingRunSignoffs.length === 0) return null;
    if (resolvedNode) {
      const hit = pendingRunSignoffs.find((item) => item.node_id === resolvedNode.id);
      if (hit) return hit;
    }
    return pendingRunSignoffs[0] ?? null;
  }, [pendingRunSignoffs, resolvedNode]);
  const pendingSignoffForNode = resolvedNode
    ? pendingRunSignoffs.find((item) => item.node_id === resolvedNode.id) ?? null
    : null;
  const runEscalations = snapshot.inbox.escalations.filter(
    (item) => !item.run_id || item.run_id === run.id,
  );
  const pendingRunEscalations = escalationOutcome
    ? runEscalations.filter((item) => item.id !== escalationOutcome.escalationId)
    : runEscalations;
  const activeEscalation = useMemo(() => {
    if (pendingRunEscalations.length === 0) return null;
    if (resolvedNode) {
      const hit = pendingRunEscalations.find((item) => item.node_id === resolvedNode.id);
      if (hit) return hit;
    }
    return pendingRunEscalations[0] ?? null;
  }, [pendingRunEscalations, resolvedNode]);
  const statusTone: Tone = RUN_STATUS_TONE[run.status];

  useEffect(() => {
    setSignoffOutcome(null);
    setEscalationOutcome(null);
  }, [run.id]);

  useEffect(() => {
    if (!locateRequest || tab !== "dag") return;
    const target = document.getElementById("run-signoff-panel");
    if (!target || typeof target.scrollIntoView !== "function") return;
    target.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: "start",
    });
  }, [locateRequest, tab]);

  const handleLocateSignoff = () => {
    if (tab !== "dag") onSelectTab("dag");
    setLocateRequest((value) => value + 1);
  };

  useEffect(() => {
    if (!locateEscalationRequest) return;
    const target = document.getElementById("run-escalation-panel");
    if (!target || typeof target.scrollIntoView !== "function") return;
    target.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: "start",
    });
  }, [locateEscalationRequest]);

  const handleSignoffDone = (_message: string, result: SignoffResult) => {
    setSignoffOutcome({
      ...result,
      signoffId: activeSignoff?.id ?? "",
      at: new Date().toISOString(),
    });
    onRefresh();
  };

  const handleEscalationDone = (message: string) => {
    setEscalationOutcome({
      escalationId: activeEscalation?.id ?? "",
      identifier: activeEscalation?.node_identifier ?? "",
      message,
      at: new Date().toISOString(),
    });
    onRefresh();
  };

  const tabs: Array<{ key: RunTab; label: string; count: number }> = [
    { key: "dag", label: CONSOLE_COPY.tabs.dag, count: runNodes.length },
    { key: "nodes", label: CONSOLE_COPY.tabs.nodes, count: runNodes.length },
    { key: "timeline", label: CONSOLE_COPY.tabs.timeline, count: runTimeline.length },
  ];

  return (
    <div className="space-y-3.5">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[#4f46e5] transition-colors duration-150 hover:text-[#4338ca] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        {CONSOLE_COPY.backOverview}
      </button>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className={headingClass}>{run.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <TonePill tone={statusTone}>{RUN_STATUS_LABEL[run.status]}</TonePill>
            <MonoTag>{runDisplayKey(run)}</MonoTag>
            {run.repo ? <MonoTag>{run.repo}</MonoTag> : null}
            <MonoTag>{run.workflow}</MonoTag>
            <MonoTag className="border-[#c7d2fe] bg-[#eef2ff] text-[#4f46e5]">{run.branch}</MonoTag>
          </div>
          <div className={cn("mt-2 flex flex-wrap items-center gap-x-2 gap-y-1", subTextClass)}>
            <span>{CONSOLE_COPY.initiatedBy(run.initiator)}</span>
            <span aria-hidden="true">{"·"}</span>
            <span>{CONSOLE_COPY.startedAt(formatClock(run.created_at))}</span>
            <span aria-hidden="true">{"·"}</span>
            <span>{CONSOLE_COPY.runningFor(formatDuration(run.duration_seconds))}</span>
            <span aria-hidden="true">{"·"}</span>
            <span>{CONSOLE_COPY.mergeStrategy(run.merge_strategy)}</span>
            <span aria-hidden="true">{"·"}</span>
            <span>{CONSOLE_COPY.acceptanceBaseline(run.acceptance.length)}</span>
          </div>
          {run.status_reason ? (
            <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg bg-[#fffaeb] px-2 py-1 text-[11px] text-[#b54708]">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              {run.status_reason}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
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
      </div>

      {pendingRunSignoffs.length > 0 && activeSignoff ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#f7c77a] bg-[#fffaeb] px-3 py-2 text-[11.5px] text-[#b54708]"
        >
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            {CONSOLE_COPY.manualReviewBanner(pendingRunSignoffs.length, activeSignoff.gate_name)}
          </span>
          <button
            type="button"
            onClick={handleLocateSignoff}
            className={cn(buttonClass.base, buttonClass.primary, buttonClass.small)}
          >
            {CONSOLE_COPY.manualReviewLocate}
            <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {pendingRunEscalations.length > 0 && activeEscalation ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-3 py-2 text-[11.5px] text-[#b42318]"
        >
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            {CONSOLE_COPY.escalationBanner(
              pendingRunEscalations.length,
              activeEscalation.node_identifier,
            )}
          </span>
          <button
            type="button"
            onClick={() => setLocateEscalationRequest((value) => value + 1)}
            className={cn(buttonClass.base, buttonClass.primary, buttonClass.small)}
          >
            {CONSOLE_COPY.escalationLocate}
            <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <Stepper run={run} snapshot={snapshot} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label={CONSOLE_COPY.overviewTitle}
          className="flex flex-wrap gap-1 rounded-[9px] bg-[#f1f5f9] p-1"
        >
          {tabs.map((item) => {
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectTab(item.key)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                  active
                    ? "bg-white text-[#0f172a] shadow-sm"
                    : "text-[#64748b] hover:text-[#0f172a]",
                )}
              >
                {item.label}
                <span className={cn("text-[10px]", active ? "text-[#4f46e5]" : "text-[#94a3b8]")}>
                  {CONSOLE_COPY.tabCount(item.count)}
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <MonoTag>{CONSOLE_COPY.runCountLabel(run.metrics.done_nodes, run.metrics.total_nodes)}</MonoTag>
          <MonoTag>{CONSOLE_COPY.reworkChip(run.rework_count)}</MonoTag>
        </div>
      </div>

      {activeEscalation ? (
        <Panel id="run-escalation-panel" className="overflow-hidden">
          <div className="border-b border-[#eef2f7] px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <TonePill tone="red">{CONSOLE_COPY.inboxEscalationBadge}</TonePill>
                <span className="text-[11.5px] font-semibold text-[#334155]">
                  {activeEscalation.node_identifier}
                </span>
                <MonoTag>{runDisplayKey(run)}</MonoTag>
              </div>
              <span className="text-[10.5px] text-[#64748b]">{activeEscalation.gate_name}</span>
            </div>
            <h2 className="mt-2 text-[15px] font-bold text-[#0f172a]">
              {CONSOLE_COPY.escalationTitle(
                activeEscalation.node_identifier,
                activeEscalation.node_title,
                activeEscalation.attempts.length,
              )}
            </h2>
            <div className="mt-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-3 py-2 text-[11.5px] leading-5 text-[#7a271a]">
              <span className="font-semibold">{CONSOLE_COPY.escalationReasonLabel}</span>
              {activeEscalation.reason}
            </div>
          </div>
          <EscalationDecisionSection
            item={activeEscalation}
            snapshot={snapshot}
            runId={run.id}
            onDone={handleEscalationDone}
          />
        </Panel>
      ) : null}

      {escalationOutcome ? (
        <EscalationOutcomePanel
          outcome={escalationOutcome}
          onGoInbox={onGoInbox}
        />
      ) : null}

      {tab === "dag" ? (
        <div className="grid items-start gap-3.5 min-[1180px]:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex min-w-0 flex-col gap-3.5">
            <Panel className="overflow-hidden">
              <PanelHeader
                title={
                  <>
                    {CONSOLE_COPY.dagTitle}
                    <span className="rounded-md bg-[#eef2ff] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#4f46e5]">
                      {run.stations[run.station_index]?.name ?? CONSOLE_COPY.uncertainty}
                    </span>
                  </>
                }
                subtitle={CONSOLE_COPY.dagSub}
                action={
                  <div className="hidden flex-wrap items-center gap-2.5 text-[10.5px] text-[#64748b] min-[1180px]:flex">
                    {[
                      { label: CONSOLE_COPY.dagLegendDone, dot: "bg-[#41c98a]" },
                      { label: CONSOLE_COPY.dagLegendRunning, dot: "bg-[#6366f1]" },
                      { label: CONSOLE_COPY.dagLegendRework, dot: "bg-[#f59e0b]" },
                      { label: CONSOLE_COPY.dagLegendPending, dot: "bg-[#d0d5dd]" },
                    ].map((legend) => (
                      <span key={legend.label} className="inline-flex items-center gap-1">
                        <span className={cn("size-2 rounded-full", legend.dot)} aria-hidden="true" />
                        {legend.label}
                      </span>
                    ))}
                  </div>
                }
              />
              <DagCanvas
                snapshot={snapshot}
                run={run}
                selectedNodeId={resolvedNode?.id ?? null}
                onSelectNode={onSelectNode}
              />
              <div className="flex items-center gap-1.5 border-t border-[#eef2f7] px-4 py-2 text-[10.5px] text-[#94a3b8]">
                <GitMerge className="size-3" aria-hidden="true" />
                {CONSOLE_COPY.dagCanvasHint(snapshot.source.revision_short || CONSOLE_COPY.uncertainty)}
              </div>
            </Panel>

            {activeSignoff ? (
              <Panel id="run-signoff-panel" className="overflow-hidden">
                <SignoffDetail
                  key={activeSignoff.id}
                  entry={{ kind: "signoff", key: `signoff:${activeSignoff.id}`, data: activeSignoff }}
                  snapshot={snapshot}
                  issueHref={issueHref}
                  onDone={handleSignoffDone}
                />
              </Panel>
            ) : null}

            {signoffOutcome ? (
              <SignoffOutcomePanel
                snapshot={snapshot}
                outcome={signoffOutcome}
                onGoInbox={onGoInbox}
              />
            ) : null}
          </div>

          <NodeDetailPanel
            snapshot={snapshot}
            node={resolvedNode}
            pendingSignoff={pendingSignoffForNode}
            onSelectNode={onSelectNode}
          />
        </div>
      ) : null}

      {tab === "nodes" ? (
        <div className="space-y-2">
          <div className="text-[11.5px] text-[#64748b]">{CONSOLE_COPY.nodesTabSub}</div>
          <NodesTab
            snapshot={snapshot}
            run={run}
            onSelectNode={(nodeId) => {
              onSelectNode(nodeId);
              onSelectTab("dag");
            }}
          />
        </div>
      ) : null}

      {tab === "timeline" ? <TimelineTab items={runTimeline} /> : null}
    </div>
  );
}
