"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { issueRouteRef, paths, useWorkspaceSlug } from "@multica/core/paths";
import { AlertTriangle, LoaderCircle, RefreshCw } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { CONSOLE_COPY } from "./copy";
import {
  buildConsoleHash,
  parseSnapshotEnvelope,
  resolveInitialLocation,
  SNAPSHOT_ENDPOINT,
  type ConsoleLocation,
  type ConsoleView,
  type RunTab,
  type SnapshotEnvelope,
} from "./model";
import { EvidenceView } from "./evidence-view";
import { ConsoleChatView } from "./chat-view";
import { InboxView, type InboxIssueLink } from "./inbox-view";
import { MyTasksView } from "./my-tasks-view";
import { OverviewView } from "./overview-view";
import { buttonClass, Panel, TonePill } from "./primitives";
import { RunDetailView } from "./run-detail-view";
import { SettingsView } from "./settings-view";
import { ConsoleSidebar } from "./sidebar";
import { TraceView } from "./trace-view";
import { WorkflowView } from "./workflow-view";
import { WorkspaceView } from "./workspace-view";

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
  workspace: CONSOLE_COPY.navWorkspace,
  inbox: CONSOLE_COPY.navInbox,
  mytasks: CONSOLE_COPY.navMyTasks,
  trace: CONSOLE_COPY.navTrace,
  workflow: CONSOLE_COPY.navWorkflow,
  evidence: CONSOLE_COPY.navEvidence,
  settings: CONSOLE_COPY.navSettings,
  chat: CONSOLE_COPY.navChat,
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
  const workspaceSlug = useWorkspaceSlug();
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
      if (patch.view && patch.view !== "inbox") {
        next.inboxIssue = null;
        next.inboxStatus = null;
        next.signoff = null;
      }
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

  const query = useQuery({
    // One shared snapshot cache for every console view. Keying it by the
    // selected run created separate Infinity-stale caches, so signing off in
    // run detail left the overview list and sidebar badge showing older state.
    queryKey: ["custom-pipeline-console", "snapshot", demoMode ? "demo" : "live", initialIssue],
    queryFn: () => fetchEnvelope({ demo: demoMode, run: null, issue: initialIssue ?? null }),
    staleTime: 0,
    refetchOnWindowFocus: true,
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

  const workspacePipeline = useMemo(() => {
    if (!snapshot || snapshot.source.mode === "demo") return null;
    return { runs: snapshot.runs, nodes: snapshot.nodes };
  }, [snapshot]);

  const issueHref = workspaceSlug
    ? (issue: InboxIssueLink) => paths.workspace(workspaceSlug).issueDetail(issueRouteRef(issue))
    : undefined;

  let content: ReactNode;
  if (location.view === "chat") {
    content = <ConsoleChatView />;
  } else if (location.view === "workspace") {
    content = (
      <WorkspaceView
        filters={{
          q: location.q ?? null,
          status: location.status ?? null,
          project: location.project ?? null,
          page: location.page ?? null,
        }}
        onFiltersChange={(patch) => go(patch)}
        pipeline={workspacePipeline}
        onOpenRun={(runId, nodeId) =>
          go({ view: "run", run: runId, node: nodeId, tab: "dag" })
        }
      />
    );
  } else if (query.isLoading) {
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
        onGoInbox={() => go({ view: "inbox", run: null, node: null, tab: "dag" })}
        onSelectNode={(nodeId) => go({ view: "run", run: activeRun.id, node: nodeId })}
        onSelectTab={(tab: RunTab) => go({ view: "run", run: activeRun.id, tab })}
        issueHref={issueHref}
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
    content = (
      <InboxView
        snapshot={snapshot}
        onRefresh={() => void query.refetch()}
        onOpenRun={(runId, nodeId) => go({ view: "run", run: runId, node: nodeId, tab: "evidence" })}
        issueHref={issueHref}
        focus={{
          issue: location.inboxIssue ?? null,
          status: location.inboxStatus ?? null,
          signoffId: location.signoff ?? null,
        }}
      />
    );
  } else if (location.view === "mytasks") {
    content = (
      <MyTasksView
        snapshot={snapshot}
        onOpenRun={(nodeId, runId) =>
          go({ view: "run", run: runId, node: nodeId, tab: "dag" })
        }
      />
    );
  } else if (location.view === "trace") {
    const traceRunId = location.run ?? snapshot.runs[0]?.id ?? null;
    content = (
      <TraceView
        snapshot={snapshot}
        runId={traceRunId}
        onBack={() => go({ view: "run", run: traceRunId, node: null, tab: "dag" })}
        onOpenEvidence={() => go({ view: "evidence" })}
      />
    );
  } else if (location.view === "evidence") {
    content = (
      <EvidenceView
        snapshot={snapshot}
        onOpenNode={(nodeId, runId) =>
          go({
            view: "run",
            run: runId ?? location.run ?? snapshot.runs[0]?.id ?? null,
            node: nodeId,
            tab: "dag",
          })
        }
        onOpenTrace={(runId) =>
          go({
            view: "trace",
            run: runId ?? location.run ?? snapshot.runs[0]?.id ?? null,
            node: null,
            tab: "dag",
          })
        }
      />
    );
  } else if (location.view === "workflow") {
    content = <WorkflowView demo={demoMode} />;
  } else {
    content = <SettingsView demo={demoMode} />;
  }

  const showsPipelineSnapshot = location.view !== "workspace" && location.view !== "chat";

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col bg-[#f5f6fa] text-[#0f172a] min-[1180px]:flex-row">
      <ConsoleSidebar
        snapshot={snapshot}
        view={location.view}
        onNavigate={(view) =>
          view === "overview"
            ? go({ view: "overview", run: null, node: null, tab: "dag" })
            : go({ view, run: null, node: null, tab: "dag" })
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
            {snapshot?.source.mode === "demo" && showsPipelineSnapshot ? (
              <TonePill tone="amber" className="px-2 text-[10.5px]">
                {CONSOLE_COPY.demoBadge}
              </TonePill>
            ) : null}
            {snapshot?.source.mode !== "demo" && showsPipelineSnapshot ? (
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
        {snapshot?.source.mode === "demo" && showsPipelineSnapshot ? (
          <DemoBanner onSwitchLive={() => setMode(false)} />
        ) : null}
        <main
          className={cn(
            "min-h-0 flex-1",
            location.view === "chat"
              ? "overflow-hidden"
              : "overflow-y-auto px-4 py-4 min-[1180px]:px-7 min-[1180px]:py-5",
          )}
        >
          <div
            className={cn(
              "mx-auto w-full max-w-[1360px]",
              location.view === "chat" && "h-full max-w-none",
            )}
          >
            {content}
          </div>
        </main>
      </div>
    </div>
  );
}
