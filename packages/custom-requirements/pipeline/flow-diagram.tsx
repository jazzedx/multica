"use client";

import { useMemo, useState } from "react";
import {
  Check,
  CircleCheck,
  CircleDashed,
  Compass,
  FileText,
  ListChecks,
  ListTree,
  Loader2,
  Lock,
  Palette,
  ShieldCheck,
  Sparkles,
  type IconComponent,
} from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import {
  PIPELINE_STAGES,
  ROLE_AGENT_NAME,
  actionKey,
  gateOf,
  pipelineProgress,
  stageOf,
  stageStatus,
  type PipelineAction,
  type PipelineArtifact,
  type PipelineGateId,
  type PipelineStage,
  type PipelineStageId,
  type PipelineStageStatus,
  type PipelineState,
} from "./model";
import { flowSteps, stepStatusOf, type FlowStep } from "./flow-steps";
import { PIPELINE_COPY } from "./copy";

const STAGE_ICON: Record<PipelineStageId, IconComponent> = {
  research: Compass,
  prd: FileText,
  ui_draft: Palette,
  ui_final: Palette,
  features: ListTree,
  breakdown: ListChecks,
  coverage: ShieldCheck,
};

const STATUS_TEXT_CLASS: Record<PipelineStageStatus, string> = {
  pending: "text-muted-foreground",
  dispatched: "text-sky-600 dark:text-sky-400",
  delivered: "text-amber-600 dark:text-amber-400",
  approved: "text-emerald-600 dark:text-emerald-400",
};

/** The circle on the axis: filled once approved, lit by the status colour otherwise. */
const STEP_CIRCLE_CLASS: Record<PipelineStageStatus, string> = {
  pending: "border-dashed border-border bg-background text-muted-foreground",
  dispatched: "border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-400",
  delivered: "border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400",
  approved: "border-emerald-500 bg-emerald-500 text-white",
};

const EASE = "ease-[cubic-bezier(0.23,1,0.32,1)]";

/** What the detail area under the axis is showing: a step or one of the gates. */
type Selection = { kind: "step"; group: number } | { kind: "gate"; gate: PipelineGateId };

function StatusPill({ status }: { status: PipelineStageStatus }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md border border-current/25 px-1.5 py-0.5 text-caption",
        STATUS_TEXT_CLASS[status],
      )}
    >
      {status === "approved" ? <Check className="size-3" /> : null}
      {status === "dispatched" ? (
        <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
      ) : null}
      {status === "pending" ? <CircleDashed className="size-3" /> : null}
      {status === "delivered" ? <CircleCheck className="size-3" /> : null}
      {PIPELINE_COPY.status[status]}
    </span>
  );
}

function ProductLine({ artifact }: { artifact: PipelineArtifact | undefined }) {
  if (!artifact) {
    return (
      <span className="text-caption text-muted-foreground">
        {PIPELINE_COPY.diagram.product}
        {PIPELINE_COPY.separator}
        {PIPELINE_COPY.diagram.noProduct}
      </span>
    );
  }
  if (artifact.subIssueCount !== undefined) {
    return (
      <span className="text-caption text-muted-foreground">
        {PIPELINE_COPY.diagram.product}
        {PIPELINE_COPY.separator}
        {artifact.subIssueCount}
        {PIPELINE_COPY.diagram.subIssues}
      </span>
    );
  }
  return (
    <span className="text-caption text-muted-foreground">
      {PIPELINE_COPY.diagram.product}
      {PIPELINE_COPY.separator}
      {artifact.title ?? PIPELINE_COPY.diagram.noProduct}
    </span>
  );
}

interface StageNodeProps {
  stage: PipelineStage;
  status: PipelineStageStatus;
  artifact: PipelineArtifact | undefined;
  action: PipelineAction | undefined;
  busy: boolean;
  blockedReason: string | undefined;
  onDispatch: ((stage: PipelineStageId) => void) | undefined;
}

