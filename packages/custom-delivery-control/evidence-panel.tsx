"use client";

import type { ReactNode } from "react";
import { Button } from "@multica/ui/components/ui/button";
import {
  Activity,
  ArrowDownToLine,
  Check,
  FileText,
  FileCode,
  FileSearch,
  GitPullRequest,
  ListChecks,
  Package,
  ShieldCheck,
  Workflow,
  X,
  type IconComponent,
} from "@multica/ui/icons";
import { ARTIFACT_TYPE_LABELS, DELIVERY_COPY, STATUS_LABELS } from "./copy";
import type { ArtifactKind, CandidateGate, DeliveryNode } from "./model";
import { DELIVERY_COLORS, NODE_ICONS, STATUS_COLORS } from "./presentation";

const ARTIFACT_ICONS: Record<ArtifactKind, IconComponent> = {
  plan: Workflow,
  design: FileSearch,
  code: GitPullRequest,
  review: ShieldCheck,
  test: ListChecks,
  build: Package,
};

export function EvidencePanel({ node, gate, onClose }: { node: DeliveryNode; gate: CandidateGate; onClose: () => void }) {
  const Icon = NODE_ICONS[node.icon];
  const color = STATUS_COLORS[node.status];
  const timing = node.id === "build" ? `${gate.passedCount} / ${gate.totalCount} 门禁` : node.timing;
  const circumference = 2 * Math.PI * 35;

  return (
    <aside
      aria-label={DELIVERY_COPY.nodeEvidence}
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-[16px] border border-(--delivery-border) bg-(--delivery-surface)"
    >
      <header className="flex items-center gap-3 border-b border-(--delivery-border) px-4 py-4">
        <span
          className="grid size-9 shrink-0 place-items-center rounded-[10px] border"
          style={{ color, borderColor: `${color}42`, background: `${color}0d` }}
        >
          <Icon size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-body-lg font-semibold text-(--delivery-text)">{node.title}</h2>
            <span className="shrink-0 text-micro" style={{ color }}>{STATUS_LABELS[node.status]}</span>
          </div>
          <p className="mt-0.5 text-micro text-(--delivery-muted)">{node.role}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={DELIVERY_COPY.closeEvidence}
          onClick={onClose}
          className="text-(--delivery-muted) hover:bg-(--delivery-hover) hover:text-(--delivery-heading)"
        >
          <X />
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <section className="flex items-center gap-4 rounded-[12px] border border-(--delivery-border) bg-(--delivery-raised) p-3">
          <div className="relative grid size-[82px] shrink-0 place-items-center">
            <svg className="absolute inset-0 -rotate-90" width="82" height="82" viewBox="0 0 82 82" aria-hidden="true">
              <circle cx="41" cy="41" r="35" fill="none" stroke={DELIVERY_COLORS.borderSoft} strokeWidth="4" />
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
            <span className="font-mono text-title font-semibold tabular-nums text-(--delivery-text)">{node.progress}%</span>
          </div>
          <div className="min-w-0">
            <div className="text-micro text-(--delivery-muted)">{DELIVERY_COPY.status}</div>
            <div className="mt-1 text-body font-medium text-(--delivery-heading)">{node.statusDetail}</div>
            <div className="mt-2 font-mono text-micro tabular-nums" style={{ color }}>{timing}</div>
          </div>
        </section>

        <EvidenceSection icon={ArrowDownToLine} title={DELIVERY_COPY.input}>
          <p className="text-caption leading-5 text-(--delivery-body)">{node.input}</p>
        </EvidenceSection>

        <EvidenceSection icon={FileCode} title={`${DELIVERY_COPY.output} · ${node.outputs.length}`}>
          <div className="space-y-2">
            {node.outputs.map((output) => {
              const ArtifactIcon = ARTIFACT_ICONS[output.kind];
              return (
                <div key={output.title} className="flex items-center gap-2.5 rounded-[9px] border border-(--delivery-border-soft) bg-(--delivery-node) px-2.5 py-2">
                  <ArtifactIcon size={14} className="shrink-0 text-(--delivery-active-bright)" />
                  <span className="min-w-0 flex-1 truncate text-caption text-(--delivery-body)">{output.title}</span>
                  <span className="shrink-0 font-mono text-micro text-(--delivery-faint)">{ARTIFACT_TYPE_LABELS[output.kind]}</span>
                </div>
              );
            })}
          </div>
        </EvidenceSection>

        <EvidenceSection icon={ShieldCheck} title={`${DELIVERY_COPY.acceptance} · ${node.acceptance.length}`}>
          <ul className="space-y-2.5">
            {node.acceptance.map((criterion) => (
              <li key={criterion} className="flex gap-2 text-caption leading-5 text-(--delivery-body)">
                <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-(--delivery-success)/10 text-(--delivery-success)">
                  <Check size={10} strokeWidth={2.5} />
                </span>
                {criterion}
              </li>
            ))}
          </ul>
        </EvidenceSection>

        <EvidenceSection icon={Activity} title={DELIVERY_COPY.evidenceChain}>
          <ol className="relative ml-1.5 space-y-4 border-l border-(--delivery-border-strong) pl-4">
            {node.evidence.map((event) => (
              <li key={`${event.time}-${event.text}`} className="relative">
                <span className="absolute -left-[21px] top-1.5 size-2 rounded-full border-2 border-(--delivery-surface) bg-(--delivery-active) shadow-[0_0_8px_var(--delivery-event-glow)]" />
                <time className="font-mono text-micro tabular-nums text-(--delivery-subtle)">{event.time}</time>
                <p className="mt-0.5 text-caption leading-5 text-(--delivery-body)">{event.text}</p>
              </li>
            ))}
          </ol>
        </EvidenceSection>
      </div>

      <footer className="border-t border-(--delivery-border) px-4 py-3">
        <div className="flex items-center gap-2 text-micro text-(--delivery-muted)">
          <FileText size={13} className="text-(--delivery-subtle)" />
          <span>{DELIVERY_COPY.runRecord}</span>
          <code className="ml-auto font-mono text-micro text-(--delivery-body)">{node.run}</code>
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
  icon: IconComponent;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="mt-5">
      <h3 className="mb-2.5 flex items-center gap-2 text-micro font-medium text-(--delivery-muted)">
        <Icon size={13} />
        {title}
      </h3>
      {children}
    </section>
  );
}
