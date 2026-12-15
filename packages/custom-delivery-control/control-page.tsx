"use client";

import { Fragment } from "react";
import { useOptionalNavigation } from "@multica/views/navigation";
import { DELIVERY_COPY } from "./copy";
import {
  DELIVERY_METRICS,
  OVERVIEW_STEPS,
  REQUIREMENTS,
  getGroupedRequirements,
  tabFromParam,
  type DeliveryMetric,
  type DeliveryTab,
  type OverviewStep,
  type RequirementGroup,
} from "./model";
import { PhaseTrack } from "./phase-track";

/** The chat route the mockup's "新建需求" button jumps to. */
function chatPathFrom(pathname: string | undefined): string {
  const match = pathname?.match(/^(.*)\/delivery\/?$/);
  return match ? `${match[1]}/chat` : "/chat";
}

export function DeliveryControlPage({ tab }: { tab?: DeliveryTab } = {}) {
  const navigation = useOptionalNavigation();
  const activeTab = tab ?? tabFromParam(navigation?.searchParams.get("tab"));
  const chatPath = chatPathFrom(navigation?.pathname);

  return (
    <div
      className="flex min-h-screen flex-col bg-[#060910] p-[18px] text-[#e8f0f8]"
      style={{ fontFamily: '"Microsoft YaHei", "PingFang SC", "Segoe UI", system-ui, sans-serif' }}
      data-tab={activeTab}
    >
      <div className="mx-auto flex min-h-[calc(100vh-36px)] w-full max-w-[1280px] flex-1 flex-col gap-3">
        <Header />
        <PhaseTrack />
        {activeTab === "overview" ? <OverviewPanel /> : <RequirementPanel onNew={() => navigation?.push(chatPath)} />}
        <footer className="flex items-center justify-between px-0.5 text-[10px] text-[#415a6f]">
          <span className="text-[#7d94a6]">{DELIVERY_COPY.footerNote}</span>
          <span>{DELIVERY_COPY.footerRight}</span>
        </footer>
      </div>
    </div>
  );
}

function Header() {
  return (
    <header className="flex min-h-[66px] items-center justify-between gap-6 px-1">
      <div className="flex min-w-0 items-center gap-3.5">
        <div className="grid size-11 shrink-0 place-items-center rounded-[13px] border border-[#2c5063] bg-[#0b1822] text-[21px] text-[#47d7ff]">
          {DELIVERY_COPY.brandGlyph}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[11px] text-[#6f8498]">
            <span className="font-mono text-[#89a2b6]">{DELIVERY_COPY.product}</span>
            <span className="text-[#334b60]">/</span>
            <span>{DELIVERY_COPY.layer}</span>
            <span className="rounded-[5px] border border-[#244151] bg-[#0d1b25] px-1.5 py-0.5 font-mono text-[9px] text-[#66bfd8]">
              {DELIVERY_COPY.demo}
            </span>
          </div>
          <h1 className="mt-1 text-[22px] font-semibold tracking-[-0.02em]">{DELIVERY_COPY.title}</h1>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-5">
        {DELIVERY_METRICS.map((metric) => (
          <HeaderMetric key={metric.label} {...metric} />
        ))}
        <div className="flex items-center gap-2 border-l border-[#1c2b39] pl-[18px] text-[11px] text-[#6f8498]">
          <span className="size-1.5 rounded-full bg-[#52e0ad] shadow-[0_0_8px_#52e0ad]" />
          {DELIVERY_COPY.live}
        </div>
      </div>
    </header>
  );
}

function HeaderMetric({ label, value, color, bars }: DeliveryMetric) {
  return (
    <div className="flex items-center gap-2.5">
      <div className="flex h-[26px] items-end gap-[2px]" aria-hidden="true">
        {bars.map((height, index) => (
          <span
            key={`${height}-${index}`}
            className="w-[3px] rounded-[2px] opacity-75"
            style={{ height: `${height * 100}%`, background: index === bars.length - 1 ? color : "#294253" }}
          />
        ))}
      </div>
      <div>
        <div className="font-mono text-[17px] leading-none tabular-nums" style={{ color }}>
          {value}
        </div>
        <div className="mt-1 text-[10px] text-[#60768a]">{label}</div>
      </div>
    </div>
  );
}

function OverviewPanel() {
  return (
    <section
      aria-label="需求阶段概览"
      className="relative flex min-h-[420px] flex-1 flex-col items-center justify-center overflow-hidden rounded-[16px] border border-[#1b2a3a] bg-[#080e16] px-7 py-[34px]"
    >
      <div
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{
          backgroundImage:
            "linear-gradient(rgba(74,101,128,.07) 1px, transparent 1px), linear-gradient(90deg, rgba(74,101,128,.07) 1px, transparent 1px)",
          backgroundSize: "24px 24px",
        }}
      />
      <div className="relative flex items-center gap-[26px]">
        <div className="w-[120px] rounded-[12px] border border-dashed border-[#3a536b] bg-[#0a121c] px-3 py-4 text-center">
          <div className="text-[22px] text-[#8aa2b6]">{DELIVERY_COPY.sourceGlyph}</div>
          <div className="mt-2 text-[12px] text-[#b9cbd9]">{DELIVERY_COPY.sourceName}</div>
          <div className="mt-1 text-[10px] text-[#526b7f]">{DELIVERY_COPY.sourceHint}</div>
        </div>
        <span className="relative h-px w-[46px] bg-[#3a536b] after:absolute after:-right-px after:-top-[3px] after:border-l-[6px] after:border-y-[3.5px] after:border-y-transparent after:border-l-[#3a536b] after:content-['']" />
        {OVERVIEW_STEPS.map((step, index) => (
          <Fragment key={step.name}>
            <StepBox step={step} />
            {index < OVERVIEW_STEPS.length - 1 ? <span className="text-[22px] text-[#334e63]">{DELIVERY_COPY.arrowGlyph}</span> : null}
          </Fragment>
        ))}
      </div>
      <div className="relative mt-[26px] flex items-center gap-2 rounded-[10px] border border-dashed border-[#2f6a56] bg-[#0c1a19] px-4 py-2 text-[11px] text-[#8fd9be]">
        <span className="text-[15px] text-[#52e0ad]">{DELIVERY_COPY.loopGlyph}</span>
        <span>{DELIVERY_COPY.loopNote}</span>
      </div>
      <div className="relative mr-[60px] mt-[18px] flex flex-col items-center self-end">
        <span className="text-[18px] leading-none text-[#3c6b5d]">{DELIVERY_COPY.downGlyph}</span>
        <div className="mt-1 rounded-[12px] border border-[#2f6a56] bg-[#0d201b] px-[18px] py-3 text-center">
          <span className="block text-[10px] text-[#6fb99a]">{DELIVERY_COPY.outputTag}</span>
          <b className="mt-1 block text-[13px] font-semibold text-[#a6e9d0]">{DELIVERY_COPY.outputValue}</b>
        </div>
      </div>
      <p className="relative mt-[22px] text-[12px] text-[#71899c]">
        {DELIVERY_COPY.flowCaptionBefore}
        <b className="font-medium text-[#52e0ad]">{DELIVERY_COPY.flowCaptionHighlight}</b>
        {DELIVERY_COPY.flowCaptionAfter}
      </p>
    </section>
  );
}

