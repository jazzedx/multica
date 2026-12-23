import { Fragment, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileText,
  Lock,
  Search,
  XCircle,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { CONSOLE_COPY } from "./copy";
import {
  evidenceChainLinks,
  evidenceCounts,
  evidencePayloadExcerpt,
  evidenceRunIds,
  evidenceVerdict,
  evidenceVerdictLabel,
  evidenceVerdictTone,
  evidenceVerificationItems,
  filterEvidence,
  groupEvidenceByNode,
  type EvidenceVerdict,
  type EvidenceWindow,
} from "./evidence-model";
import {
  GateChecksSection,
  ImplementationSections,
  ReviewFindingsSection,
} from "./evidence-sections";
import {
  EVIDENCE_TYPE_LABEL,
  formatClock,
  formatPercent,
  shortHash,
  type ConsoleSnapshot,
  type EvidenceDetail,
  type EvidenceType,
  type Tone,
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
} from "./primitives";

const TYPE_FILTERS: Array<{ key: EvidenceType | "all"; label: string }> = [
  { key: "all", label: CONSOLE_COPY.evidenceFilterAll },
  { key: "implementation", label: EVIDENCE_TYPE_LABEL.implementation },
  { key: "review", label: EVIDENCE_TYPE_LABEL.review },
  { key: "gate", label: EVIDENCE_TYPE_LABEL.gate },
  { key: "merge", label: EVIDENCE_TYPE_LABEL.merge },
];

const VERDICT_FILTERS: Array<EvidenceVerdict | "all"> = ["all", "pass", "fail", "pending"];

const WINDOWS: Array<{ key: EvidenceWindow; label: string }> = [
  { key: "all", label: CONSOLE_COPY.evidenceWindowAll },
  { key: "24h", label: CONSOLE_COPY.evidenceWindow24h },
  { key: "7d", label: CONSOLE_COPY.evidenceWindow7d },
  { key: "30d", label: CONSOLE_COPY.evidenceWindow30d },
];

const selectClass =
  "h-[34px] rounded-lg border border-[#e2e8f0] bg-white px-2.5 text-[12px] text-[#334155] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

function verdictChip(item: EvidenceDetail): { label: string; tone: Tone } {
  return { label: evidenceVerdictLabel(item), tone: evidenceVerdictTone(item) };
}

function downloadEvidence(item: EvidenceDetail): void {
  const blob = new Blob([`${JSON.stringify(item.payload, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${item.id.split("/").pop() || "evidence.json"}`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function EvidenceKpi({
  label,
  value,
  unit,
  hint,
  tone,
}: {
  label: string;
  value: string;
  unit?: string;
  hint: string;
  tone?: Tone;
}) {
  const valueClass =
    tone === "red"
      ? "text-[#dc2626]"
      : tone === "green"
        ? "text-[#16a34a]"
        : "text-[#0f172a]";
  return (
    <Panel className="p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className={cardLabelClass}>{label}</div>
        {label === CONSOLE_COPY.evidenceKpiTotal ? (
          <span className="inline-flex items-center gap-1 rounded-md border border-[#e2e8f0] bg-[#f8fafc] px-1.5 py-0.5 text-[10px] font-semibold text-[#64748b]">
            <Lock className="size-2.5" aria-hidden="true" />
            {CONSOLE_COPY.evidenceAppendOnly}
          </span>
        ) : null}
      </div>
      <div className={cn("mt-1 flex items-baseline gap-1 text-[22px] leading-7 font-bold", valueClass)}>
        <span>{value}</span>
        {unit ? <span className="text-[12px] font-semibold text-[#64748b]">{unit}</span> : null}
      </div>
      <div className="mt-0.5 text-[11px] text-[#64748b]">{hint}</div>
    </Panel>
  );
}

function CheckRow({ label, ok, detail }: { label: string; ok: boolean | null; detail: string }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-1.5">
      <span
        className={cn(
          "mt-0.5 shrink-0",
          ok === true ? "text-[#16a34a]" : ok === false ? "text-[#dc2626]" : "text-[#94a3b8]",
        )}
        aria-hidden="true"
      >
        {ok === true ? (
          <CheckCircle2 className="size-3.5" />
        ) : ok === false ? (
          <XCircle className="size-3.5" />
        ) : (
          <span className="block size-3.5 rounded-full border border-dashed border-current" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[11.5px] font-semibold text-[#334155]">{label}</div>
        <div className="mt-0.5 break-words text-[10.5px] leading-4 text-[#64748b]">{detail}</div>
      </div>
    </div>
  );
}

function EvidenceDetailPanel({
  item,
  snapshot,
  onSelectEvidence,
  onOpenNode,
  onOpenTrace,
}: {
  item: EvidenceDetail | null;
  snapshot: ConsoleSnapshot;
  onSelectEvidence: (id: string) => void;
  onOpenNode: (nodeId: string, runId?: string) => void;
  onOpenTrace: (runId?: string) => void;
}) {
  if (!item) {
    return (
      <Panel className="p-6 text-center">
        <FileText className="mx-auto size-6 text-[#cbd5e1]" aria-hidden="true" />
        <div className="mt-2 text-[12.5px] font-bold text-[#0f172a]">{CONSOLE_COPY.evidenceDetailEmptyTitle}</div>
        <p className="mt-1 text-[11.5px] text-[#64748b]">{CONSOLE_COPY.evidenceDetailEmptyHint}</p>
      </Panel>
    );
  }
  const verdict = evidenceVerdict(item);
  const chip = verdictChip(item);
  const links = evidenceChainLinks(snapshot.evidence, item);
  const checks = evidenceVerificationItems(item);
  const node = snapshot.nodes.find((candidate) => candidate.id === item.node_id);
  const passedChecks = checks.filter((check) => check.ok === true).length;
  return (
    <Panel className="overflow-hidden" as="aside">
      <div className="flex items-start justify-between gap-2 border-b border-[#eef2f7] px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-[13px] font-bold text-[#0f172a]">
            {`${item.type_label} · ${node?.identifier || item.node_identifier || shortHash(item.node_id, 8)}`}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#64748b]">
            <span className="font-mono">{`EV-${String(item.seq).padStart(3, "0")}`}</span>
            <span aria-hidden="true">·</span>
            <MonoTag>{item.path}</MonoTag>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <TonePill tone={chip.tone} className="px-2 text-[10.5px]">
            {chip.label}
          </TonePill>
          <span className="inline-flex items-center gap-1 text-[10px] text-[#94a3b8]">
            <Lock className="size-2.5" aria-hidden="true" />
            {CONSOLE_COPY.evidenceAppendOnly}
          </span>
        </div>
      </div>
      <div className="space-y-3 p-4">
        <div className="grid grid-cols-2 gap-2">
          {item.facts.map((fact) => (
            <div key={fact.label} className="min-w-0 rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-1.5">
              <div className="text-[10px] text-[#94a3b8]">{fact.label}</div>
              <div className="mt-0.5 break-all font-mono text-[10.5px] text-[#334155]">{fact.value}</div>
            </div>
          ))}
          <div className="min-w-0 rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-1.5">
            <div className="text-[10px] text-[#94a3b8]">{CONSOLE_COPY.evidenceMetaRun}</div>
            <div className="mt-0.5 break-all font-mono text-[10.5px] text-[#334155]">{item.run_id}</div>
          </div>
          <div className="min-w-0 rounded-lg border border-[#eef2f7] bg-[#fbfcfe] px-2.5 py-1.5">
            <div className="text-[10px] text-[#94a3b8]">{CONSOLE_COPY.evidenceMetaCreatedAt}</div>
            <div className="mt-0.5 font-mono text-[10.5px] text-[#334155]">{formatClock(item.created_at)}</div>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between text-[11px] font-bold text-[#475569]">
            <span>{CONSOLE_COPY.evidenceDetailChecks}</span>
            <span className="font-medium text-[#64748b]">
              {`${passedChecks} / ${checks.length} 通过`}
            </span>
          </div>
          <div className="mt-1.5 space-y-1.5">
            {checks.map((check, index) => (
              <CheckRow key={`${check.label}-${index}`} label={check.label} ok={check.ok} detail={check.detail} />
            ))}
          </div>
          {verdict === "pending" ? (
            <p className="mt-1.5 text-[10.5px] leading-4 text-[#94a3b8]">{CONSOLE_COPY.evidencePendingNotice}</p>
          ) : null}
        </div>

        {item.type === "implementation" ? <ImplementationSections item={item} /> : null}
        {item.type === "gate" ? <GateChecksSection item={item} /> : null}
        {item.type === "review" ? <ReviewFindingsSection item={item} /> : null}

        <div>
          <div className="flex items-center justify-between text-[11px] font-bold text-[#475569]">
            <span>{CONSOLE_COPY.evidenceDetailPayload}</span>
            <span className="rounded-md border border-[#e2e8f0] bg-[#f8fafc] px-1.5 py-0.5 text-[9.5px] font-semibold text-[#64748b]">
              {CONSOLE_COPY.evidenceDetailReadonly}
            </span>
          </div>
          <pre className="mt-1.5 max-h-[220px] overflow-auto rounded-lg border border-[#eef2f7] bg-[#0f172a] p-2.5 font-mono text-[10.5px] leading-4 whitespace-pre-wrap text-[#cbd5e1]">
            {evidencePayloadExcerpt(item)}
          </pre>
        </div>

        <div>
          <div className="text-[11px] font-bold text-[#475569]">{CONSOLE_COPY.evidenceDetailChain}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1 font-mono text-[10px]">
            <button
              type="button"
              disabled={!links.prev}
              onClick={() => links.prev && onSelectEvidence(links.prev)}
              className={cn(
                "rounded-md border border-[#e2e8f0] bg-[#f8fafc] px-1.5 py-0.5 text-[#475569] disabled:opacity-60",
                links.prev ? "hover:border-[#c7d2fe] hover:bg-[#eef2ff]" : "",
              )}
              title={links.prev ?? undefined}
            >
              {links.prev ? CONSOLE_COPY.evidenceDetailPrev(shortHash(item.prev_hash, 12)) : CONSOLE_COPY.evidenceDetailPrev(shortHash(item.prev_hash, 12))}
            </button>
            <span aria-hidden="true">{"→"}</span>
            <span className="rounded-md border border-[#c7d2fe] bg-[#eef2ff] px-1.5 py-0.5 text-[#3730a3]">
              {shortHash(item.hash, 12)}
            </span>
            <span aria-hidden="true">{"→"}</span>
            <button
              type="button"
              disabled={!links.next}
              onClick={() => links.next && onSelectEvidence(links.next)}
              className={cn(
                "rounded-md border border-[#e2e8f0] bg-[#f8fafc] px-1.5 py-0.5 text-[#475569] disabled:opacity-60",
                links.next ? "hover:border-[#c7d2fe] hover:bg-[#eef2ff]" : "",
              )}
              title={links.next ?? undefined}
            >
              {links.nextHash ? CONSOLE_COPY.evidenceDetailNext(shortHash(links.nextHash, 12)) : CONSOLE_COPY.evidenceDetailNextNone}
            </button>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 border-t border-[#eef2f7] px-4 py-3">
        <button type="button" onClick={() => downloadEvidence(item)} className={cn(buttonClass.base, buttonClass.default, buttonClass.small)}>
          <Download className="size-3.5" aria-hidden="true" />
          {CONSOLE_COPY.evidenceDownload}
        </button>
        <button
          type="button"
          onClick={() => onOpenNode(item.node_id, item.run_id)}
          disabled={!node}
          className={cn(buttonClass.base, buttonClass.default, buttonClass.small)}
        >
          {CONSOLE_COPY.evidenceOpenNode}
        </button>
        <button
          type="button"
          onClick={() => onOpenTrace(item.run_id)}
          className={cn(buttonClass.base, buttonClass.primary, buttonClass.small)}
        >
          {CONSOLE_COPY.evidenceOpenTrace}
        </button>
      </div>
    </Panel>
  );
}

export function EvidenceView({
  snapshot,
  onOpenNode,
  onOpenTrace,
}: {
  snapshot: ConsoleSnapshot;
  onOpenNode: (nodeId: string, runId?: string) => void;
  onOpenTrace: (runId?: string) => void;
}) {
  const [keyword, setKeyword] = useState("");
  const [type, setType] = useState<EvidenceType | "all">("all");
  const [verdict, setVerdict] = useState<EvidenceVerdict | "all">("all");
  const [run, setRun] = useState("all");
  const [window, setWindow] = useState<EvidenceWindow>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const counts = useMemo(() => evidenceCounts(snapshot.evidence), [snapshot.evidence]);
  const runs = useMemo(() => evidenceRunIds(snapshot.evidence), [snapshot.evidence]);
  const visible = useMemo(
    () => filterEvidence(snapshot.evidence, { keyword, type, verdict, run, window }),
    [snapshot.evidence, keyword, type, verdict, run, window],
  );
  const visibleSorted = useMemo(
    () => [...visible].sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id)),
    [visible],
  );
  const grouped = useMemo(
    () => groupEvidenceByNode(visibleSorted, snapshot.nodes),
    [visibleSorted, snapshot.nodes],
  );
  const selected =
    visibleSorted.find((item) => item.id === selectedId) ??
    visibleSorted[0] ??
    null;
  const chainBroken = !snapshot.health.hash_chain_ok || snapshot.evidence.some((item) => !item.chain_ok);

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className={headingClass}>{CONSOLE_COPY.evidenceTitle}</h1>
          <p className={cn("mt-1 max-w-[760px]", subTextClass)}>{CONSOLE_COPY.evidenceSubtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenTrace(selected?.run_id)}
            className={cn(buttonClass.base, buttonClass.default)}
          >
            {CONSOLE_COPY.navTrace}
          </button>
        </div>
      </div>

      {chainBroken ? (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-3 py-2.5 text-[12px] text-[#b42318]"
        >
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span>{CONSOLE_COPY.evidenceBrokenBanner}</span>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 min-[1180px]:grid-cols-4">
        <EvidenceKpi
          label={CONSOLE_COPY.evidenceKpiTotal}
          value={String(counts.total)}
          hint={`${counts.pass} 条通过 · ${counts.pending} 条待复核`}
        />
        <EvidenceKpi
          label={CONSOLE_COPY.evidenceKpiPassRate}
          value={formatPercent(counts.passRate)}
          hint={CONSOLE_COPY.evidenceKpiPassHint(counts.verified, counts.total)}
        />
        <EvidenceKpi
          label={CONSOLE_COPY.evidenceKpiFailed}
          value={String(counts.fail + counts.pending)}
          hint={CONSOLE_COPY.evidenceKpiFailedHint(counts.fail, counts.pending)}
          tone="red"
        />
        <EvidenceKpi
          label={CONSOLE_COPY.evidenceKpiChain}
          value={chainBroken ? "断链" : "100%"}
          hint={CONSOLE_COPY.evidenceKpiChainHint(!chainBroken, snapshot.health.hash_chain_verified, snapshot.health.hash_chain_total)}
          tone={chainBroken ? "red" : "green"}
        />
      </div>

      <Panel className="flex flex-wrap items-center gap-2 p-3">
        <label className="flex min-w-[220px] flex-1 items-center gap-2 rounded-lg border border-[#e2e8f0] bg-white px-2.5 focus-within:outline-2 focus-within:outline-solid focus-within:outline-ring">
          <Search className="size-3.5 shrink-0 text-[#94a3b8]" aria-hidden="true" />
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder={CONSOLE_COPY.evidenceSearchPlaceholder}
            aria-label={CONSOLE_COPY.evidenceSearchPlaceholder}
            className="h-[32px] min-w-0 flex-1 bg-transparent text-[12px] text-[#0f172a] outline-none placeholder:text-[#94a3b8]"
          />
        </label>
        <div
          className="flex flex-wrap items-center gap-1 rounded-[9px] bg-[#f1f5f9] p-1"
          role="group"
          aria-label={CONSOLE_COPY.evidenceTitle}
        >
          {TYPE_FILTERS.map((item) => {
            const active = type === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={active}
                onClick={() => setType(item.key)}
                className={cn(
                  "rounded-md px-2 py-1 text-[11.5px] font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                  active ? "bg-white text-[#0f172a] shadow-sm" : "text-[#64748b] hover:text-[#0f172a]",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <select
          value={verdict}
          onChange={(event) => setVerdict(event.target.value as EvidenceVerdict | "all")}
          className={selectClass}
          aria-label={CONSOLE_COPY.evidenceColVerdict}
        >
          {VERDICT_FILTERS.map((key) => (
            <option key={key} value={key}>
              {key === "all"
                ? CONSOLE_COPY.evidenceVerdictAll
                : key === "pass"
                  ? CONSOLE_COPY.evidenceVerdictPass
                  : key === "fail"
                    ? CONSOLE_COPY.evidenceVerdictFail
                    : CONSOLE_COPY.evidenceVerdictPending}
            </option>
          ))}
        </select>
        <select value={run} onChange={(event) => setRun(event.target.value)} className={selectClass} aria-label="运行">
          <option value="all">{CONSOLE_COPY.evidenceRunAll}</option>
          {runs.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
        <select
          value={window}
          onChange={(event) => setWindow(event.target.value as EvidenceWindow)}
          className={selectClass}
          aria-label="时间范围"
        >
          {WINDOWS.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
        </select>
      </Panel>

      <div className="grid items-start gap-3.5 min-[1180px]:grid-cols-[minmax(0,1fr)_370px]">
        <Panel className="overflow-hidden">
          <PanelHeader
            title={
              <span>
                {CONSOLE_COPY.evidenceTableTitle}{" "}
                <span className="rounded-md border border-[#e2e8f0] bg-[#f8fafc] px-1.5 py-0.5 text-[10px] font-semibold text-[#64748b]">
                  {CONSOLE_COPY.evidenceTypeCount(visibleSorted.length)}
                </span>
              </span>
            }
            subtitle={CONSOLE_COPY.evidenceTableSub}
          />
          {visibleSorted.length === 0 ? (
            <div className="px-4 py-12 text-center">
              <div className="text-[12.5px] font-semibold text-[#475569]">{CONSOLE_COPY.evidenceEmptyFiltered}</div>
              <div className="mt-1 text-[11.5px] text-[#94a3b8]">{CONSOLE_COPY.evidenceEmptyFilteredHint}</div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-[#eef2f7] text-[10.5px] tracking-[0.4px] text-[#94a3b8] uppercase">
                    <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.evidenceColId}</th>
                    <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.evidenceColType}</th>
                    <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.evidenceColNode}</th>
                    <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.evidenceColVerdict}</th>
                    <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.evidenceColHash}</th>
                    <th className="px-3 py-2 font-semibold">{CONSOLE_COPY.evidenceColTime}</th>
                  </tr>
                </thead>
                <tbody>
                  {grouped.map((group) => (
                    <Fragment key={group.key}>
                      <tr data-evidence-group={group.key} className="bg-[#f8fafc]">
                        <td colSpan={6} className="px-3 py-1.5 text-[10.5px] font-semibold text-[#475569]">
                          {CONSOLE_COPY.evidenceGroupTitle(
                            group.node_identifier,
                            group.station_name,
                            group.items.length,
                          )}
                        </td>
                      </tr>
                      {group.items.map((item) => {
                        const chip = verdictChip(item);
                        const active = selected?.id === item.id;
                        return (
                          <tr
                            key={item.id}
                            data-evidence-id={item.id}
                            onClick={() => setSelectedId(item.id)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                setSelectedId(item.id);
                              }
                            }}
                            tabIndex={0}
                            role="button"
                            aria-pressed={active}
                            className={cn(
                              "cursor-pointer border-b border-[#f1f5f9] text-[11.5px] transition-colors duration-150 last:border-b-0 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none",
                              active ? "bg-[#f5f7ff]" : "hover:bg-[#f8fafc]",
                            )}
                          >
                            <td className="px-3 py-2.5 font-mono text-[10.5px] whitespace-nowrap text-[#4f46e5]">
                              {`EV-${String(item.seq).padStart(3, "0")}`}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap text-[#334155]">
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className={cn(
                                    "grid size-5 place-items-center rounded-md text-[9.5px] font-bold",
                                    item.type === "gate"
                                      ? "bg-[#eef2ff] text-[#3730a3]"
                                      : item.type === "review"
                                        ? "bg-[#fef3c7] text-[#92400e]"
                                        : item.type === "merge"
                                          ? "bg-[#dcfce7] text-[#166534]"
                                          : "bg-[#ede9fe] text-[#5b21b6]",
                                  )}
                                  aria-hidden="true"
                                >
                                  {item.type === "gate" ? "G" : item.type === "review" ? "R" : item.type === "merge" ? "M" : "I"}
                                </span>
                                {item.type_label}
                              </span>
                            </td>
                            <td className="max-w-[230px] px-3 py-2.5">
                              <div className="truncate font-semibold text-[#0f172a]">
                                {item.node_identifier || shortHash(item.node_id, 8)}
                              </div>
                              <div className="mt-0.5 truncate font-mono text-[10px] text-[#94a3b8]">{`${item.run_id} · ${item.path.split("/").pop() ?? ""}`}</div>
                            </td>
                            <td className="px-3 py-2.5">
                              <TonePill tone={chip.tone} className="px-2 text-[10.5px]">
                                {chip.label}
                              </TonePill>
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[10px] whitespace-nowrap text-[#64748b]">
                              {`sha256:${shortHash(item.hash, 8)}…${item.hash.slice(-4)}`}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[10px] whitespace-nowrap text-[#64748b]">
                              {formatClock(item.created_at)}
                            </td>
                          </tr>
                        );
                      })}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <EvidenceDetailPanel
          item={selected}
          snapshot={snapshot}
          onSelectEvidence={setSelectedId}
          onOpenNode={onOpenNode}
          onOpenTrace={onOpenTrace}
        />
      </div>
    </div>
  );
}
