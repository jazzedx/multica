"use client";

import { useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Bot,
  Check,
  Info,
  Loader2,
  Send,
  ShieldCheck,
  X,
} from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { useReducedMotion } from "@multica/core/appearance";
import { buildNetwork } from "./network";
import { STATUS_META } from "./network";
import { CollabNetwork, selectionNodeId } from "./graph";
import { stationCards, type StationCard } from "./projection";
import { SidePanel } from "./side-panel";
import { ResearchWorkspace } from "./research";
import { AnalysisWorkspace, type AnalysisWriteBackRequest, type AnalysisWriteBackResult } from "./analysis";
import type { ResearchBrief } from "./research-brief";
import type { AnalysisBrief } from "./analysis-brief";
import { COLLAB_COPY } from "./copy";
import { isStepUnlocked } from "./config";
import {
  handlerLabelOf,
  handoffBlockerReason,
  stageHandlerRows,
  type FixedHandler,
} from "./handoff";
import type { AnalysisFinding, AnalysisPackage } from "./mika-analysis";
import type { MikaChatItem } from "./mika-chat";
import type { CollabGraph, FlowConfig, HandlerRef, StepRunStatus } from "./contract";
import type { WorkbenchDirectory, WorkbenchSnapshot, StepMaterial } from "./workbench-types";
import type { ChatMessage as IssueChatMessage } from "./panels";
import type { Gatekeeper } from "./materials";
import { primaryActionFor } from "./workbench-actions";
import { PrimaryActionBar } from "./workbench";
import type { WorkbenchAction, WorkbenchState } from "./workbench-state";
import { isResearchStep } from "./research-brief";
import { isAnalysisStep } from "./analysis-brief";

const NOTICE_ICON = {
  error: AlertCircle,
  success: Check,
  info: Info,
} as const;

const NOTICE_CLASS = {
  error: "border-destructive/30 bg-destructive/5 text-destructive",
  success: "border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300",
  info: "border-border bg-muted/40 text-foreground",
} as const;

const STATUS_TEXT_CLASS: Record<StepRunStatus, string> = {
  not_started: "text-muted-foreground",
  unscheduled: "text-muted-foreground",
  queued: "text-sky-700 dark:text-sky-300",
  running: "text-indigo-600 dark:text-indigo-300",
  waiting_human: "text-amber-700 dark:text-amber-300",
  failed: "text-red-600 dark:text-red-400",
  completed: "text-emerald-700 dark:text-emerald-300",
};

export interface MikaHandoffModel {
  /** The fixed handler of the workflow's first stage; null when it cannot be resolved. */
  target: FixedHandler | null;
  /** Plain-words reason why no fixed target exists. */
  problem: string | null;
  handedOff: boolean;
  busy: boolean;
  error: string | null;
  /** The root issue was assigned but its handoff record could not be written. */
  warning?: string | null;
  onHandoff: () => void;
}

/** The chat slice the workbench renders; built by `useMikaChat` or a test. */
export interface MikaChatModelView {
  availability: "loading" | "ready" | "unavailable";
  unavailableReason: string | null;
  items: readonly MikaChatItem[];
  analysis: AnalysisFinding | null;
  historyLoading: boolean;
  historyError: string | null;
  pending: boolean;
  sending: boolean;
  sendError: string | null;
  onSend: (text: string) => void;
  onAnalyze: () => void;
}

export interface MikaWorkbenchProps {
  state: WorkbenchState;
  graph: CollabGraph;
  snapshot: WorkbenchSnapshot;
  directory: WorkbenchDirectory;
  comments?: readonly IssueChatMessage[];
  dispatch: (action: WorkbenchAction) => void;
  gatekeeper?: Gatekeeper | null;
  requirement?: { title: string; identifier: string } | null;
  source?: string;
  animate?: boolean;
  canStart?: boolean;
  brief?: { title: string; href: string } | null;
  materials?: readonly StepMaterial[];
  onUploadMaterials?: (files: File[]) => void;
  setupIssues?: readonly string[];
  research?: ResearchBrief;
  analysisBrief?: AnalysisBrief;
  prd?: { id: string; title: string; href: string } | null;
  ued?: { id: string; title: string; href: string } | null;
  onAdoptComment?: (request: AnalysisWriteBackRequest) => Promise<AnalysisWriteBackResult>;
  chat: MikaChatModelView;
  analysisConfirmed: boolean;
  onConfirmAnalysis: () => void;
  handoff: MikaHandoffModel;
}