function StepBox({ step }: { step: OverviewStep }) {
  const glyph = step.icon === "check" ? "✓" : step.icon === "analysis" ? "◇" : "</>";
  return (
    <div className="flex flex-col items-center">
      <div
        className={`grid size-[62px] place-items-center rounded-[18px] border text-[27px] ${
          step.neutral ? "border-[#253849] bg-[#0d1a24] text-[#718399]" : "border-[#2f6a56] bg-[#0d201b] text-[#52e0ad]"
        }`}
      >
        {glyph}
      </div>
      <div className="mt-3 text-[14px] text-[#c7d6e2]">{step.name}</div>
      <div className={`mt-1.5 text-[10px] ${step.neutral ? "text-[#8aa2b6]" : "text-[#52e0ad]"}`}>{step.tag}</div>
    </div>
  );
}

const FILTERS = [
  DELIVERY_COPY.filterStatus,
  DELIVERY_COPY.filterRepo,
  DELIVERY_COPY.filterPriority,
  DELIVERY_COPY.filterTarget,
];

function RequirementPanel({ onNew }: { onNew: () => void }) {
  const groups = getGroupedRequirements();
  return (
    <>
      <section aria-label={DELIVERY_COPY.listTitle} className="flex flex-col rounded-[16px] border border-[#1b2a3a] bg-[#080e16]">
        <div className="flex items-center justify-between gap-3 border-b border-[#1b2a3a] px-4 py-[11px]">
          <div className="flex items-center gap-2.5 whitespace-nowrap text-[13px] text-[#c9d8e4]">
            {DELIVERY_COPY.listTitle}
            <span className="rounded-[6px] border border-[#253849] px-[7px] py-0.5 font-mono text-[10px] text-[#718399]">
              {REQUIREMENTS.length}{DELIVERY_COPY.countSuffix}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-[7px]">
            <span className="rounded-[7px] border border-[#5d482a] bg-[#1c1710] px-[9px] py-[5px] text-[11px] text-[#f7bf65]">
              {DELIVERY_COPY.filterMine}
            </span>
            {FILTERS.map((filter) => (
              <span key={filter} className="rounded-[7px] border border-[#253849] bg-[#0b1620] px-[9px] py-[5px] text-[11px] text-[#8fa4b6]">
                {filter}
              </span>
            ))}
            <input
              type="search"
              readOnly
              aria-label="关键字搜索"
              placeholder={DELIVERY_COPY.searchPlaceholder}
              className="w-[140px] rounded-[7px] border border-[#253849] bg-[#0a121c] px-[10px] py-[5px] text-[11px] text-[#60768a] outline-none placeholder:text-[#60768a] focus-visible:border-[#2c7a96]"
            />
            <button
              type="button"
              aria-label={DELIVERY_COPY.newRequirement}
              onClick={onNew}
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[#2c7a96] bg-[#0d2a36] px-3 py-1.5 text-[12px] font-medium text-[#7fe0f7] transition-colors hover:bg-[#123b4a] motion-reduce:transition-none"
            >
              {DELIVERY_COPY.newRequirementLabel}
            </button>
          </div>
        </div>
        <div className="px-3 pb-3">
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr>
                <th className="w-[104px] border-b border-[#1b2a3a] bg-[#0b141e] px-[10px] py-[9px] text-left text-[10px] font-medium text-[#6f8498]">
                  {DELIVERY_COPY.colId}
                </th>
                <th className="border-b border-[#1b2a3a] bg-[#0b141e] px-[10px] py-[9px] text-left text-[10px] font-medium text-[#6f8498]">
                  {DELIVERY_COPY.colTitle}
                </th>
                <th className="w-[116px] border-b border-[#1b2a3a] bg-[#0b141e] px-[10px] py-[9px] text-left text-[10px] font-medium text-[#6f8498]">
                  {DELIVERY_COPY.colStatus}
                </th>
                <th className="w-[62px] border-b border-[#1b2a3a] bg-[#0b141e] px-[10px] py-[9px] text-left text-[10px] font-medium text-[#6f8498]">
                  {DELIVERY_COPY.colPriority}
                </th>
              </tr>
            </thead>
            <tbody>
              {groups.map(({ group, rows }) => (
                <Fragment key={group.id}>
                  <GroupRow group={group} />
                  {rows.map((row) => (
                    <tr key={row.id} data-requirement={row.id}>
                      <td className="border-b border-[#142231] px-[10px] py-[10px] font-mono text-[11px] text-[#8aa2b6]">{row.id}</td>
                      <td className="border-b border-[#142231] px-[10px] py-[10px] font-medium text-[#dbe7f1]">{row.title}</td>
                      <td className="border-b border-[#142231] px-[10px] py-[10px]">
                        <span
                          className="inline-block whitespace-nowrap rounded-[5px] border px-[7px] py-0.5 text-[10px]"
                          style={{ borderColor: `${group.color}70`, background: `${group.color}14`, color: group.color }}
                        >
                          {row.status}
                        </span>
                      </td>
                      <td className="border-b border-[#142231] px-[10px] py-[10px]">
                        <span className="rounded-[4px] border border-[#3b3350] bg-[#171326] px-[5px] py-0.5 text-[9px] text-[#b9a3e8]">
                          {row.priority}
                        </span>
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="flex items-center gap-[10px] rounded-[12px] border border-dashed border-[#2c7a96] bg-[#0a1c26] px-[14px] py-[10px] text-[11px] text-[#8fd9ee]">
        <span>
          {DELIVERY_COPY.jumpHint}
          <b className="font-semibold text-[#7fe0f7]">{DELIVERY_COPY.jumpHighlight}</b>
        </span>
        <span className="ml-auto text-[10px] text-[#52e0ad]">{DELIVERY_COPY.jumpTag}</span>
      </div>

      <div className="flex flex-col gap-[9px] rounded-[14px] border border-[#1b2a3a] bg-[#080e16] p-3.5">
        <div className="flex items-center gap-2 text-[12px] text-[#c9d8e4]">
          {DELIVERY_COPY.mikiTitle}
          <span className="rounded-[5px] border border-[#2f6a56] bg-[#0d201b] px-1.5 text-[9px] text-[#52e0ad]">{DELIVERY_COPY.mikiTag}</span>
        </div>
        <div className="flex items-center gap-2 text-[11px] text-[#8fd9ee]">
          {DELIVERY_COPY.mikiRefLabel}
          <span className="rounded-[6px] border border-[#2c7a96] bg-[#0d2a36] px-2 py-0.5 text-[10px]">{DELIVERY_COPY.mikiRefChip}</span>
          {DELIVERY_COPY.mikiRefText}
        </div>
        <div className="rounded-[9px] border border-[#253849] bg-[#0a121c] px-[11px] py-[9px] text-[11px] text-[#60768a]">
          {DELIVERY_COPY.mikiInput}
        </div>
      </div>
    </>
  );
}

function GroupRow({ group }: { group: RequirementGroup }) {
  return (
    <tr data-group={group.id}>
      <td colSpan={4} className="border-b border-[#1b2a3a] bg-[#0a121c] px-[10px] py-[7px] text-[11px] font-semibold">
        <span className="mr-[7px] inline-block h-[11px] w-[3px] rounded-[2px] align-[-1px]" style={{ background: group.color }} />
        <span style={{ color: group.color }}>{group.name}</span>
        <span className="ml-2 text-[10px] font-normal text-[#526b7f]">{group.caption}</span>
      </td>
    </tr>
  );
}
