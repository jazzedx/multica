"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { AlertTriangle, LoaderCircle, RefreshCw } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { CONSOLE_COPY } from "./copy";
import {
  buildConsoleHash,
  parseSnapshotEnvelope,
  resolveInitialLocation,
  SNAPSHOT_ENDPOINT,
  type ConsoleLocation,
  type ConsoleSnapshot,
  type ConsoleView,
  type RunTab,
  type SnapshotEnvelope,
} from "./model";
import { EvidenceView } from "./evidence-view";
import { InboxView } from "./inbox-view";
import { OverviewView } from "./overview-view";
import { buttonClass, headingClass, Panel, subTextClass, TonePill } from "./primitives";
import { RunDetailView } from "./run-detail-view";
import { ConsoleSidebar } from "./sidebar";
import { TraceView } from "./trace-view";

export interface PipelineConsolePageProps {
  initialRun?: string | null;
  initialIssue?: string | null;
  initialDemo?: boolean;
}

async function fetchEnvelope(input: {
  demo: boolean;
  run: string | null;
  issue: string | null;
}): Promise<SnapshotEnvelope> {
  const params = new URLSearchParams();
  params.set("mode", input.demo ? "demo" : "live");
  if (input.run) params.set("run", input.run);
  if (input.issue) params.set("issue", input.issue);
  const raw = await api.request(`${SNAPSHOT_ENDPOINT}?${params.toString()}`);
  const parsed = parseSnapshotEnvelope(raw);
  if (!parsed) throw new Error(CONSOLE_COPY.routeUnavailable);
  return parsed;
}

function readInitialDemo(initialDemo?: boolean): boolean {
  if (initialDemo) return true;
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("demo") === "1";
}

const VIEW_LABEL: Record<ConsoleView, string> = {
  overview: CONSOLE_COPY.navOverview,
  run: CONSOLE_COPY.navOverview,
  inbox: CONSOLE_COPY.navInbox,
  trace: CONSOLE_COPY.navTrace,
  workflow: CONSOLE_COPY.navWorkflow,
  evidence: CONSOLE_COPY.navEvidence,
  settings: CONSOLE_COPY.navSettings,
};

const PLACEHOLDER_COPY: Record<
  Exclude<ConsoleView, "overview" | "run">,
  { title: string; text: string }
> = {
  inbox: { title: CONSOLE_COPY.placeholderInboxTitle, text: CONSOLE_COPY.placeholderInboxText },
  trace: { title: CONSOLE_COPY.placeholderTraceTitle, text: CONSOLE_COPY.placeholderTraceText },
  workflow: { title: CONSOLE_COPY.placeholderWorkflowTitle, text: CONSOLE_COPY.placeholderWorkflowText },
  evidence: { title: CONSOLE_COPY.placeholderEvidenceTitle, text: CONSOLE_COPY.placeholderEvidenceText },
  settings: { title: CONSOLE_COPY.placeholderSettingsTitle, text: CONSOLE_COPY.placeholderSettingsText },
};

function LoadingState() {
  return (
    <div role="status" aria-busy="true" className="space-y-3.5">
      <div className="space-y-2">
        <div className="h-7 w-48 animate-pulse rounded-md bg-[#e2e8f0] motion-reduce:animate-none" />
        <div className="h-4 w-96 max-w-full animate-pulse rounded-md bg-[#eef2f7] motion-reduce:animate-none" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 min-[1180px]:grid-cols-4">
        {[0, 1, 2, 3].map((item) => (
          <Panel key={item} className="h-[104px] animate-pulse bg-[#f8fafc] motion-reduce:animate-none" />
        ))}
      </div>
      <div className="grid gap-3.5 min-[1180px]:grid-cols-[minmax(0,1fr)_300px]">
        <Panel className="h-[320px] animate-pulse bg-[#f8fafc] motion-reduce:animate-none" />
        <Panel className="h-[260px] animate-pulse bg-[#f8fafc] motion-reduce:animate-none" />
      </div>
      <div className="flex items-center gap-2 text-[12px] text-[#64748b]">
        <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {CONSOLE_COPY.loading}
      </div>
    </div>
  );
}

