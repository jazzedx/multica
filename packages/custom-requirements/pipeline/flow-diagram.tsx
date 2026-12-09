"use client";

import { useMemo } from "react";
import {
  ArrowRight,
  Check,
  CircleCheck,
  CircleDashed,
  Compass,
  FileText,
  ListChecks,
  Loader2,
  Lock,
  Palette,
  ShieldCheck,
  Sparkles,
  type IconComponent,
} from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import {
  PIPELINE_STAGES,
  ROLE_AGENT_NAME,
  actionKey,
  gateOf,
  pipelineProgress,
  stageStatus,
  type PipelineAction,
  type PipelineArtifact,
  type PipelineGateId,
  type PipelineStage,
  type PipelineStageId,
  type PipelineStageStatus,
  type PipelineState,
} from "./model";
import { PIPELINE_COPY } from "./copy";

const STAGE_ICON: Record<PipelineStageId, IconComponent> = {
  research: Compass,
  prd: FileText,
  ui_draft: Palette,
  ui_final: Palette,
  breakdown: ListChecks,
  coverage: ShieldCheck,
};

const STATUS_CLASS: Record<PipelineStageStatus, string> = {
  pending: "border-dashed border-border/70 bg-background/70",
  dispatched: "border-sky-500/40 bg-sky-500/10",
  delivered: "border-amber-500/40 bg-amber-500/10",
  approved: "border-emerald-500/40 bg-emerald-500/10",
};

const STATUS_TEXT_CLASS: Record<PipelineStageStatus, string> = {
  pending: "text-muted-foreground",
  dispatched: "text-sky-600 dark:text-sky-400",
  delivered: "text-amber-600 dark:text-amber-400",
  approved: "text-emerald-600 dark:text-emerald-400",
};

interface DiagramRow {
  group: number;
  stages: PipelineStage[];
  /** The gate that approves this row, if the row has one. */
  gate: PipelineGateId | null;
}

function rowsOf(stages: readonly PipelineStage[]): DiagramRow[] {
  const rows: DiagramRow[] = [];
  for (const stage of stages) {
    const last = rows[rows.length - 1];
    if (last && last.group === stage.parallelGroup) {
      last.stages.push(stage);
      continue;
    }
    rows.push({ group: stage.parallelGroup, stages: [stage], gate: null });
  }
  for (const row of rows) {
    row.gate = row.stages.find((stage) => stage.gate)?.gate ?? null;
  }
  return rows;
}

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
  isCurrent: boolean;
  action: PipelineAction | undefined;
  busy: boolean;
  blockedReason: string | undefined;
  onDispatch: ((stage: PipelineStageId) => void) | undefined;
}

function StageNode({
  stage,
  status,
  artifact,
  isCurrent,
  action,
  busy,
  blockedReason,
  onDispatch,
}: StageNodeProps) {
  const Icon = STAGE_ICON[stage.id];
  return (
    <div
      className={cn(
        "group relative flex flex-col gap-2 rounded-xl border p-4 transition-all duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]",
        "hover:-translate-y-0.5 hover:shadow-md",
        STATUS_CLASS[status],
        isCurrent && "ring-2 ring-primary/40",
      )}
    >
      <div className="flex items-start gap-2">
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-lg border border-current/20",
            STATUS_TEXT_CLASS[status],
          )}
        >
          <Icon className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-body font-medium">{stage.title}</span>
            {isCurrent ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 text-caption text-primary">
                <Sparkles className="size-3" />
                {PIPELINE_COPY.diagram.current}
              </span>
            ) : null}
            <StatusPill status={status} />
          </div>
          <p className="text-caption text-muted-foreground">{stage.summary}</p>
        </div>
      </div>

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

interface GateNodeProps {
  gateId: PipelineGateId;
  approved: boolean;
  unlocked: boolean;
  action: PipelineAction | undefined;
  busy: boolean;
  blockedReason: string | undefined;
  onApproveGate: ((gate: PipelineGateId) => void) | undefined;
}

