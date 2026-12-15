"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@multica/ui/components/ui/button";
import {
  Activity,
  Archive,
  ArrowRight,
  Check,
  Code2,
  Eye,
  FileSearch,
  Maximize2,
  Minimize2,
  Minus,
  Network,
  PanelRightOpen,
  Plus,
  Rocket,
  Scan,
  ShieldCheck,
  Workflow,
  type IconComponent,
} from "@multica/ui/icons";
import { DELIVERY_COPY } from "./copy";
import { DeliveryGraph } from "./delivery-graph";
import { EvidencePanel } from "./evidence-panel";
import {
  CANVAS_WIDTH,
  DELIVERY_NODES,
  clampZoom,
  getCandidateGate,
  getDeliveryNode,
  getFitZoom,
  type PhaseId,
} from "./model";
import { PhaseTrack } from "./phase-track";

const PHASE_PREVIEW: Record<Exclude<PhaseId, "development">, { icon: IconComponent; color: string; description: string; steps: readonly string[] }> = {
  requirements: {
    icon: FileSearch,
    color: "#52e0ad",
    description: DELIVERY_COPY.requirementsPreview,
    steps: ["调研", "澄清", "需求基线"],
  },
  release: {
    icon: Rocket,
    color: "#f7bf65",
    description: DELIVERY_COPY.releasePreview,
    steps: ["部署", "发布", "终验"],
  },
  retrospective: {
    icon: Archive,
    color: "#a78bfa",
    description: DELIVERY_COPY.retrospectivePreview,
    steps: ["证据归档", "复盘结论", "改进项"],
  },
};

