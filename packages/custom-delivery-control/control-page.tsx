"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@multica/ui/components/ui/button";
import {
  Activity,
  ArrowRight,
  Check,
  Code2,
  Eye,
  Maximize2,
  Minimize2,
  Minus,
  Network,
  PanelRightOpen,
  Plus,
  Scan,
  ShieldCheck,
  Workflow,
} from "@multica/ui/icons";
import { DELIVERY_COPY } from "./copy";
import { DeliveryGraph } from "./delivery-graph";
import { EvidencePanel } from "./evidence-panel";
import {
  CANVAS_WIDTH,
  DELIVERY_NODES,
  DEVELOPMENT_PHASE,
  INITIAL_ZOOM,
  clampZoom,
  getCandidateGate,
  getDeliveryNode,
  getFitZoom,
  type PhaseId,
} from "./model";
import { PhaseTrack } from "./phase-track";
import { DELIVERY_COLORS, DELIVERY_THEME, PHASE_PRESENTATION } from "./presentation";

const PHASE_PREVIEW: Record<Exclude<PhaseId, "development">, { description: string; steps: readonly string[] }> = {
  requirements: {
    description: DELIVERY_COPY.requirementsPreview,
    steps: ["调研", "澄清", "需求基线"],
  },
  release: {
    description: DELIVERY_COPY.releasePreview,
    steps: ["部署", "发布", "终验"],
  },
  retrospective: {
    description: DELIVERY_COPY.retrospectivePreview,
    steps: ["证据归档", "复盘结论", "改进项"],
  },
};

