"use client";

import { Button } from "@multica/ui/components/ui/button";
import {
  Activity,
  ArrowDownToLine,
  Check,
  FileText,
  FileCode,
  GitPullRequest,
  ShieldCheck,
  X,
} from "@multica/ui/icons";
import { DELIVERY_COPY, STATUS_LABELS } from "./copy";
import { NODE_ICONS, STATUS_COLORS } from "./delivery-graph";
import type { DeliveryNode } from "./model";

export function EvidencePanel({ node, onClose }: { node: DeliveryNode; onClose: () => void }) {
  const Icon = NODE_ICONS[node.icon];
  const color = STATUS_COLORS[node.status];
  const circumference = 2 * Math.PI * 35;

  return (
    <aside
      aria-label={DELIVERY_COPY.nodeEvidence}
      className="flex min-h-0 flex-col overflow-hidden rounded-[16px] border border-[#1b2a3a] bg-[#0a1019]"
    >
      <header className="flex items-center gap-3 border-b border-[#1b2a3a] px-4 py-4">
        <span
          className="grid size-9 shrink-0 place-items-center rounded-[10px] border"
          style={{ color, borderColor: `${color}42`, background: `${color}0d` }}
        >
          <Icon size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-[15px] font-semibold text-[#e8f0f8]">{node.title}</h2>
            <span className="shrink-0 text-[11px]" style={{ color }}>{STATUS_LABELS[node.status]}</span>
          </div>
          <p className="mt-0.5 text-[11px] text-[#718399]">{node.role}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={DELIVERY_COPY.closeEvidence}
          onClick={onClose}
          className="text-[#718399] hover:bg-[#142230] hover:text-[#d9e7f2]"
        >
          <X />
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <section className="flex items-center gap-4 rounded-[12px] border border-[#1c2c3c] bg-[#0c151f] p-3">
          <div className="relative grid size-[82px] shrink-0 place-items-center">
            <svg className="absolute inset-0 -rotate-90" width="82" height="82" viewBox="0 0 82 82" aria-hidden="true">
              <circle cx="41" cy="41" r="35" fill="none" stroke="#1b2a38" strokeWidth="4" />
              <circle
                cx="41"
                cy="41"
                r="35"
                fill="none"
                stroke={color}
                strokeWidth="4"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={circumference * (1 - node.progress / 100)}
                className="transition-[stroke-dashoffset] duration-200 motion-reduce:transition-none"
              />
            </svg>
            <span className="font-mono text-[17px] font-semibold tabular-nums text-[#e8f0f8]">{node.progress}%</span>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-[#718399]">{DELIVERY_COPY.status}</div>
            <div className="mt-1 text-[14px] font-medium text-[#dce8f2]">{node.statusDetail}</div>
            <div className="mt-2 font-mono text-[11px] tabular-nums" style={{ color }}>{node.timing}</div>
          </div>
        </section>

        <EvidenceSection icon={ArrowDownToLine} title={DELIVERY_COPY.input}>
          <p className="text-[12px] leading-5 text-[#9bafc0]">{node.input}</p>
        </EvidenceSection>

        <EvidenceSection icon={FileCode} title={`${DELIVERY_COPY.output} · ${node.outputs.length}`}>
          <div className="space-y-2">
            {node.outputs.map((output, index) => (
              <div key={output} className="flex items-center gap-2.5 rounded-[9px] border border-[#1b2a38] bg-[#0c141d] px-2.5 py-2">
                {output.includes("MR") ? <GitPullRequest size={14} className="shrink-0 text-[#a78bfa]" /> : <FileCode size={14} className="shrink-0 text-[#62b9d2]" />}
                <span className="min-w-0 flex-1 truncate text-[12px] text-[#b8c7d4]">{output}</span>
                <span className="font-mono text-[9px] text-[#4f677b]">{String(index + 1).padStart(2, "0")}</span>
              </div>
            ))}
          </div>
        </EvidenceSection>

        <EvidenceSection icon={ShieldCheck} title={`${DELIVERY_COPY.acceptance} · ${node.acceptance.length}`}>
          <ul className="space-y-2.5">
            {node.acceptance.map((criterion) => (
              <li key={criterion} className="flex gap-2 text-[12px] leading-5 text-[#9bafc0]">
                <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-[#52e0ad]/10 text-[#52e0ad]">
                  <Check size={10} strokeWidth={2.5} />
                </span>
                {criterion}
              </li>
            ))}
          </ul>
        </EvidenceSection>

        <EvidenceSection icon={Activity} title={DELIVERY_COPY.evidenceChain}>
          <ol className="relative ml-1.5 space-y-4 border-l border-[#243749] pl-4">
            {node.evidence.map((event) => (
              <li key={`${event.time}-${event.text}`} className="relative">
                <span className="absolute -left-[21px] top-1.5 size-2 rounded-full border-2 border-[#0a1019] bg-[#47d7ff] shadow-[0_0_8px_rgba(71,215,255,.5)]" />
                <time className="font-mono text-[10px] tabular-nums text-[#567085]">{event.time}</time>
                <p className="mt-0.5 text-[12px] leading-5 text-[#a9bac8]">{event.text}</p>
              </li>
            ))}
          </ol>
        </EvidenceSection>
      </div>

      <footer className="border-t border-[#1b2a3a] px-4 py-3">
        <div className="flex items-center gap-2 text-[11px] text-[#718399]">
          <FileText size={13} className="text-[#526f84]" />
          <span>{DELIVERY_COPY.runRecord}</span>
          <code className="ml-auto font-mono text-[10px] text-[#7fa2b8]">{node.run}</code>
        </div>
      </footer>
    </aside>
  );
}

function EvidenceSection({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof Activity;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-5">
      <h3 className="mb-2.5 flex items-center gap-2 text-[11px] font-medium text-[#718399]">
        <Icon size={13} />
        {title}
      </h3>
      {children}
    </section>
  );
}