function UnavailableState({
  message,
  code,
  onRetry,
  onUseDemo,
}: {
  message: string;
  code?: string;
  onRetry: () => void;
  onUseDemo: () => void;
}) {
  return (
    <div className="grid min-h-[320px] place-items-center">
      <Panel className="w-full max-w-xl p-6">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[#fef3f2] text-[#b42318]">
            <AlertTriangle className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[16px] font-bold text-[#0f172a]">{CONSOLE_COPY.unavailableTitle}</h2>
            <p className="mt-1 text-[12.5px] leading-5 text-[#475569]">{message}</p>
            {code ? (
              <p className="mt-1 font-mono text-[10.5px] text-[#94a3b8]">{code}</p>
            ) : null}
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={onRetry} className={cn(buttonClass.base, buttonClass.default)}>
                <RefreshCw className="size-3.5" aria-hidden="true" />
                {CONSOLE_COPY.unavailableRetry}
              </button>
              <button type="button" onClick={onUseDemo} className={cn(buttonClass.base, buttonClass.primary)}>
                {CONSOLE_COPY.unavailableDemo}
              </button>
            </div>
          </div>
        </div>
      </Panel>
    </div>
  );
}

function EmptyState({
  title,
  hint,
  actionLabel,
  onAction,
}: {
  title: string;
  hint: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="grid min-h-[240px] place-items-center">
      <Panel className="w-full max-w-lg p-6 text-center">
        <div className="text-[15px] font-bold text-[#0f172a]">{title}</div>
        <p className="mt-1 text-[12.5px] text-[#64748b]">{hint}</p>
        {actionLabel && onAction ? (
          <button
            type="button"
            onClick={onAction}
            className={cn(buttonClass.base, buttonClass.default, "mt-4")}
          >
            {actionLabel}
          </button>
        ) : null}
      </Panel>
    </div>
  );
}

function PlaceholderView({
  view,
  snapshot,
  onBack,
}: {
  view: Exclude<ConsoleView, "overview" | "run">;
  snapshot: ConsoleSnapshot | null;
  onBack: () => void;
}) {
  const copy = PLACEHOLDER_COPY[view];
  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="mb-1 text-[10.5px] font-bold tracking-[1.4px] text-[#4f46e5] uppercase">
            {CONSOLE_COPY.placeholderPlanned}
          </div>
          <h1 className={headingClass}>{copy.title}</h1>
          <p className={cn("mt-1 max-w-[720px]", subTextClass)}>{copy.text}</p>
        </div>
        {view === "inbox" && snapshot ? (
          <TonePill tone="amber">{CONSOLE_COPY.waitingCount(snapshot.metrics.waiting_confirmation)}</TonePill>
        ) : null}
      </div>
      <Panel className="p-6">
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={onBack} className={cn(buttonClass.base, buttonClass.default)}>
            {CONSOLE_COPY.backToConsole}
          </button>
          {snapshot ? (
            <span className="text-[11.5px] text-[#64748b]">
              {`${snapshot.source.state_branch} · ${snapshot.source.revision_short || CONSOLE_COPY.uncertainty}`}
            </span>
          ) : null}
        </div>
        {view === "workflow" && snapshot && snapshot.workflow.stations.length > 0 ? (
          <div className="mt-4 grid gap-2 sm:grid-cols-2 min-[1180px]:grid-cols-3">
            {snapshot.workflow.stations.map((station, index) => (
              <div key={station.status_key} className="rounded-lg border border-[#e2e8f0] bg-[#fbfcfe] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[#0f172a]">{station.name}</span>
                  <span className="font-mono text-[10px] text-[#94a3b8]">{`G${index + 1}`}</span>
                </div>
                <div className="mt-1 font-mono text-[10.5px] text-[#64748b]">{station.status_key}</div>
                <div className="mt-1 text-[10.5px] text-[#94a3b8]">
                  {`${station.handler_type} · ${station.evidence_required.join(", ") || CONSOLE_COPY.uncertainty}`}
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {view === "evidence" && snapshot ? (
          <div className="mt-4 text-[11.5px] text-[#64748b]">
            {CONSOLE_COPY.hashChainValue(
              snapshot.health.hash_chain_ok,
              snapshot.health.hash_chain_verified,
              snapshot.health.hash_chain_total,
            )}
          </div>
        ) : null}
      </Panel>
    </div>
  );
}

function DemoBanner({ onSwitchLive }: { onSwitchLive: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#fedf89] bg-[#fffaeb] px-4 py-2.5 text-[12px] text-[#92400e] min-[1180px]:px-7">
      <div className="flex min-w-0 items-start gap-2">
        <span className="rounded-md bg-[#d97706] px-1.5 py-0.5 text-[10.5px] font-bold tracking-[0.4px] text-white">
          {CONSOLE_COPY.demoBadge}
        </span>
        <span className="min-w-0">
          <b className="font-semibold">{CONSOLE_COPY.demoBannerTitle}</b>
          <span>{` · ${CONSOLE_COPY.demoBannerText}`}</span>
        </span>
      </div>
      <button
        type="button"
        onClick={onSwitchLive}
        className={cn(buttonClass.base, buttonClass.small, "border-[#f7c77a] bg-white text-[#92400e] hover:bg-[#fffaeb]")}
      >
        {CONSOLE_COPY.demoSwitchToLive}
      </button>
    </div>
  );
}

export function PipelineConsolePage({
  initialRun = null,
  initialIssue = null,
  initialDemo,
}: PipelineConsolePageProps) {
  const [demoMode, setDemoMode] = useState(() => readInitialDemo(initialDemo));
  const [location, setLocation] = useState<ConsoleLocation>(() => {
    const hash = typeof window !== "undefined" ? window.location.hash : "";
    return resolveInitialLocation(hash, initialRun ?? null);
  });

  useEffect(() => {
    const onPop = () => {
      const hash = typeof window !== "undefined" ? window.location.hash : "";
      setLocation(resolveInitialLocation(hash, initialRun ?? null));
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("hashchange", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("hashchange", onPop);
    };
  }, [initialRun]);

  const go = useCallback(
    (patch: Partial<ConsoleLocation>) => {
      const next: ConsoleLocation = { ...location, ...patch };
      const hash = buildConsoleHash(next);
      setLocation(next);
      if (typeof window !== "undefined" && window.location.hash !== hash) {
        window.history.pushState(null, "", hash);
      }
    },
    [location],
  );

  const setMode = useCallback((enabled: boolean) => {
    setDemoMode(enabled);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (enabled) url.searchParams.set("demo", "1");
      else url.searchParams.delete("demo");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);

  const runParam = location.view === "run" ? (location.run ?? initialRun ?? null) : null;
  const query = useQuery({
    queryKey: ["custom-pipeline-console", "snapshot", demoMode ? "demo" : "live", runParam, initialIssue],
    queryFn: () => fetchEnvelope({ demo: demoMode, run: runParam, issue: initialIssue ?? null }),
    retry: false,
  });

  const envelope = query.data ?? null;
  const snapshot = envelope && envelope.available ? envelope.snapshot : null;
  const unavailable = envelope && !envelope.available ? envelope : null;
  const refreshing = query.isFetching && !query.isLoading;

  const activeRun = useMemo(() => {
    if (!snapshot) return null;
    if (snapshot.runs.length === 0) return null;
    if (location.view !== "run") return snapshot.runs[0] ?? null;
    const wanted = location.run ?? initialRun ?? snapshot.runs[0]?.id;
    return snapshot.runs.find((run) => run.id === wanted) ?? null;
  }, [snapshot, location, initialRun]);

  let content: ReactNode;
  if (query.isLoading) {
    content = <LoadingState />;
  } else if (query.isError) {
    content = (
      <UnavailableState
        message={query.error instanceof Error ? query.error.message : CONSOLE_COPY.routeUnavailable}
        onRetry={() => void query.refetch()}
        onUseDemo={() => setMode(true)}
      />
    );
  } else if (unavailable) {
    content = (
      <UnavailableState
        message={unavailable.message}
        code={unavailable.code}
        onRetry={() => void query.refetch()}
        onUseDemo={() => setMode(true)}
      />
    );
  } else if (!snapshot) {
    content = (
      <UnavailableState
        message={CONSOLE_COPY.loadingHint}
        onRetry={() => void query.refetch()}
        onUseDemo={() => setMode(true)}
      />
    );
  } else if (location.view === "overview") {
    content =
      snapshot.runs.length === 0 ? (
        <EmptyState title={CONSOLE_COPY.emptyTitle} hint={CONSOLE_COPY.emptyHint} />
      ) : (
        <OverviewView
          snapshot={snapshot}
          refreshing={refreshing}
          onRefresh={() => void query.refetch()}
          onOpenRun={(runId) => go({ view: "run", run: runId, node: null, tab: "dag" })}
        />
      );
  } else if (location.view === "run") {
    content = activeRun ? (
      <RunDetailView
        snapshot={snapshot}
        run={activeRun}
        selectedNodeId={location.node}
        tab={location.tab}
        refreshing={refreshing}
        onRefresh={() => void query.refetch()}
        onBack={() => go({ view: "overview", run: null, node: null, tab: "dag" })}
        onGoTrace={() => go({ view: "trace" })}
        onSelectNode={(nodeId) => go({ view: "run", run: activeRun.id, node: nodeId })}
        onSelectTab={(tab: RunTab) => go({ view: "run", run: activeRun.id, tab })}
      />
    ) : (
      <EmptyState
        title={CONSOLE_COPY.emptyRunTitle}
        hint={CONSOLE_COPY.emptyRunHint}
        actionLabel={CONSOLE_COPY.backOverview}
        onAction={() => go({ view: "overview", run: null, node: null, tab: "dag" })}
      />
    );
  } else if (location.view === "inbox") {
    content = <InboxView snapshot={snapshot} onRefresh={() => void query.refetch()} />;
  } else if (location.view === "trace") {
    content = (
      <TraceView
        snapshot={snapshot}
        onBack={() => go({ view: "overview", run: null, node: null, tab: "dag" })}
        onOpenEvidence={() => go({ view: "evidence" })}
      />
    );
  } else if (location.view === "evidence") {
    content = (
      <EvidenceView
        snapshot={snapshot}
        onOpenNode={(nodeId) =>
          go({ view: "run", run: snapshot.runs[0]?.id ?? null, node: nodeId, tab: "dag" })
        }
        onOpenTrace={() => go({ view: "trace" })}
      />
    );
  } else {
    content = (
      <PlaceholderView
        view={location.view}
        snapshot={snapshot}
        onBack={() => go({ view: "overview", run: null, node: null, tab: "dag" })}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col bg-[#f5f6fa] text-[#0f172a] min-[1180px]:flex-row">
      <ConsoleSidebar
        snapshot={snapshot}
        view={location.view}
        onNavigate={(view) =>
          view === "overview"
            ? go({ view: "overview", run: null, node: null, tab: "dag" })
            : go({ view })
        }
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-[54px] shrink-0 items-center justify-between gap-3 border-b border-[#e2e8f0] bg-white/80 px-4 backdrop-blur-sm min-[1180px]:px-7">
          <div className="flex min-w-0 items-center gap-2 text-[12px] text-[#64748b]">
            <span>{CONSOLE_COPY.breadcrumbWorkspace}</span>
            <span aria-hidden="true" className="text-[#94a3b8]">
              {"/"}
            </span>
            <b className="truncate font-semibold text-[#0f172a]">{VIEW_LABEL[location.view]}</b>
          </div>
          <div className="flex items-center gap-2">
            {snapshot?.source.mode === "demo" ? (
              <TonePill tone="amber" className="px-2 text-[10.5px]">
                {CONSOLE_COPY.demoBadge}
              </TonePill>
            ) : null}
            {snapshot?.source.mode !== "demo" ? (
              <button
                type="button"
                onClick={() => setMode(true)}
                className={cn(buttonClass.base, buttonClass.small, buttonClass.default)}
              >
                {CONSOLE_COPY.demoSwitchToDemo}
              </button>
            ) : null}
          </div>
        </header>
        {snapshot?.source.mode === "demo" ? <DemoBanner onSwitchLive={() => setMode(false)} /> : null}
        <main className="min-h-0 flex-1 overflow-y-auto px-4 py-4 min-[1180px]:px-7 min-[1180px]:py-5">
          <div className="mx-auto w-full max-w-[1360px]">{content}</div>
        </main>
      </div>
    </div>
  );
}