function StationStatus({ station, locked }: { station: StationCard; locked: boolean }) {
  if (locked) {
    return <span className="text-caption text-muted-foreground">{COLLAB_COPY.stage.locked}</span>;
  }
  const meta = STATUS_META[station.status];
  const label =
    station.status === "waiting_human" && station.gateReady
      ? COLLAB_COPY.stage.gateWaiting
      : meta.label;
  return (
    <span className={cn("text-caption font-medium", STATUS_TEXT_CLASS[station.status])}>{label}</span>
  );
}

/**
 * The top strip: every stage of the real workflow, in order, with its real
 * status and the fixed handler that owns it. Gates are called out on their
 * own station so a person sees where human confirmation is required. The
 * current stage is the real flow position (`position.currentStep`), falling
 * back to the step the page is asking about when the flow has not started.
 */
export function StageStrip({
  config,
  stations,
  directory,
  currentId,
  selectedId,
  lockedIds,
  onSelect,
}: {
  config: FlowConfig;
  stations: readonly StationCard[];
  directory: WorkbenchDirectory;
  currentId: string | null;
  selectedId: string | null;
  lockedIds: ReadonlySet<string>;
  onSelect: (stepId: string) => void;
}) {
  return (
    <section aria-label={COLLAB_COPY.stage.region} className="min-w-0 shrink-0">
      <ol className="flex items-stretch gap-2 overflow-x-auto px-0.5 pb-1">
        {stations.map((station) => {
          const handler = config.steps.find((step) => step.id === station.stepId)?.handler;
          const current = station.stepId === currentId;
          const selected = station.stepId === selectedId;
          const locked = lockedIds.has(station.stepId);
          const dim = locked || station.status === "not_started" || station.status === "unscheduled";
          return (
            <li key={station.stepId} className="flex min-w-[168px] flex-1 shrink-0">
              <button
                type="button"
                aria-current={current ? "step" : undefined}
                aria-pressed={selected}
                aria-label={COLLAB_COPY.stage.detailLabel(station.index, station.title)}
                onClick={() => onSelect(station.stepId)}
                className={cn(
                  "flex w-full flex-col gap-1 rounded-xl border px-2.5 py-2 text-left transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
                  "hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  dim ? "border-border bg-muted/30" : "border-border bg-card",
                  station.gateId && "border-l-2 border-l-amber-500/70",
                  station.status === "waiting_human" && current && "border-amber-500/50 bg-amber-500/5",
                  current && "border-primary ring-2 ring-primary/25",
                  selected && !current && "ring-2 ring-primary/20",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-full border text-caption font-semibold",
                      station.status === "completed" &&
                        "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                      station.status === "waiting_human" && "border-amber-500 bg-amber-500 text-white",
                      station.status === "running" &&
                        "border-indigo-500/40 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300",
                      station.status === "queued" && "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
                      station.status === "failed" && "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400",
                      (station.status === "not_started" || station.status === "unscheduled") &&
                        "border-dashed border-border bg-background text-muted-foreground",
                    )}
                  >
                    {station.status === "completed" ? <Check className="size-3" aria-hidden="true" /> : station.index}
                  </span>
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-label font-semibold",
                      dim ? "text-muted-foreground" : "text-foreground",
                    )}
                  >
                    {station.title}
                  </span>
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  <StationStatus station={station} locked={locked} />
                  {current ? (
                    <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-caption font-medium text-primary">
                      {COLLAB_COPY.stage.current}
                    </span>
                  ) : null}
                  {station.gateId ? (
                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 px-1.5 py-0.5 text-caption font-medium text-amber-700 dark:text-amber-300">
                      <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
                      {COLLAB_COPY.stage.gateBadge}
                      {station.gateTitle ? `${COLLAB_COPY.separator}${station.gateTitle}` : ""}
                    </span>
                  ) : null}
                </span>
                <span className="truncate text-caption text-muted-foreground">
                  {`${COLLAB_COPY.stage.handler}${COLLAB_COPY.separator}${handlerLabelOf(handler, directory)}`}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function FieldList({
  label,
  items,
  empty,
}: {
  label: string;
  items: readonly string[];
  empty: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-caption font-medium text-muted-foreground">{label}</dt>
      <dd className="min-w-0">
        {items.length === 0 ? (
          <p className="text-label text-muted-foreground">{empty}</p>
        ) : (
          <ul className="flex list-disc flex-col gap-0.5 pl-4 text-label">
            {items.map((item, index) => (
              <li key={`${index}-${item}`} className="break-words">
                {item}
              </li>
            ))}
          </ul>
        )}
      </dd>
    </div>
  );
}

function AnalysisCard({
  finding,
  confirmed,
  onConfirm,
  onRevise,
}: {
  finding: AnalysisFinding | null;
  confirmed: boolean;
  onConfirm: () => void;
  onRevise: () => void;
}) {
  const copy = COLLAB_COPY.mika;
  const pkg: AnalysisPackage | null = finding?.pkg ?? null;
  return (
    <section
      aria-label={copy.analysisTitle}
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card px-3 py-2.5 shadow-sm"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 className="font-heading text-title-sm font-semibold">{copy.analysisTitle}</h3>
        {confirmed ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-caption font-medium text-emerald-700 dark:text-emerald-300">
            <Check className="size-3" aria-hidden="true" />
            {copy.confirmed}
          </span>
        ) : null}
      </div>
      {pkg ? (
        <>
          <p className="text-caption text-muted-foreground">{copy.analysisFrom}</p>
          <dl className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-col gap-0.5">
              <dt className="text-caption font-medium text-muted-foreground">{copy.fields.goal}</dt>
              <dd className="break-words text-label">{pkg.goal}</dd>
            </div>
            <FieldList label={copy.fields.scope} items={pkg.scope} empty={copy.analysisEmptyList} />
            <FieldList label={copy.fields.exclusions} items={pkg.exclusions} empty={copy.analysisEmptyList} />
            <FieldList label={copy.fields.deliverables} items={pkg.deliverables} empty={copy.analysisEmptyList} />
            <FieldList label={copy.fields.acceptance} items={pkg.acceptance} empty={copy.analysisEmptyList} />
            <FieldList
              label={copy.fields.openQuestions}
              items={pkg.openQuestions}
              empty={copy.analysisEmptyList}
            />
          </dl>
          {confirmed ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <p role="status" className="min-w-0 flex-1 text-caption text-emerald-700 dark:text-emerald-300">
                {copy.confirmedHint}
              </p>
              <Button type="button" size="sm" variant="outline" onClick={onRevise} className="shrink-0">
                {copy.revise}
              </Button>
            </div>
          ) : (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-caption text-muted-foreground">{copy.unconfirmedHint}</p>
              <Button type="button" size="sm" onClick={onConfirm} className="shrink-0">
                {copy.confirm}
              </Button>
            </div>
          )}
        </>
      ) : (
        <p className="text-label text-muted-foreground">{copy.analysisPending}</p>
      )}
    </section>
  );
}

function HandoffCard({
  target,
  handedOff,
  busy,
  blocker,
  problem,
  error,
  warning,
  onHandoff,
}: {
  target: FixedHandler | null;
  handedOff: boolean;
  busy: boolean;
  blocker: string | null;
  problem: string | null;
  error: string | null;
  warning?: string | null;
  onHandoff: () => void;
}) {
  const copy = COLLAB_COPY.mika;
  const shownProblem = target ? null : (problem ?? copy.handoffNoTarget);
  const blockerText = blocker && blocker !== shownProblem ? blocker : null;
  return (
    <section
      aria-label={copy.handoffTitle}
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card px-3 py-2.5 shadow-sm"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 className="font-heading text-title-sm font-semibold">{copy.handoffTitle}</h3>
        {handedOff ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-caption font-medium text-emerald-700 dark:text-emerald-300">
            <Check className="size-3" aria-hidden="true" />
            {copy.handedOff}
          </span>
        ) : null}
      </div>
      {target ? (
        <dl className="flex min-w-0 flex-col gap-1 text-caption">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <dt className="shrink-0 text-muted-foreground">{copy.handoffTarget}</dt>
            <dd className="min-w-0 break-words text-label font-medium">{target.label}</dd>
          </div>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <dt className="shrink-0 text-muted-foreground">{copy.handoffStage}</dt>
            <dd className="min-w-0 break-words text-label">{`${target.order}. ${target.stepTitle}`}</dd>
          </div>
        </dl>
      ) : (
        <p role="status" className="text-label text-amber-700 dark:text-amber-300">
          {shownProblem}
        </p>
      )}
      <p className="text-caption text-muted-foreground">{copy.handoffFixedHint}</p>
      {handedOff ? (
        <p role="status" className="text-label text-emerald-700 dark:text-emerald-300">
          {target ? copy.handedOffHint(target.label) : copy.handedOff}
        </p>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={blocker !== null || busy}
            aria-busy={busy}
            onClick={onHandoff}
            className="shrink-0"
          >
            {busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : null}
            {busy ? copy.handingOff : copy.handoff}
          </Button>
          {blockerText ? <p className="min-w-0 flex-1 text-caption text-muted-foreground">{blockerText}</p> : null}
        </div>
      )}
      {warning ? (
        <p role="status" className="text-caption text-amber-700 dark:text-amber-300">
          {copy.handoffRecordFailed}
          {warning}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="break-words text-caption text-destructive">
          {copy.handoffFailed}
          {error}
        </p>
      ) : null}
    </section>
  );
}

function FlowCards({
  config,
  stations,
  directory,
  currentId,
  onOpenGate,
}: {
  config: FlowConfig;
  stations: readonly StationCard[];
  directory: WorkbenchDirectory;
  currentId: string | null;
  onOpenGate: () => void;
}) {
  const copy = COLLAB_COPY.mika;
  const current = currentId ? (stations.find((station) => station.stepId === currentId) ?? null) : null;
  const gateStation = stations.find((station) => station.gateReady) ?? null;
  const first = stations[0] ?? null;
  const allDone = stations.length > 0 && stations.every((station) => station.status === "completed");
  const handler: HandlerRef | null | undefined = current
    ? config.steps.find((step) => step.id === current.stepId)?.handler
    : null;
  const meta = current ? STATUS_META[current.status] : null;
  return (
    <section aria-label={copy.stageCardTitle} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-muted/20 px-3 py-2">
        <p className="text-caption font-medium text-muted-foreground">{copy.stageCardTitle}</p>
        {current ? (
          <>
            <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-label font-semibold">
              <span className="break-words">{`${current.index}. ${current.title}`}</span>
              {meta ? (
                <span className={cn("text-caption font-medium", STATUS_TEXT_CLASS[current.status])}>
                  {meta.label}
                </span>
              ) : null}
            </p>
            <p className="break-words text-caption text-muted-foreground">
              {`${COLLAB_COPY.stage.handler}${COLLAB_COPY.separator}${handlerLabelOf(handler ?? null, directory)}`}
            </p>
          </>
        ) : allDone ? (
          <p className="text-label">{copy.stageCardAllDone}</p>
        ) : first ? (
          <p className="text-label text-muted-foreground">{copy.stageCardNotStarted(first.title)}</p>
        ) : null}
      </div>
      {gateStation ? (
        <div className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/5 px-3 py-2">
          <p className="inline-flex items-center gap-1.5 text-label font-semibold text-amber-800 dark:text-amber-200">
            <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
            {copy.gateCardTitle}
          </p>
          <p className="break-words text-label text-foreground">{copy.gateCardWaiting(gateStation.title)}</p>
          <Button type="button" size="sm" variant="outline" onClick={onOpenGate} className="self-start">
            {copy.gateCardAction}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function MikaChatPanel({
  config,
  stations,
  directory,
  currentId,
  chat,
  analysisConfirmed,
  onConfirmAnalysis,
  handoff,
  onOpenGate,
  composerRef,
}: {
  config: FlowConfig;
  stations: readonly StationCard[];
  directory: WorkbenchDirectory;
  currentId: string | null;
  chat: MikaChatModelView;
  analysisConfirmed: boolean;
  onConfirmAnalysis: () => void;
  handoff: MikaHandoffModel;
  onOpenGate: () => void;
  composerRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const copy = COLLAB_COPY.mika;
  const [text, setText] = useState("");
  const canCompose = chat.availability === "ready";
  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed || chat.sending) return;
    setText("");
    chat.onSend(trimmed);
  };
  const focusComposer = () => composerRef.current?.focus();
  const blocker = handoffBlockerReason({
    analysis: chat.analysis?.pkg ?? null,
    confirmed: analysisConfirmed,
    target: handoff.target,
    problem: handoff.problem,
    busy: handoff.busy,
  });

  return (
    <section
      aria-label={copy.region}
      className="flex min-h-0 min-w-0 flex-1 flex-col rounded-xl border border-border bg-card shadow-sm"
    >
      <header className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Bot className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="font-heading text-title-sm font-semibold">{copy.title}</h2>
            <p className="truncate text-caption text-muted-foreground">{copy.subtitle}</p>
          </div>
        </div>
        {canCompose && chat.items.length > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={chat.sending || chat.pending}
            onClick={chat.onAnalyze}
            className="shrink-0"
          >
            {chat.pending ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : null}
            {copy.analyzeCurrent}
          </Button>
        ) : null}
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3">
        {chat.availability === "loading" ? (
          <p className="flex items-center gap-2 text-label text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
            {copy.historyLoading}
          </p>
        ) : null}
        {chat.availability === "unavailable" ? (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-label text-destructive"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{chat.unavailableReason ?? copy.unavailable}</span>
          </p>
        ) : null}

        {chat.availability === "ready" ? (
          <>
            {chat.historyError ? (
              <p role="alert" className="flex items-start gap-2 text-label text-destructive">
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{chat.historyError}</span>
              </p>
            ) : null}
            {chat.historyLoading && chat.items.length === 0 ? (
              <p className="flex items-center gap-2 text-label text-muted-foreground" role="status">
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
                {copy.historyLoading}
              </p>
            ) : null}
            {!chat.historyLoading && chat.items.length === 0 ? (
              <div className="flex min-w-0 flex-col items-start gap-2 rounded-xl border border-dashed border-border px-3 py-4">
                <h3 className="font-heading text-title-sm font-semibold">{copy.emptyTitle}</h3>
                <p className="text-label text-muted-foreground">{copy.emptyHint}</p>
                <Button type="button" size="sm" disabled={chat.sending || chat.pending} onClick={chat.onAnalyze}>
                  {chat.pending ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : null}
                  {copy.analyzeCurrent}
                </Button>
              </div>
            ) : null}
            {chat.items.length > 0 ? (
              <ol aria-label={copy.region} className="flex min-w-0 flex-col gap-3">
                {chat.items.map((item) => (
                  <li
                    key={item.id}
                    className={cn(
                      "flex min-w-0 flex-col gap-1",
                      item.role === "user" ? "items-end" : "items-start",
                    )}
                  >
                    <p className="flex items-baseline gap-2 text-caption text-muted-foreground">
                      <span
                        className={cn(
                          "font-medium",
                          item.role === "assistant" ? "text-primary" : "text-foreground",
                        )}
                      >
                        {item.role === "assistant" ? copy.assistant : copy.viewer}
                      </span>
                      {item.at ? <span>{item.at}</span> : null}
                    </p>
                    {item.text ? (
                      <p
                        className={cn(
                          "max-w-full whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-label",
                          item.role === "assistant"
                            ? "border border-border/70 bg-muted/30 text-foreground"
                            : "bg-primary text-primary-foreground",
                        )}
                      >
                        {item.text}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            ) : null}
            {chat.pending ? (
              <p className="flex items-center gap-2 text-caption text-muted-foreground" role="status">
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                {copy.pending}
              </p>
            ) : null}
            {chat.sendError ? (
              <p role="alert" className="break-words text-caption text-destructive">
                {chat.sendError}
              </p>
            ) : null}

            <FlowCards
              config={config}
              stations={stations}
              directory={directory}
              currentId={currentId}
              onOpenGate={onOpenGate}
            />
            <AnalysisCard
              finding={chat.analysis}
              confirmed={analysisConfirmed}
              onConfirm={onConfirmAnalysis}
              onRevise={focusComposer}
            />
            <HandoffCard
              target={handoff.target}
              handedOff={handoff.handedOff}
              busy={handoff.busy}
              blocker={blocker}
              problem={handoff.problem}
              error={handoff.error}
              warning={handoff.warning}
              onHandoff={handoff.onHandoff}
            />
          </>
        ) : null}
      </div>

      {canCompose ? (
        <div className="flex shrink-0 flex-col gap-2 border-t border-border px-3 py-3">
          <div className="flex items-end gap-2">
            <Textarea
              ref={composerRef}
              aria-label={copy.inputLabel}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                submit();
              }}
              placeholder={copy.placeholder}
              rows={2}
              className="min-h-11 flex-1 resize-y text-label"
            />
            <Button
              type="button"
              size="sm"
              disabled={text.trim().length === 0 || chat.sending}
              aria-busy={chat.sending}
              onClick={submit}
              className="shrink-0"
            >
              {chat.sending ? (
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
              ) : (
                <Send className="size-4" />
              )}
              {chat.sending ? copy.sending : copy.send}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function GraphView({
  state,
  graph,
  directory,
  network,
  station,
  lockedIds,
  selectedId,
  animate,
  dispatch,
}: {
  state: WorkbenchState;
  graph: CollabGraph;
  directory: WorkbenchDirectory;
  network: ReturnType<typeof buildNetwork>;
  station: StationCard | null;
  lockedIds: ReadonlySet<string>;
  selectedId: string | null;
  animate: boolean;
  dispatch: (action: WorkbenchAction) => void;
}) {
  const rows = stageHandlerRows(state.config, directory);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="text-caption text-muted-foreground">{COLLAB_COPY.mika.graphHint}</p>
      <ul className="flex min-w-0 flex-col gap-1.5">
        {rows.map((row) => (
          <li
            key={row.stepId}
            className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border bg-muted/20 px-2.5 py-1.5"
          >
            <span className="break-words text-label font-medium">{`${row.order}. ${row.title}`}</span>
            <span className="break-words text-caption text-muted-foreground">
              {`${COLLAB_COPY.stage.handler}${COLLAB_COPY.separator}${row.handlerLabel}`}
              {row.gateTitle
                ? `${COLLAB_COPY.dot}${COLLAB_COPY.stage.gateBadge}${COLLAB_COPY.separator}${row.gateTitle}`
                : ""}
            </span>
          </li>
        ))}
      </ul>
      <CollabNetwork
        network={network}
        station={station}
        graph={graph}
        directory={directory}
        lockedIds={lockedIds}
        selectedId={selectedId}
        density="detail"
        animate={animate}
        onSelect={(selection) => dispatch({ type: "select", selection })}
      />
    </div>
  );
}

/**
 * The redesigned collaboration workbench: the real workflow's stages run
 * across the top, and the whole lower area is Mika's chat. Artifacts, gate
 * forms, run details and the read-only graph open in the right-hand drawer on
 * demand, sharing the same `FlowConfig` and run facts as the stage strip.
 */
export function MikaWorkbench({
  state,
  graph,
  snapshot,
  directory,
  comments = [],
  dispatch,
  gatekeeper = null,
  requirement = null,
  source,
  animate,
  canStart = true,
  brief = null,
  materials = [],
  onUploadMaterials,
  setupIssues = [],
  research,
  analysisBrief,
  prd = null,
  ued = null,
  onAdoptComment,
  chat,
  analysisConfirmed,
  onConfirmAnalysis,
  handoff,
}: MikaWorkbenchProps) {
  const reduced = useReducedMotion();
  const moving = animate ?? !reduced;
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [drawerView, setDrawerView] = useState<"panel" | "graph" | null>(null);

  const stations = useMemo(() => stationCards(state.config, graph), [state.config, graph]);
  const primary = primaryActionFor({
    config: state.config,
    graph,
    snapshot,
    directory,
    currentStepId: state.position.currentStep,
    approvedGates: state.position.approvedGates,
    busyKey: state.busyKey,
    lockedSteps: state.lockedSteps,
    hasDraft: state.draft !== null,
    gatekeeper,
    canStart,
  });
  // The stage strip highlights only where the flow really stands; the primary
  // action's focus is just where a person would act next, never a fake current stage.
  const currentId = state.position.currentStep;
  const focusId = currentId ?? primary?.focusId ?? null;
  const selectedStepId = useMemo(() => {
    if (state.selection?.kind !== "step") return null;
    const id = state.selection.id;
    if (state.config.steps.some((step) => step.id === id)) return id;
    return state.config.gates.find((gate) => gate.id === id)?.afterStep ?? null;
  }, [state.selection, state.config]);
  const lockedIds = useMemo(() => {
    const locked = new Set<string>();
    for (const station of stations) {
      if (station.status !== "not_started") continue;
      if (!isStepUnlocked(state.config, station.stepId, snapshot.facts.approvedGates)) {
        locked.add(station.stepId);
      }
    }
    return locked;
  }, [stations, state.config, snapshot.facts.approvedGates]);
  const network = useMemo(
    () =>
      buildNetwork(
        { config: state.config, graph, snapshot, directory },
        {
          expandedSquads: directory.squads.map((squad) => squad.id),
          layout: "stacked",
        },
      ),
    [state.config, graph, snapshot, directory],
  );
  const selectedId = selectionNodeId(state.selection, network);
  const selectedNode = selectedId ? network.nodes.find((node) => node.id === selectedId) : undefined;
  const focusedStation = useMemo(() => {
    const candidates = [
      ...(selectedStepId ? [selectedStepId] : []),
      ...(selectedNode?.stepIds ?? []),
      focusId ?? "",
    ].filter(Boolean);
    for (const stepId of candidates) {
      const station = stations.find((candidate) => candidate.stepId === stepId);
      if (station) return station;
    }
    return stations[0] ?? null;
  }, [selectedStepId, selectedNode, focusId, stations]);

  const selection = state.selection;
  const researchMode = Boolean(
    selection?.kind === "step" &&
      state.config.steps.some((step) => step.id === selection.id && isResearchStep(step)),
  );
  const analysisMode = Boolean(
    selection?.kind === "step" &&
      state.config.steps.some((step) => step.id === selection.id && isAnalysisStep(step)),
  );
  const wideDrawer = drawerView === "panel" && (researchMode || analysisMode);

  const openStation = (stepId: string) => {
    dispatch({ type: "select", selection: { kind: "step", id: stepId } });
    setDrawerView("panel");
  };
  const openGate = () => {
    const gateStation = stations.find((station) => station.gateReady);
    if (gateStation) openStation(gateStation.stepId);
  };
  const NoticeIcon = state.notice ? NOTICE_ICON[state.notice.tone] : null;

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col gap-3 overflow-hidden p-3 sm:p-4">
      <header className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="shrink-0 text-caption font-medium text-muted-foreground">
          {COLLAB_COPY.page.title}
        </span>
        {requirement ? (
          <>
            <h1 className="min-w-0 break-words font-heading text-title-sm font-semibold">{requirement.title}</h1>
            <span className="shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-caption text-muted-foreground">
              {requirement.identifier}
            </span>
          </>
        ) : (
          <h2 className="font-heading text-title-sm font-semibold">{COLLAB_COPY.page.title}</h2>
        )}
        {source ? (
          <span className="min-w-0 max-w-full truncate text-caption text-muted-foreground">{source}</span>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant={drawerView === "graph" ? "default" : "outline"}
          aria-pressed={drawerView === "graph"}
          onClick={() => setDrawerView((view) => (view === "graph" ? null : "graph"))}
          className="ml-auto shrink-0"
        >
          {drawerView === "graph" ? COLLAB_COPY.mika.hideGraph : COLLAB_COPY.mika.viewGraph}
        </Button>
      </header>

      {state.notice && NoticeIcon ? (
        <div
          role={state.notice.tone === "error" ? "alert" : "status"}
          className={cn(
            "flex shrink-0 items-start gap-2 rounded-xl border px-3 py-2 text-label",
            NOTICE_CLASS[state.notice.tone],
          )}
        >
          <NoticeIcon className="mt-0.5 size-4 shrink-0" />
          <p className="min-w-0 flex-1 break-words">{state.notice.text}</p>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={COLLAB_COPY.notice.dismiss}
            className="-mr-1 -mt-0.5 shrink-0"
            onClick={() => dispatch({ type: "dismiss_notice" })}
          >
            <X className="size-4" />
          </Button>
        </div>
      ) : null}

      <StageStrip
        config={state.config}
        stations={stations}
        directory={directory}
        currentId={currentId}
        selectedId={selectedStepId}
        lockedIds={lockedIds}
        onSelect={openStation}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 lg:flex-row">
        <MikaChatPanel
          config={state.config}
          stations={stations}
          directory={directory}
          currentId={currentId}
          chat={chat}
          analysisConfirmed={analysisConfirmed}
          onConfirmAnalysis={onConfirmAnalysis}
          handoff={handoff}
          onOpenGate={openGate}
          composerRef={composerRef}
        />

        {drawerView ? (
          <aside
            role="complementary"
            aria-label={drawerView === "graph" ? COLLAB_COPY.mika.graphTitle : COLLAB_COPY.mika.drawerTitle}
            className={cn(
              "flex min-h-0 min-w-0 shrink-0 flex-col rounded-xl border border-border bg-card shadow-sm",
              wideDrawer ? "w-full lg:w-[min(820px,62vw)]" : "w-full lg:w-[380px]",
            )}
          >
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
              <h2 className="font-heading text-title-sm font-semibold">
                {drawerView === "graph" ? COLLAB_COPY.mika.graphTitle : COLLAB_COPY.mika.drawerTitle}
              </h2>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={COLLAB_COPY.mika.drawerClose}
                onClick={() => setDrawerView(null)}
              >
                <X className="size-4" />
              </Button>
            </header>
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-3">
              {drawerView === "graph" ? (
                <GraphView
                  state={state}
                  graph={graph}
                  directory={directory}
                  network={network}
                  station={focusedStation}
                  lockedIds={lockedIds}
                  selectedId={selectedId}
                  animate={moving}
                  dispatch={dispatch}
                />
              ) : researchMode && research ? (
                <ResearchWorkspace
                  state={state}
                  graph={graph}
                  snapshot={snapshot}
                  directory={directory}
                  comments={comments}
                  dispatch={dispatch}
                  brief={brief}
                  materials={materials}
                  uploading={state.busyKey === "materials"}
                  onUpload={(files) => {
                    onUploadMaterials?.(files);
                  }}
                  setupIssues={setupIssues}
                  gatekeeper={gatekeeper}
                  research={research}
                />
              ) : analysisMode && analysisBrief && research ? (
                <AnalysisWorkspace
                  state={state}
                  graph={graph}
                  snapshot={snapshot}
                  comments={comments}
                  dispatch={dispatch}
                  brief={brief}
                  gatekeeper={gatekeeper}
                  research={research}
                  analysis={analysisBrief}
                  prd={prd}
                  ued={ued}
                  onAdoptComment={onAdoptComment}
                />
              ) : (
                <SidePanel
                  state={state}
                  graph={graph}
                  snapshot={snapshot}
                  directory={directory}
                  dispatch={dispatch}
                  gatekeeper={gatekeeper}
                />
              )}
            </div>
            {drawerView === "panel" &&
            primary &&
            focusedStation &&
            primary.stepId === focusedStation.stepId ? (
              <div className="shrink-0 border-t border-border p-3">
                <PrimaryActionBar action={primary} dispatch={dispatch} />
              </div>
            ) : null}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