function StageNode({
  stage,
  status,
  artifact,
  action,
  busy,
  blockedReason,
  onDispatch,
}: StageNodeProps) {
  const Icon = STAGE_ICON[stage.id];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-lg border border-current/20",
            STATUS_TEXT_CLASS[status],
          )}
        >
          <Icon className="size-4" />
        </span>
        <span className="text-body font-medium">{stage.title}</span>
        <StatusPill status={status} />
      </div>
      <p className="text-caption text-muted-foreground">{stage.summary}</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-caption text-muted-foreground">
          {PIPELINE_COPY.diagram.executor}
          {PIPELINE_COPY.separator}
          {stage.role ? ROLE_AGENT_NAME[stage.role] : PIPELINE_COPY.diagram.automatic}
        </span>
        <ProductLine artifact={artifact} />
      </div>
      {action && action.kind === "dispatch" && onDispatch ? (
        <div className="flex flex-col gap-1">
          <Button
            size="sm"
            variant="outline"
            disabled={busy || Boolean(blockedReason)}
            onClick={() => onDispatch(stage.id)}
            className="self-start"
          >
            {busy ? PIPELINE_COPY.action.dispatching : PIPELINE_COPY.action.dispatch}
          </Button>
          {blockedReason ? (
            <span className="text-caption text-destructive">{blockedReason}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface GatePanelProps {
  gateId: PipelineGateId;
  approved: boolean;
  unlocked: boolean;
  action: PipelineAction | undefined;
  /** Present when this gate may send its product back for another round. */
  returnAction: PipelineAction | undefined;
  busy: boolean;
  returnBusy: boolean;
  blockedReason: string | undefined;
  returnBlockedReason: string | undefined;
  returnNote: string;
  onReturnNoteChange: ((text: string) => void) | undefined;
  onApproveGate: ((gate: PipelineGateId) => void) | undefined;
  onReturnGate: ((gate: PipelineGateId) => void) | undefined;
}

function GatePanel({
  gateId,
  approved,
  unlocked,
  action,
  returnAction,
  busy,
  returnBusy,
  blockedReason,
  returnBlockedReason,
  returnNote,
  onReturnNoteChange,
  onApproveGate,
  onReturnGate,
}: GatePanelProps) {
  const gate = gateOf(gateId);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-lg border border-current/20",
            approved
              ? STATUS_TEXT_CLASS.approved
              : unlocked
                ? STATUS_TEXT_CLASS.delivered
                : STATUS_TEXT_CLASS.pending,
          )}
        >
          {approved ? (
            <Check className="size-4" />
          ) : unlocked ? (
            <CircleCheck className="size-4" />
          ) : (
            <Lock className="size-4" />
          )}
        </span>
        <span className="text-body font-medium">{gate.title}</span>
        <span
          className={cn(
            "inline-flex items-center rounded-md border border-current/25 px-1.5 py-0.5 text-caption",
            approved
              ? STATUS_TEXT_CLASS.approved
              : unlocked
                ? STATUS_TEXT_CLASS.delivered
                : STATUS_TEXT_CLASS.pending,
          )}
        >
          {approved
            ? PIPELINE_COPY.gate.approved
            : unlocked
              ? PIPELINE_COPY.gate.waiting
              : PIPELINE_COPY.gate.locked}
        </span>
      </div>
      <p className="text-caption text-muted-foreground">{gate.summary}</p>
      {!approved && !unlocked ? (
        <p className="text-caption text-muted-foreground">{PIPELINE_COPY.detail.waiting}</p>
      ) : null}
      {action && action.kind === "gate" && onApproveGate && !approved ? (
        <div className="flex flex-col gap-1">
          <Button
            size="sm"
            disabled={busy || Boolean(blockedReason)}
            onClick={() => onApproveGate(gateId)}
            className="self-start"
          >
            {busy ? PIPELINE_COPY.action.submitting : gate.action}
          </Button>
          {blockedReason ? (
            <span className="text-caption text-destructive">{blockedReason}</span>
          ) : null}
        </div>
      ) : null}
      {returnAction && returnAction.kind === "return" && onReturnGate && !approved ? (
        <div className="flex flex-col gap-2 border-t border-border/60 pt-2">
          <label className="text-caption text-muted-foreground" htmlFor={`return-${gateId}`}>
            {PIPELINE_COPY.action.sendBackNote}
          </label>
          <Textarea
            id={`return-${gateId}`}
            value={returnNote}
            rows={2}
            placeholder={PIPELINE_COPY.action.sendBackNotePlaceholder}
            onChange={(event) => onReturnNoteChange?.(event.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={returnBusy || returnNote.trim() === "" || Boolean(returnBlockedReason)}
            onClick={() => onReturnGate(gateId)}
            className="self-start"
          >
            {returnBusy ? PIPELINE_COPY.action.submitting : PIPELINE_COPY.action.sendBack}
          </Button>
          {returnBlockedReason ? (
            <span className="text-caption text-destructive">
              {PIPELINE_COPY.action.sendBackBlocked}
              {returnBlockedReason}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface ConnectorProps {
  gateId: PipelineGateId;
  approved: boolean;
  /** A product is waiting for this gate. */
  unlocked: boolean;
  /** Work has already gone past the gate's connector. */
  passed: boolean;
  selected: boolean;
  onSelect: (selection: Selection) => void;
}

/** The line between two steps, with the gate that lets the flow cross it. */
function Connector({ gateId, approved, unlocked, passed, selected, onSelect }: ConnectorProps) {
  const gate = gateOf(gateId);
  return (
    <div className="relative h-12 lg:mt-12 lg:h-auto lg:flex-1">
      <div
        className={cn(
          "ml-8 h-full w-0.5 rounded-full lg:ml-0 lg:h-0.5 lg:w-full",
          approved
            ? "bg-emerald-500/70"
            : passed
              ? "bg-gradient-to-b from-sky-500 to-indigo-500 lg:bg-gradient-to-r"
              : "bg-border",
        )}
      />
      <button
        type="button"
        aria-pressed={selected}
        onMouseEnter={() => onSelect({ kind: "gate", gate: gateId })}
        onFocus={() => onSelect({ kind: "gate", gate: gateId })}
        onClick={() => onSelect({ kind: "gate", gate: gateId })}
        className={cn(
          "absolute left-11 top-1/2 inline-flex -translate-y-1/2 items-center gap-0.5 whitespace-nowrap rounded-md border bg-background px-1.5 py-0.5 text-caption transition-shadow duration-200 lg:left-1/2 lg:top-1/2 lg:-translate-x-1/2 lg:-translate-y-1/2",
          approved
            ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
            : unlocked
              ? "border-amber-500/50 text-amber-600 dark:text-amber-400"
              : "border-border text-muted-foreground",
          selected && "ring-2 ring-primary",
          EASE,
        )}
      >
        {approved ? (
          <Check className="size-3" />
        ) : unlocked ? (
          <CircleCheck className="size-3" />
        ) : (
          <Lock className="size-3" />
        )}
        {gate.title.split(PIPELINE_COPY.gateSeparator)[0]}
        {PIPELINE_COPY.gateSeparator}
        {gate.action}
      </button>
    </div>
  );
}

interface StepNodeProps {
  step: FlowStep;
  index: number;
  status: PipelineStageStatus;
  isCurrent: boolean;
  selected: boolean;
  onSelect: (selection: Selection) => void;
}

function StepNode({ step, index, status, isCurrent, selected, onSelect }: StepNodeProps) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-current={isCurrent ? "step" : undefined}
      onMouseEnter={() => onSelect({ kind: "step", group: step.group })}
      onFocus={() => onSelect({ kind: "step", group: step.group })}
      onClick={() => onSelect({ kind: "step", group: step.group })}
      className="group flex items-center gap-3 rounded-xl px-2 py-1 text-left transition-colors duration-200 lg:flex-col lg:gap-2 lg:px-1 lg:py-0 lg:text-center"
    >
      <span className="relative mt-6 flex">
        {isCurrent ? (
          <span className="absolute -top-5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-primary px-1.5 text-caption text-primary-foreground">
            {PIPELINE_COPY.diagram.current}
          </span>
        ) : null}
        <span
          className={cn(
            "relative flex size-12 items-center justify-center rounded-full border-2 text-body font-semibold transition-all duration-200",
            STEP_CIRCLE_CLASS[status],
            status === "dispatched" &&
              "after:absolute after:inset-0 after:animate-ping after:rounded-full after:border-2 after:border-sky-400 after:opacity-50 motion-reduce:after:animate-none",
            selected && "ring-2 ring-primary ring-offset-2 ring-offset-background",
            EASE,
          )}
        >
          {status === "approved" ? <Check className="size-5" /> : index + 1}
          {status === "dispatched" ? (
            <Loader2 className="absolute -bottom-1 -right-1 size-4 animate-spin rounded-full bg-background motion-reduce:animate-none" />
          ) : null}
        </span>
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-body font-medium text-foreground">
          {step.stages.map((stage) => stage.title).join(" ∥ ")}
        </span>
        <span className={cn("text-caption", STATUS_TEXT_CLASS[status])}>
          {PIPELINE_COPY.status[status]}
        </span>
      </span>
    </button>
  );
}

export interface FlowDiagramProps {
  state: PipelineState;
  /** The actions a human may take now; the diagram renders a button for each. */
  actions?: readonly PipelineAction[];
  busyKey?: string | null;
  /** Why an action is unavailable, keyed by `actionKey`. */
  blockedReasons?: Readonly<Record<string, string>>;
  onDispatch?: (stage: PipelineStageId) => void;
  onApproveGate?: (gate: PipelineGateId) => void;
  onReturnGate?: (gate: PipelineGateId) => void;
  /** The reviewer's objection, carried by the return. */
  returnNote?: string;
  onReturnNoteChange?: (text: string) => void;
}

/**
 * The pipeline as a picture: a numbered axis with one step per parallel group,
 * the gates on the connectors between steps, and the selected step's stages or
 * gate spelled out underneath.
 */
export function FlowDiagram({
  state,
  actions = [],
  busyKey = null,
  blockedReasons = {},
  onDispatch,
  onApproveGate,
  onReturnGate,
  returnNote = "",
  onReturnNoteChange,
}: FlowDiagramProps) {
  const steps = useMemo(() => flowSteps(PIPELINE_STAGES), []);
  const [selection, setSelection] = useState<Selection | null>(null);
  const progress = pipelineProgress(state);
  const percent = Math.round(progress.ratio * 100);
  const currentGroup = progress.currentStageId
    ? stageOf(progress.currentStageId).parallelGroup
    : steps[0]?.group;
  const active = selection ?? { kind: "step" as const, group: currentGroup ?? 0 };
  const actionByKey = useMemo(
    () => new Map(actions.map((action) => [actionKey(action), action])),
    [actions],
  );

  const activeStep =
    active.kind === "step" ? steps.find((step) => step.group === active.group) : undefined;
  const activeGate = active.kind === "gate" ? active.gate : null;
  const gateApproved = activeGate ? Boolean(state.gates[activeGate]) : false;
  const gateUnlocked = activeGate
    ? steps.some(
        (step) =>
          step.gate === activeGate && step.stages.some((stage) => stageStatus(state, stage.id) === "delivered"),
      )
    : false;

  return (
    <section className="relative overflow-hidden rounded-2xl border border-border/60 bg-gradient-to-br from-sky-500/10 via-indigo-500/5 to-emerald-500/10 p-4 sm:p-6">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-2 py-0.5 text-caption text-primary">
              <Sparkles className="size-3" />
              {PIPELINE_COPY.hero.badge}
            </span>
            <h2 className="font-heading text-title-sm">{PIPELINE_COPY.hero.title}</h2>
          </div>
          <p className="text-body text-muted-foreground">{PIPELINE_COPY.hero.description}</p>
        </div>

        <div className="flex flex-col gap-1.5 lg:w-64 lg:shrink-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption text-muted-foreground">
              {PIPELINE_COPY.diagram.progress}
              {PIPELINE_COPY.separator}
              {progress.done} / {progress.total}
            </span>
            <span className="text-caption font-medium">
              {progress.currentStageId
                ? `${PIPELINE_COPY.diagram.current}：${stageOf(progress.currentStageId).title}`
                : PIPELINE_COPY.diagram.allDone}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={cn(
                "h-full rounded-full bg-gradient-to-r from-sky-500 via-indigo-500 to-emerald-500 transition-all duration-200",
                EASE,
              )}
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
      </header>

      <ol
        aria-label={PIPELINE_COPY.hero.title}
        className="my-6 flex flex-col gap-2 lg:flex-row lg:items-start lg:gap-0"
      >
        {steps.map((step, index) => {
          // The connector entering a step carries the gate of the step it leaves.
          const gateId = index > 0 ? (steps[index - 1]?.gate ?? null) : null;
          return (
            <li key={step.group} className="flex flex-1 flex-col lg:flex-row lg:items-start">
              {index > 0 && gateId ? (
                <Connector
                  gateId={gateId}
                  approved={Boolean(state.gates[gateId])}
                  unlocked={(steps[index - 1]?.stages ?? []).some(
                    (stage) => stageStatus(state, stage.id) === "delivered",
                  )}
                  passed={step.stages.some(
                    (stage) => stageStatus(state, stage.id) !== "pending",
                  )}
                  selected={active.kind === "gate" && active.gate === gateId}
                  onSelect={setSelection}
                />
              ) : index > 0 ? (
                <div className="h-12 lg:mt-12 lg:h-auto lg:flex-1" aria-hidden="true">
                  <div className="ml-8 h-full w-0.5 rounded-full bg-border lg:ml-0 lg:h-0.5 lg:w-full" />
                </div>
              ) : null}
              <StepNode
                step={step}
                index={index}
                status={stepStatusOf(state, step.stages)}
                isCurrent={currentGroup === step.group}
                selected={active.kind === "step" && active.group === step.group}
                onSelect={setSelection}
              />
            </li>
          );
        })}
      </ol>

      <div
        aria-live="polite"
        className="min-h-40 rounded-xl border border-border/60 bg-background/80 p-4 sm:p-5"
      >
        {activeStep ? (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <span className="flex size-6 items-center justify-center rounded-full bg-primary/10 text-caption font-semibold text-primary">
                {steps.indexOf(activeStep) + 1}
              </span>
              <h3 className="font-heading text-body font-medium">
                {activeStep.stages.map((stage) => stage.title).join(" ∥ ")}
              </h3>
            </div>
            <div
              className={cn(
                "grid gap-4",
                activeStep.stages.length > 1 && "md:grid-cols-2 md:divide-x md:divide-border/60",
              )}
            >
              {activeStep.stages.map((stage) => (
                <div key={stage.id} className="flex">
                  <StageNode
                    stage={stage}
                    status={stageStatus(state, stage.id)}
                    artifact={state.artifacts[stage.id]}
                    action={actionByKey.get(`dispatch:${stage.id}`)}
                    busy={busyKey === `dispatch:${stage.id}`}
                    blockedReason={blockedReasons[`dispatch:${stage.id}`]}
                    onDispatch={onDispatch}
                  />
                </div>
              ))}
            </div>
          </div>
        ) : activeGate ? (
          <GatePanel
            gateId={activeGate}
            approved={gateApproved}
            unlocked={gateUnlocked}
            action={actionByKey.get(`gate:${activeGate}`)}
            returnAction={actionByKey.get(`return:${activeGate}`)}
            busy={busyKey === `gate:${activeGate}`}
            returnBusy={busyKey === `return:${activeGate}`}
            blockedReason={blockedReasons[`gate:${activeGate}`]}
            returnBlockedReason={blockedReasons[`return:${activeGate}`]}
            returnNote={returnNote}
            onReturnNoteChange={onReturnNoteChange}
            onApproveGate={onApproveGate}
            onReturnGate={onReturnGate}
          />
        ) : null}
      </div>
    </section>
  );
}
