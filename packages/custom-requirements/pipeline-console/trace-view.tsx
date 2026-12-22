import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  Copy,
  Download,
  GitBranch,
  ShieldCheck,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { CONSOLE_COPY } from "./copy";
import {
  formatClock,
  formatRelative,
  shortHash,
  type ConsoleSnapshot,
  type Tone,
} from "./model";
import { buttonClass, headingClass, Panel, subTextClass, TonePill } from "./primitives";
import { buildTrace, traceExportPayload } from "./trace-model";

const STEP_NODE_CLASS: Record<Tone, string> = {
  green: "border-[#8fd9b2] bg-[#ecfdf3] text-[#067647]",
  red: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]",
  amber: "border-[#f7c77a] bg-[#fffaeb] text-[#b54708]",
  indigo: "border-[#c7d2fe] bg-[#eef2ff] text-[#3730a3]",
  purple: "border-[#d9d6fe] bg-[#f4f3ff] text-[#5925dc]",
  gray: "border-[#e2e8f0] bg-[#f8fafc] text-[#64748b]",
};

function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function KpiCell({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-2">
      <div className="text-[10.5px] text-[#64748b]">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-0.5 text-[17px] font-bold text-[#0f172a]">
        <span>{value}</span>
        {unit ? <span className="text-[10.5px] font-semibold text-[#64748b]">{unit}</span> : null}
      </div>
    </div>
  );
}

export function TraceView({
  snapshot,
  runId,
  onBack,
  onOpenEvidence,
}: {
  snapshot: ConsoleSnapshot;
  runId?: string | null;
  onBack: () => void;
  onOpenEvidence?: () => void;
}) {
  const trace = useMemo(() => buildTrace(snapshot, runId), [snapshot, runId]);
  const [notice, setNotice] = useState<string>("");
  const run =
    (runId ? snapshot.runs.find((candidate) => candidate.id === runId) : undefined) ??
    snapshot.runs[0] ??
    null;
  const branchLabel = `${snapshot.source.state_branch}@${shortHash(snapshot.source.revision, 10)}`;

  const handleExport = () => {
    const filename = `audit-pack-${trace.meta.runId}.json`;
    downloadText(filename, traceExportPayload(snapshot, run?.id ?? null), "application/json");
    setNotice(`${CONSOLE_COPY.traceExportDone} · ${filename}`);
  };

  const handleOpenBranch = async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(branchLabel);
      }
    } catch {
      // Clipboard access is optional; the branch label stays visible below.
    }
    setNotice(`${CONSOLE_COPY.traceBranchCopied} · ${branchLabel}`);
  };

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <button
            type="button"
            onClick={onBack}
            className={cn(buttonClass.base, buttonClass.ghost, buttonClass.small, "mb-1 -ml-2")}
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
            {CONSOLE_COPY.backRunDetail}
          </button>
          <h1 className={headingClass}>{`${run?.title || CONSOLE_COPY.traceTitle} · ${CONSOLE_COPY.traceTitle}`}</h1>
          <p className={cn("mt-1 max-w-[760px]", subTextClass)}>{CONSOLE_COPY.traceSubtitle}</p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[#64748b]">
            {run ? <TonePill tone={trace.steps[8]?.tone ?? "indigo"}>{trace.steps[8]?.statusLabel ?? "—"}</TonePill> : null}
            <span className="rounded-md border border-[#e2e8f0] bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-[#475569]">
              {trace.meta.runId}
            </span>
            <span className="rounded-md border border-[#e2e8f0] bg-white px-1.5 py-0.5 text-[10.5px]">{run?.project || CONSOLE_COPY.uncertainty}</span>
            <span className="rounded-md border border-[#e2e8f0] bg-white px-1.5 py-0.5 text-[10.5px]">{trace.meta.workflow}</span>
            <span className="rounded-md border border-[#e2e8f0] bg-white px-1.5 py-0.5 text-[10.5px]">
              {`发起人 ${run?.initiator || "—"}`}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenEvidence ? (
            <button type="button" onClick={onOpenEvidence} className={cn(buttonClass.base, buttonClass.default)}>
              {CONSOLE_COPY.navEvidence}
            </button>
          ) : null}
          <button type="button" onClick={handleExport} className={cn(buttonClass.base, buttonClass.primary)}>
            <Download className="size-3.5" aria-hidden="true" />
            {CONSOLE_COPY.traceExport}
          </button>
        </div>
      </div>

      {notice ? (
        <div role="status" className="rounded-lg border border-[#abefc6] bg-[#ecfdf3] px-3 py-2 text-[12px] text-[#067647]">
          {notice}
        </div>
      ) : null}

      <div className="grid items-start gap-3.5 min-[1180px]:grid-cols-[minmax(0,1fr)_340px]">
        <Panel className="overflow-hidden">
          <div className="flex items-center justify-between gap-2 border-b border-[#eef2f7] px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[13px] font-bold text-[#0f172a]">{CONSOLE_COPY.traceChainTitle}</h2>
              <span className="rounded-md border border-[#e2e8f0] bg-[#f8fafc] px-1.5 py-0.5 text-[10.5px] text-[#64748b]">
                {CONSOLE_COPY.traceChainChip}
              </span>
            </div>
            <span className="hidden text-[11px] text-[#94a3b8] min-[1180px]:inline">
              {`${snapshot.source.state_branch} · ${snapshot.source.revision_short || "—"}`}
            </span>
          </div>
          <ol className="divide-y divide-[#f1f5f9]">
            {trace.steps.map((step, index) => (
              <li key={step.id} data-trace-step={step.id} className="flex gap-3 px-4 py-3">
                <div className="flex flex-col items-center">
                  <span
                    className={cn(
                      "grid size-7 shrink-0 place-items-center rounded-full border text-[11px]",
                      STEP_NODE_CLASS[step.tone],
                    )}
                    aria-hidden="true"
                  >
                    {step.tone === "green" ? <CheckCircle2 className="size-3.5" /> : String(index + 1)}
                  </span>
                  {index < trace.steps.length - 1 ? (
                    <span className="mt-1 w-px flex-1 bg-[#e2e8f0]" aria-hidden="true" />
                  ) : null}
                </div>
                <div className="min-w-0 flex-1 pb-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12.5px] font-bold text-[#0f172a]">{step.label}</span>
                    {step.chips.map((chip) => (
                      <span
                        key={chip}
                        className="inline-flex items-center rounded-md border border-[#e2e8f0] bg-[#f8fafc] px-1.5 py-0.5 font-mono text-[10px] text-[#475569]"
                      >
                        {chip}
                      </span>
                    ))}
                  </div>
                  <p className="mt-1 text-[11.5px] leading-5 text-[#64748b]">{step.detail}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1 text-right">
                  <span className="text-[10.5px] text-[#94a3b8]">
                    {step.at ? `${formatClock(step.at)} · ${formatRelative(step.at)}` : CONSOLE_COPY.uncertainty}
                  </span>
                  <TonePill tone={step.tone} className="px-2 text-[10.5px]">
                    {step.statusLabel}
                  </TonePill>
                </div>
              </li>
            ))}
          </ol>
        </Panel>

        <div className="space-y-3.5">
          <Panel className="overflow-hidden">
            <div
              className={cn(
                "flex items-start gap-2.5 px-4 py-3",
                trace.integrity.ok ? "bg-[#ecfdf3]" : "bg-[#fef3f2]",
              )}
            >
              <span
                className={cn(
                  "grid size-8 shrink-0 place-items-center rounded-lg",
                  trace.integrity.ok ? "bg-[#dcfce7] text-[#16a34a]" : "bg-[#fee2e2] text-[#dc2626]",
                )}
              >
                {trace.integrity.ok ? (
                  <ShieldCheck className="size-4" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="size-4" aria-hidden="true" />
                )}
              </span>
              <div className="min-w-0">
                <div className={cn("text-[12.5px] font-bold", trace.integrity.ok ? "text-[#067647]" : "text-[#b42318]")}>
                  {trace.integrity.ok ? CONSOLE_COPY.traceIntegrityOk : CONSOLE_COPY.traceIntegrityFail}
                </div>
                <div className="mt-0.5 text-[11px] text-[#475569]">
                  {CONSOLE_COPY.traceIntegrityDetail(trace.integrity.verified, trace.integrity.total)}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 p-3">
              <KpiCell label={CONSOLE_COPY.traceKpiGates} value={`${trace.kpis.gatesPassed}`} unit={`/ ${trace.kpis.gatesTotal}`} />
              <KpiCell label={CONSOLE_COPY.traceKpiNodes} value={`${trace.kpis.nodes}`} />
              <KpiCell label={CONSOLE_COPY.traceKpiRework} value={`${trace.kpis.rework}`} />
              <KpiCell label={CONSOLE_COPY.traceKpiSignoffs} value={`${trace.kpis.signoffs}`} unit="次" />
              <KpiCell label={CONSOLE_COPY.traceKpiAcceptance} value={`${trace.kpis.acceptance}`} unit="条" />
              <KpiCell label={CONSOLE_COPY.traceKpiDuration} value={formatDurationValue(trace.kpis.durationSeconds)} />
            </div>
            <div className="flex flex-wrap gap-2 border-t border-[#eef2f7] px-3 py-3">
              <button type="button" onClick={handleExport} className={cn(buttonClass.base, buttonClass.primary, buttonClass.small)}>
                <Download className="size-3.5" aria-hidden="true" />
                {CONSOLE_COPY.traceExport}
              </button>
              <button type="button" onClick={() => void handleOpenBranch()} className={cn(buttonClass.base, buttonClass.default, buttonClass.small)}>
                <GitBranch className="size-3.5" aria-hidden="true" />
                {CONSOLE_COPY.traceOpenBranch}
              </button>
            </div>
          </Panel>

          <Panel className="p-3.5">
            <div className="text-[12px] font-bold text-[#0f172a]">{CONSOLE_COPY.traceMetaTitle}</div>
            <div className="mt-2.5 space-y-1.5">
              <MetaRow label={CONSOLE_COPY.traceMetaRunId} value={trace.meta.runId} mono />
              <MetaRow label={CONSOLE_COPY.traceMetaWorkflow} value={trace.meta.workflow} />
              <MetaRow label={CONSOLE_COPY.traceMetaStrategy} value={trace.meta.mergeStrategy} />
              <MetaRow label={CONSOLE_COPY.traceMetaMerge} value={trace.meta.mergeCommit ? shortHash(trace.meta.mergeCommit, 12) : CONSOLE_COPY.traceNoMerge} mono />
              <MetaRow label={CONSOLE_COPY.traceMetaEvents} value={`${trace.meta.events} 条`} />
              <MetaRow label={CONSOLE_COPY.traceMetaRevision} value={trace.meta.revision} mono />
            </div>
            <div className="mt-3 rounded-lg border border-[#eef2f7] bg-[#fbfcfe] p-2.5 font-mono text-[10.5px] leading-5 text-[#475569]">
              <div className="flex items-center gap-1.5 text-[#334155]">
                <Copy className="size-3" aria-hidden="true" />
                {CONSOLE_COPY.traceHashStripLabel}
              </div>
              <div className="mt-1 break-all">
                {`${trace.meta.branch} · sha256:${trace.meta.fingerprint.firstPrev || "—"} → ${trace.meta.fingerprint.lastHash || "—"}`}
              </div>
            </div>
            <div className="mt-2 text-[10.5px] text-[#94a3b8]">
              {`状态 revision ${shortHash(snapshot.source.revision, 10)} · ${snapshot.workflow.stations.length} 工位`}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

function MetaRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2 text-[11.5px]">
      <span className="text-[#64748b]">{label}</span>
      <span className={cn("truncate text-right text-[#334155]", mono ? "font-mono text-[10.5px]" : "")}>{value}</span>
    </div>
  );
}

function formatDurationValue(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const whole = Math.round(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${whole}s`;
}