function GateNode({
  gateId,
  approved,
  unlocked,
  action,
  busy,
  blockedReason,
  onApproveGate,
}: GateNodeProps) {
  const gate = gateOf(gateId);
  const stateClass = approved
    ? "border-emerald-500/40 bg-emerald-500/10"
    : unlocked
      ? "border-amber-500/40 bg-amber-500/10"
      : "border-dashed border-border/70 bg-background/70";
  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-xl border p-3 transition-all duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] lg:w-64",
        stateClass,
      )}
    >
      <div className="flex items-center gap-2">
        {approved ? (
          <Check className="size-4 text-emerald-600 dark:text-emerald-400" />
        ) : unlocked ? (
          <CircleCheck className="size-4 text-amber-600 dark:text-amber-400" />
        ) : (
          <Lock className="size-4 text-muted-foreground" />
        )}
        <span className="text-body font-medium">{gate.title}</span>
      </div>
      <p className="text-caption text-muted-foreground">{gate.summary}</p>
      <span className="text-caption text-muted-foreground">
        {approved
          ? PIPELINE_COPY.gate.approved
          : unlocked
            ? PIPELINE_COPY.gate.waiting
            : PIPELINE_COPY.gate.locked}
      </span>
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
    </div>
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
}

/**
 * The pipeline as a picture: one lane per parallel group, a gate beside the
 * lane it approves, the current stage lit and the progress bar on top.
 */
export function FlowDiagram({
  state,
  actions = [],
  busyKey = null,
  blockedReasons = {},
  onDispatch,
  onApproveGate,
}: FlowDiagramProps) {
  const rows = useMemo(() => rowsOf(PIPELINE_STAGES), []);
  const progress = pipelineProgress(state);
  const percent = Math.round(progress.ratio * 100);
  const currentStage = PIPELINE_STAGES.find((stage) => stage.id === progress.currentStageId);
  const actionByKey = useMemo(
    () => new Map(actions.map((action) => [actionKey(action), action])),
    [actions],
  );

  return (
    <section className="relative overflow-hidden rounded-2xl border border-border/60 bg-gradient-to-br from-sky-500/10 via-indigo-500/5 to-emerald-500/10 p-4 sm:p-6">
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-2 py-0.5 text-caption text-primary">
            <Sparkles className="size-3" />
            {PIPELINE_COPY.hero.badge}
          </span>
          <h2 className="font-heading text-title-sm">{PIPELINE_COPY.hero.title}</h2>
        </div>
        <p className="text-body text-muted-foreground">{PIPELINE_COPY.hero.subtitle}</p>

        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-caption text-muted-foreground">
              {PIPELINE_COPY.diagram.progress} · {PIPELINE_COPY.diagram.done} {progress.done} /{" "}
              {progress.total}
            </span>
            <span className="text-caption font-medium">
              {currentStage
                ? `${PIPELINE_COPY.diagram.current}：${currentStage.title}`
                : PIPELINE_COPY.diagram.allDone}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-gradient-to-r from-sky-500 via-indigo-500 to-emerald-500 transition-all duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
      </header>

      <div className="mt-5 flex flex-col gap-3">
        {rows.map((row, index) => {
          const previous = rows[index - 1];
          const previousDone = previous
            ? previous.stages.every((stage) => stageStatus(state, stage.id) === "approved")
            : false;
          const gateId = row.gate;
          const gateAction = gateId ? actionByKey.get(`gate:${gateId}`) : undefined;
          const gateApproved = gateId ? Boolean(state.gates[gateId]) : false;
          const gateUnlocked = gateId
            ? row.stages.some((stage) => stageStatus(state, stage.id) === "delivered")
            : false;

          return (
            <div key={row.group} className="flex flex-col gap-3">
              {index > 0 ? (
                <div className="flex items-center justify-center" aria-hidden="true">
                  <ArrowRight
                    className={cn(
                      "size-4 rotate-90 transition-colors duration-200",
                      previousDone ? "text-emerald-500" : "text-border",
                    )}
                  />
                </div>
              ) : null}

              <div className="flex flex-col gap-3 lg:flex-row lg:items-stretch">
                <div
                  className={cn(
                    "grid flex-1 gap-3",
                    row.stages.length > 1 && "sm:grid-cols-2",
                  )}
                >
                  {row.stages.map((stage) => (
                    <StageNode
                      key={stage.id}
                      stage={stage}
                      status={stageStatus(state, stage.id)}
                      artifact={state.artifacts[stage.id]}
                      isCurrent={progress.currentStageId === stage.id}
                      action={actionByKey.get(`dispatch:${stage.id}`)}
                      busy={busyKey === `dispatch:${stage.id}`}
                      blockedReason={blockedReasons[`dispatch:${stage.id}`]}
                      onDispatch={onDispatch}
                    />
                  ))}
                </div>

                {gateId ? (
                  <GateNode
                    gateId={gateId}
                    approved={gateApproved}
                    unlocked={gateUnlocked}
                    action={gateAction}
                    busy={busyKey === `gate:${gateId}`}
                    blockedReason={blockedReasons[`gate:${gateId}`]}
                    onApproveGate={onApproveGate}
                  />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