export function DeliveryControlPage() {
  const rootRef = useRef<HTMLDivElement>(null);
  const graphColumnRef = useRef<HTMLDivElement>(null);
  const [activePhase, setActivePhase] = useState<PhaseId>("development");
  const [selectedNode, setSelectedNode] = useState(getDeliveryNode("developer").id);
  const [zoom, setZoom] = useState(INITIAL_ZOOM);
  const [highlightPath, setHighlightPath] = useState(true);
  const [evidenceOpen, setEvidenceOpen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const node = getDeliveryNode(selectedNode);
  const gate = getCandidateGate(DELIVERY_NODES);

  useEffect(() => {
    const onFullscreenChange = () => setFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  async function toggleFullscreen() {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await rootRef.current?.requestFullscreen();
  }

  function fitGraph() {
    const available = (graphColumnRef.current?.clientWidth ?? CANVAS_WIDTH) - 20;
    setZoom(getFitZoom(available));
  }

  return (
    <div
      ref={rootRef}
      className="h-screen min-h-[790px] min-w-0 overflow-auto bg-(--delivery-page) p-4 text-(--delivery-text)"
      style={DELIVERY_THEME}
      data-fullscreen={fullscreen}
    >
      <div className="mx-auto flex h-full min-w-[900px] max-w-[1800px] flex-col gap-3">
        <header className="flex min-h-[64px] items-center justify-between gap-6 px-1">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="relative grid size-11 shrink-0 place-items-center rounded-[13px] border border-(--delivery-border-strong) bg-(--delivery-raised) text-(--delivery-active) shadow-[0_0_28px_var(--delivery-active-glow)]">
              <Network size={22} strokeWidth={1.55} />
              <span className="absolute -right-1 -top-1 size-2.5 rounded-full border-2 border-(--delivery-page) bg-(--delivery-active) shadow-[0_0_10px_var(--delivery-active)]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-micro text-(--delivery-subtle)">
                <span className="font-mono text-(--delivery-body)">{DELIVERY_COPY.product}</span>
                <span className="text-(--delivery-faint)">/</span>
                <span>{DELIVERY_COPY.layer}</span>
                <span className="rounded-[5px] border border-(--delivery-border-strong) bg-(--delivery-raised) px-1.5 py-0.5 font-mono text-micro text-(--delivery-active-bright)">
                  {DELIVERY_COPY.demo}
                </span>
              </div>
              <div className="mt-1 flex items-baseline gap-3">
                <h1 className="truncate text-display-sm font-semibold tracking-[-0.02em] text-(--delivery-heading)">
                  {DELIVERY_COPY.requirementTitle}
                </h1>
                <span className="shrink-0 font-mono text-micro text-(--delivery-subtle)">{DELIVERY_COPY.requirementId}</span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-5">
            <HeaderMetric label={DELIVERY_COPY.progress} value={`${DEVELOPMENT_PHASE.progress}%`} color={DELIVERY_COLORS.active} bars={6} />
            <HeaderMetric label={DELIVERY_COPY.gates} value={`${gate.passedCount}/${gate.totalCount}`} color={DELIVERY_COLORS.warning} bars={4} />
            <HeaderMetric label={DELIVERY_COPY.activeAgents} value="1" color={DELIVERY_COLORS.planning} bars={3} />
            <div className="flex items-center gap-2 border-l border-(--delivery-border) pl-5 text-micro text-(--delivery-subtle)">
              <span className="size-1.5 rounded-full bg-(--delivery-success) shadow-[0_0_8px_var(--delivery-success)]" />
              {DELIVERY_COPY.live}
            </div>
          </div>
        </header>

        <PhaseTrack active={activePhase} onSelect={setActivePhase} />

        {activePhase === "development" ? (
          <main className="flex min-h-[570px] flex-1 gap-3 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150 motion-reduce:animate-none">
            <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[16px] border border-(--delivery-border) bg-(--delivery-panel)">
              <div className="flex min-h-12 items-center justify-between gap-3 border-b border-(--delivery-border) px-3 py-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Workflow size={16} className="shrink-0 text-(--delivery-active)" />
                  <h2 className="shrink-0 text-label font-medium text-(--delivery-body)">{DELIVERY_COPY.developmentMap}</h2>
                  <span className="hidden items-center gap-1.5 rounded-[6px] border border-(--delivery-border-strong) px-2 py-1 text-micro text-(--delivery-muted) 2xl:flex">
                    <ShieldCheck size={11} className="text-(--delivery-warning)" />
                    {DELIVERY_COPY.deterministic}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant={highlightPath ? "brandSubtle" : "ghost"}
                    size="sm"
                    aria-label={highlightPath ? DELIVERY_COPY.hideHighlight : DELIVERY_COPY.highlightPath}
                    aria-pressed={highlightPath}
                    onClick={() => setHighlightPath((value) => !value)}
                    className={highlightPath ? "bg-(--delivery-selected) text-(--delivery-active-bright) hover:bg-(--delivery-hover) hover:text-(--delivery-heading)" : "text-(--delivery-muted) hover:bg-(--delivery-hover) hover:text-(--delivery-heading)"}
                  >
                    <Eye />
                    <span className="hidden 2xl:inline">{highlightPath ? DELIVERY_COPY.showAll : DELIVERY_COPY.highlightPath}</span>
                  </Button>
                  <div className="mx-1 h-5 w-px bg-(--delivery-border)" />
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={DELIVERY_COPY.zoomOut} onClick={() => setZoom((value) => clampZoom(value - 0.1))} className="text-(--delivery-muted) hover:bg-(--delivery-hover) hover:text-(--delivery-heading)">
                    <Minus />
                  </Button>
                  <span className="w-10 text-center font-mono text-micro tabular-nums text-(--delivery-muted)">{Math.round(zoom * 100)}%</span>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={DELIVERY_COPY.zoomIn} onClick={() => setZoom((value) => clampZoom(value + 0.1))} className="text-(--delivery-muted) hover:bg-(--delivery-hover) hover:text-(--delivery-heading)">
                    <Plus />
                  </Button>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={DELIVERY_COPY.fit} onClick={fitGraph} className="text-(--delivery-muted) hover:bg-(--delivery-hover) hover:text-(--delivery-heading)">
                    <Scan />
                  </Button>
                  {!evidenceOpen ? (
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={DELIVERY_COPY.openEvidence} onClick={() => setEvidenceOpen(true)} className="text-(--delivery-active-bright) hover:bg-(--delivery-hover)">
                      <PanelRightOpen />
                    </Button>
                  ) : null}
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={fullscreen ? DELIVERY_COPY.exitFullscreen : DELIVERY_COPY.fullscreen} aria-pressed={fullscreen} onClick={() => void toggleFullscreen()} className="text-(--delivery-muted) hover:bg-(--delivery-hover) hover:text-(--delivery-heading)">
                    {fullscreen ? <Minimize2 /> : <Maximize2 />}
                  </Button>
                </div>
              </div>

              <div ref={graphColumnRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
                <DeliveryGraph selected={selectedNode} onSelect={setSelectedNode} zoom={zoom} highlightPath={highlightPath} gate={gate} />
              </div>

              <footer className="flex min-h-9 items-center gap-4 border-t border-(--delivery-border) px-3 py-2 text-micro text-(--delivery-subtle)">
                <span className="flex shrink-0 items-center gap-2"><i className="block h-px w-5 bg-(--delivery-active-bright)" />{DELIVERY_COPY.mainPath}</span>
                <span className="flex shrink-0 items-center gap-2"><i className="block h-px w-5 border-t border-dashed border-(--delivery-return)" />{DELIVERY_COPY.returnPath}</span>
                <span className="ml-auto hidden items-center gap-1.5 text-(--delivery-faint) xl:flex"><Activity size={11} />{DELIVERY_COPY.autonomy}</span>
              </footer>
            </section>

            <div
              aria-hidden={!evidenceOpen}
              inert={!evidenceOpen}
              className={`min-h-0 shrink-0 overflow-hidden transition-[width,opacity] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none ${evidenceOpen ? "w-[330px] opacity-100" : "pointer-events-none w-0 opacity-0"}`}
            >
              <div className="h-full w-[330px]">
                <EvidencePanel node={node} gate={gate} onClose={() => setEvidenceOpen(false)} />
              </div>
            </div>
          </main>
        ) : (
          <PhasePreview phase={activePhase} onBack={() => setActivePhase("development")} />
        )}

        <div className="flex items-center justify-between px-1 text-micro text-(--delivery-faint)">
          <span>{DELIVERY_COPY.viewOnly}</span>
          <span>{DELIVERY_COPY.outerReturn}</span>
        </div>
      </div>
    </div>
  );
}

function HeaderMetric({ label, value, color, bars }: { label: string; value: string; color: string; bars: number }) {
  return (
    <div className="flex items-center gap-2.5">
      <div className="flex h-7 items-end gap-[2px]" aria-hidden="true">
        {[0.38, 0.66, 0.5, 0.84, 0.7, 1].slice(0, bars).map((height, index) => (
          <span key={`${height}-${index}`} className="w-[3px] rounded-full opacity-70" style={{ height: `${height * 100}%`, background: index === bars - 1 ? color : DELIVERY_COLORS.metricTrack }} />
        ))}
      </div>
      <div>
        <div className="font-mono text-title font-semibold leading-none tabular-nums" style={{ color }}>{value}</div>
        <div className="mt-1 text-micro text-(--delivery-subtle)">{label}</div>
      </div>
    </div>
  );
}

function PhasePreview({ phase, onBack }: { phase: Exclude<PhaseId, "development">; onBack: () => void }) {
  const preview = PHASE_PREVIEW[phase];
  const { icon: Icon, color } = PHASE_PRESENTATION[phase];
  return (
    <main className="relative flex min-h-[570px] flex-1 flex-col items-center justify-center overflow-hidden rounded-[16px] border border-(--delivery-border) bg-(--delivery-panel) px-8 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150 motion-reduce:animate-none">
      <div
        className="absolute inset-0 opacity-60"
        style={{
          backgroundImage: `linear-gradient(${DELIVERY_COLORS.grid} 1px, transparent 1px), linear-gradient(90deg, ${DELIVERY_COLORS.grid} 1px, transparent 1px)`,
          backgroundSize: "24px 24px",
        }}
      />
      <div className="relative flex w-full max-w-3xl items-center justify-center">
        {preview.steps.map((step, index) => (
          <div key={step} className="flex flex-1 items-center last:flex-none">
            <div className="flex w-36 flex-col items-center text-center">
              <div className="grid size-16 place-items-center rounded-[18px] border" style={{ borderColor: `${color}45`, background: `${color}0d`, color }}>
                {index === 0 && phase === "requirements" ? <Check size={24} /> : index === 1 ? <Icon size={25} /> : <Code2 size={24} />}
              </div>
              <span className="mt-3 text-body font-medium text-(--delivery-body)">{step}</span>
            </div>
            {index < preview.steps.length - 1 ? <ArrowRight className="mx-4 text-(--delivery-faint)" size={20} /> : null}
          </div>
        ))}
      </div>
      <p className="relative mt-10 max-w-xl text-center text-label leading-6 text-(--delivery-muted)">{preview.description}</p>
      <Button type="button" variant="outline" size="sm" onClick={onBack} className="relative mt-6 border-(--delivery-border-strong) bg-(--delivery-raised) text-(--delivery-active-bright) hover:bg-(--delivery-hover) hover:text-(--delivery-heading)">
        <Workflow />
        {DELIVERY_COPY.backToDevelopment}
      </Button>
    </main>
  );
}