export function DeliveryControlPage() {
  const rootRef = useRef<HTMLDivElement>(null);
  const graphColumnRef = useRef<HTMLDivElement>(null);
  const [activePhase, setActivePhase] = useState<PhaseId>("development");
  const [selectedNode, setSelectedNode] = useState(getDeliveryNode("developer").id);
  const [zoom, setZoom] = useState(0.82);
  const [highlightPath, setHighlightPath] = useState(true);
  const [evidenceOpen, setEvidenceOpen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const node = getDeliveryNode(selectedNode);
  const gate = getCandidateGate(DELIVERY_NODES);

  useEffect(() => {
    const element = graphColumnRef.current;
    if (!element || activePhase !== "development") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const available = entry.contentRect.width - 20;
      setZoom(getFitZoom(available));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [activePhase, evidenceOpen]);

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
      className="h-screen min-h-[790px] min-w-0 overflow-auto bg-[#060910] p-4 text-[#e8f0f8]"
      data-fullscreen={fullscreen}
    >
      <div className="mx-auto flex h-full min-w-[900px] max-w-[1800px] flex-col gap-3">
        <header className="flex min-h-[64px] items-center justify-between gap-6 px-1">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="relative grid size-11 shrink-0 place-items-center rounded-[13px] border border-[#2c5063] bg-[#0b1822] text-[#47d7ff] shadow-[0_0_28px_rgba(71,215,255,.1)]">
              <Network size={22} strokeWidth={1.55} />
              <span className="absolute -right-1 -top-1 size-2.5 rounded-full border-2 border-[#060910] bg-[#47d7ff] shadow-[0_0_10px_#47d7ff]" />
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
              <div className="mt-1 flex items-baseline gap-3">
                <h1 className="truncate text-[22px] font-semibold tracking-[-0.02em] text-[#edf5fb]">
                  {DELIVERY_COPY.requirementTitle}
                </h1>
                <span className="shrink-0 font-mono text-[11px] text-[#577187]">{DELIVERY_COPY.requirementId}</span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-5">
            <HeaderMetric label={DELIVERY_COPY.progress} value="68%" color="#47d7ff" bars={6} />
            <HeaderMetric label={DELIVERY_COPY.gates} value={`${gate.passedCount}/2`} color="#f7bf65" bars={4} />
            <HeaderMetric label={DELIVERY_COPY.activeAgents} value="1" color="#a78bfa" bars={3} />
            <div className="flex items-center gap-2 border-l border-[#1c2b39] pl-5 text-[11px] text-[#6f8498]">
              <span className="size-1.5 rounded-full bg-[#52e0ad] shadow-[0_0_8px_#52e0ad]" />
              {DELIVERY_COPY.live}
            </div>
          </div>
        </header>

        <PhaseTrack active={activePhase} onSelect={setActivePhase} />

        {activePhase === "development" ? (
          <main
            className={`grid min-h-[570px] flex-1 gap-3 ${evidenceOpen ? "grid-cols-[minmax(0,1fr)_330px]" : "grid-cols-1"}`}
          >
            <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[16px] border border-[#1b2a3a] bg-[#080e16]">
              <div className="flex min-h-12 items-center justify-between gap-3 border-b border-[#1b2a3a] px-3 py-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Workflow size={16} className="shrink-0 text-[#47d7ff]" />
                  <h2 className="shrink-0 text-[13px] font-medium text-[#c9d8e4]">{DELIVERY_COPY.developmentMap}</h2>
                  <span className="hidden items-center gap-1.5 rounded-[6px] border border-[#253849] px-2 py-1 text-[10px] text-[#718399] 2xl:flex">
                    <ShieldCheck size={11} className="text-[#f7bf65]" />
                    {DELIVERY_COPY.deterministic}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-pressed={highlightPath}
                    onClick={() => setHighlightPath((value) => !value)}
                    className={highlightPath ? "bg-[#102631] text-[#75d9f2] hover:bg-[#163442] hover:text-[#a2e9fa]" : "text-[#718399] hover:bg-[#142230] hover:text-[#c9d8e4]"}
                  >
                    <Eye />
                    <span className="hidden 2xl:inline">{highlightPath ? DELIVERY_COPY.showAll : DELIVERY_COPY.highlightPath}</span>
                  </Button>
                  <div className="mx-1 h-5 w-px bg-[#1c2d3d]" />
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={DELIVERY_COPY.zoomOut} onClick={() => setZoom((value) => clampZoom(value - 0.1))} className="text-[#718399] hover:bg-[#142230] hover:text-[#d9e7f2]">
                    <Minus />
                  </Button>
                  <span className="w-10 text-center font-mono text-[10px] tabular-nums text-[#718399]">{Math.round(zoom * 100)}%</span>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={DELIVERY_COPY.zoomIn} onClick={() => setZoom((value) => clampZoom(value + 0.1))} className="text-[#718399] hover:bg-[#142230] hover:text-[#d9e7f2]">
                    <Plus />
                  </Button>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={DELIVERY_COPY.fit} onClick={fitGraph} className="text-[#718399] hover:bg-[#142230] hover:text-[#d9e7f2]">
                    <Scan />
                  </Button>
                  {!evidenceOpen ? (
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={DELIVERY_COPY.openEvidence} onClick={() => setEvidenceOpen(true)} className="text-[#75d9f2] hover:bg-[#142230]">
                      <PanelRightOpen />
                    </Button>
                  ) : null}
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={fullscreen ? DELIVERY_COPY.exitFullscreen : DELIVERY_COPY.fullscreen} aria-pressed={fullscreen} onClick={() => void toggleFullscreen()} className="text-[#718399] hover:bg-[#142230] hover:text-[#d9e7f2]">
                    {fullscreen ? <Minimize2 /> : <Maximize2 />}
                  </Button>
                </div>
              </div>

              <div ref={graphColumnRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
                <DeliveryGraph selected={selectedNode} onSelect={setSelectedNode} zoom={zoom} highlightPath={highlightPath} />
              </div>

              <footer className="flex min-h-9 items-center gap-4 border-t border-[#1b2a3a] px-3 py-2 text-[10px] text-[#60768a]">
                <span className="flex shrink-0 items-center gap-2"><i className="block h-px w-5 bg-[#58c7e5]" />{DELIVERY_COPY.mainPath}</span>
                <span className="flex shrink-0 items-center gap-2"><i className="block h-px w-5 border-t border-dashed border-[#d99a58]" />{DELIVERY_COPY.returnPath}</span>
                <span className="ml-auto hidden items-center gap-1.5 text-[#526b7f] xl:flex"><Activity size={11} />{DELIVERY_COPY.autonomy}</span>
              </footer>
            </section>

            {evidenceOpen ? <EvidencePanel node={node} onClose={() => setEvidenceOpen(false)} /> : null}
          </main>
        ) : (
          <PhasePreview phase={activePhase} onBack={() => setActivePhase("development")} />
        )}

        <div className="flex items-center justify-between px-1 text-[10px] text-[#415a6f]">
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
          <span key={`${height}-${index}`} className="w-[3px] rounded-full opacity-70" style={{ height: `${height * 100}%`, background: index === bars - 1 ? color : "#294253" }} />
        ))}
      </div>
      <div>
        <div className="font-mono text-[17px] font-semibold leading-none tabular-nums" style={{ color }}>{value}</div>
        <div className="mt-1 text-[10px] text-[#60768a]">{label}</div>
      </div>
    </div>
  );
}

function PhasePreview({ phase, onBack }: { phase: Exclude<PhaseId, "development">; onBack: () => void }) {
  const preview = PHASE_PREVIEW[phase];
  const Icon = preview.icon;
  return (
    <main className="relative flex min-h-[570px] flex-1 flex-col items-center justify-center overflow-hidden rounded-[16px] border border-[#1b2a3a] bg-[#080e16] px-8">
      <div className="absolute inset-0 opacity-60" style={{ backgroundImage: "linear-gradient(rgba(74,101,128,.07) 1px, transparent 1px), linear-gradient(90deg, rgba(74,101,128,.07) 1px, transparent 1px)", backgroundSize: "24px 24px" }} />
      <div className="relative flex w-full max-w-3xl items-center justify-center">
        {preview.steps.map((step, index) => (
          <div key={step} className="flex flex-1 items-center last:flex-none">
            <div className="flex w-36 flex-col items-center text-center">
              <div className="grid size-16 place-items-center rounded-[18px] border" style={{ borderColor: `${preview.color}45`, background: `${preview.color}0d`, color: preview.color }}>
                {index === 0 && phase === "requirements" ? <Check size={24} /> : index === 1 ? <Icon size={25} /> : <Code2 size={24} />}
              </div>
              <span className="mt-3 text-[14px] font-medium text-[#c7d6e2]">{step}</span>
            </div>
            {index < preview.steps.length - 1 ? <ArrowRight className="mx-4 text-[#334e63]" size={20} /> : null}
          </div>
        ))}
      </div>
      <p className="relative mt-10 max-w-xl text-center text-[13px] leading-6 text-[#71899c]">{preview.description}</p>
      <Button type="button" variant="outline" size="sm" onClick={onBack} className="relative mt-6 border-[#285064] bg-[#0d1c26] text-[#78d5ed] hover:bg-[#132c39] hover:text-[#a4e9f9]">
        <Workflow />
        {DELIVERY_COPY.backToDevelopment}
      </Button>
    </main>
  );
}
