"use client";

import { useId, type ReactNode } from "react";
import { AlertCircle, Check, Undo2 } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { AppLink } from "@multica/views/navigation";
import { COLLAB_COPY } from "./copy";
import { STATUS_META } from "./network";
import { chainLabel, type WorkbenchAction, type WorkbenchState } from "./workbench-state";
import { handlerName, taskRows, type TaskRow } from "./workbench-facts";
import type { Gatekeeper } from "./materials";
import { isScopeGate, scopeApprovalProblems, scopeArtifacts } from "./scope";
import type { CollabGraph, HandlerKind, StepRunStatus } from "./contract";
import type { WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";

export interface ChatMessage {
  id: string;
  author: string;
  at: string | null;
  text: string;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-label font-medium text-foreground">{title}</p>
      {children}
    </div>
  );
}

export function StatusLine({ status, prefix }: { status: StepRunStatus; prefix?: string }) {
  const meta = STATUS_META[status];
  return (
    <p className="flex items-center gap-2 text-label">
      {prefix ? <span className="text-muted-foreground">{prefix}</span> : null}
      <span className={cn("inline-flex items-center gap-1.5", meta.text)}>
        <span className={cn("size-2 rounded-full", status === "not_started" ? "bg-muted-foreground/40" : "bg-current")} />
        {meta.label}
      </span>
    </p>
  );
}

export function List({ children }: { children: ReactNode }) {
  return <ul className="flex flex-col gap-2">{children}</ul>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <li className="text-label text-muted-foreground">{children}</li>;
}

export function TaskRows({ rows }: { rows: readonly TaskRow[] }) {
  if (rows.length === 0) return <Empty>{COLLAB_COPY.panel.stepConfig.noTasks}</Empty>;
  return (
    <>
      {rows.map((task) => {
        const row = (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="shrink-0 text-caption text-muted-foreground">{task.identifier}</span>
            <span className="min-w-0 flex-1 truncate text-label">{task.title}</span>
            <span className="shrink-0 text-caption text-muted-foreground">{STATUS_META[task.status].label}</span>
          </span>
        );
        return (
          <li key={task.key} className="flex min-w-0 items-center">
            {task.href ? (
              <AppLink href={task.href} className="flex min-w-0 flex-1 rounded-md hover:text-primary">
                {row}
              </AppLink>
            ) : (
              row
            )}
          </li>
        );
      })}
    </>
  );
}

const HANDLER_KINDS: readonly HandlerKind[] = ["member", "agent", "squad"];

const CHOICE =
  "rounded-lg border px-3 py-2 text-left transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const SEGMENT =
  "rounded-md px-2 py-1.5 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring";
const CHOSEN = "border-primary/40 bg-primary/5";
const SEGMENT_CHOSEN = "bg-background font-medium text-foreground shadow-sm";
const UNCHOSEN = "text-muted-foreground";

export function StepConfigPanel({
  state,
  graph,
  snapshot,
  directory,
  dispatch,
}: {
  state: WorkbenchState;
  graph: CollabGraph;
  snapshot: WorkbenchSnapshot;
  directory: WorkbenchDirectory;
  dispatch: (action: WorkbenchAction) => void;
}) {
  const stepId = state.selection?.kind === "step" ? state.selection.id : "";
  const step = state.config.steps.find((candidate) => candidate.id === stepId);
  const labelId = useId();
  if (!step) return null;
  const copy = COLLAB_COPY.panel.stepConfig;
  const draft = state.draft?.stepId === step.id ? state.draft : null;
  const current = step.handler;
  const kind = draft?.kind ?? current?.kind ?? "member";
  const targetId = draft?.id ?? current?.id ?? "";
  const startMode = draft?.startMode ?? state.startModes[step.id] ?? "now";
  const poolOf = (candidate: HandlerKind) =>
    candidate === "member" ? directory.members : candidate === "agent" ? directory.agents : directory.squads;
  const pool = poolOf(kind);
  const edit = (patch: Partial<{ kind: HandlerKind; id: string; startMode: "now" | "backlog" }>) => {
    const nextKind = patch.kind ?? kind;
    const nextId = patch.id ?? targetId;
    // Switching the kind of handler drops a target that does not belong to it.
    const kept = poolOf(nextKind).some((entry) => entry.id === nextId) ? nextId : "";
    dispatch({
      type: "edit_handler",
      stepId: step.id,
      kind: nextKind,
      id: kept,
      startMode: patch.startMode ?? startMode,
    });
  };
  const busy = state.busyKey !== null;
  const locked = state.lockedSteps.includes(step.id);
  const status = graph.nodes.find((node) => node.id === `step:${step.id}`)?.status ?? "not_started";
  const hasTask = snapshot.facts.tasks.some((task) => task.record.source_step === step.id);
  // A step already running, queued or holding a finished task waits for its
  // executor or a person; dispatching it again would duplicate the work.
  const heldByRun = status === "running" || status === "queued" || (status === "waiting_human" && hasTask);
  const canStart = Boolean(current) && !draft && !busy && !locked && !heldByRun;
  const dispatching = state.busyKey === `dispatch:${step.id}`;
  const accepting = state.busyKey === `accept:${step.id}`;
  const canAccept = status === "waiting_human" && !busy;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <p className="text-caption text-muted-foreground">{chainLabel(state.config, step.id)}</p>
        <p className="text-label text-muted-foreground">{step.summary}</p>
        <StatusLine status={status} />
      </div>

      <Section title={copy.handler}>
        <div role="group" aria-labelledby={labelId} className="grid grid-cols-3 gap-1 rounded-lg bg-muted/60 p-1">
          {HANDLER_KINDS.map((candidate) => (
            <button
              key={candidate}
              type="button"
              aria-pressed={kind === candidate}
              onClick={() => edit({ kind: candidate })}
              className={cn(SEGMENT, kind === candidate ? SEGMENT_CHOSEN : UNCHOSEN)}
            >
              {candidate === "squad" ? COLLAB_COPY.network.squad : COLLAB_COPY.network[candidate]}
            </button>
          ))}
        </div>
      </Section>

      <Section title={copy.handlerTarget}>
        <Select
          items={pool.map((entry) => ({ value: entry.id, label: entry.name }))}
          value={targetId || null}
          onValueChange={(next) => edit({ id: next ?? "" })}
        >
          <SelectTrigger className="w-full" aria-labelledby={labelId}>
            <SelectValue placeholder={pool.length === 0 ? copy.noOptions : copy.none} />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {pool.map((entry) => (
              <SelectItem key={entry.id} value={entry.id}>
                {entry.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {kind === "squad" && targetId ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-caption text-muted-foreground">{copy.squadMembers}</p>
            <List>
              {(directory.squads.find((squad) => squad.id === targetId)?.members ?? []).map((member) => (
                <li key={`${member.kind}:${member.id}`} className="flex items-center justify-between gap-2 text-label">
                  <span className="min-w-0 truncate">
                    {handlerName({ kind: member.kind, id: member.id }, directory)}
                  </span>
                  <span className="shrink-0 text-caption text-muted-foreground">{member.role}</span>
                </li>
              ))}
            </List>
          </div>
        ) : null}
      </Section>

      {kind === "agent" || kind === "squad" ? (
        <Section title={copy.startMode}>
          <div className="flex flex-col gap-2">
            {(["now", "backlog"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={startMode === mode}
                onClick={() =>
                  draft
                    ? edit({ startMode: mode })
                    : dispatch({ type: "set_start_mode", stepId: step.id, startMode: mode })
                }
                className={cn(CHOICE, startMode === mode ? CHOSEN : "border-border")}
              >
                <span
                  className={cn(
                    "mt-1 flex size-3.5 shrink-0 items-center justify-center rounded-full border",
                    startMode === mode ? "border-primary bg-primary" : "border-border",
                  )}
                >
                  {startMode === mode ? <Check className="size-2.5 text-primary-foreground" /> : null}
                </span>
                <span className="text-label">{mode === "now" ? copy.modeNow : copy.modeBacklog}</span>
              </button>
            ))}
          </div>
        </Section>
      ) : null}

      <Section title={COLLAB_COPY.panel.stat.tasks}>
        <List>
          <TaskRows rows={taskRows(snapshot, (fact) => fact.record.source_step === step.id)} />
        </List>
      </Section>

      <div className="flex flex-col gap-2 rounded-lg bg-muted/40 p-3">
        <p className="text-caption text-muted-foreground">{copy.configHint}</p>
        {locked ? <p className="text-caption text-destructive">{copy.locked}</p> : null}
      </div>

      {draft ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => dispatch({ type: "cancel_draft" })}>
            {copy.cancel}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => dispatch({ type: "apply_draft" })}>
            {copy.apply}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Button
          type="button"
          disabled={!canStart}
          aria-busy={dispatching}
          onClick={() => dispatch({ type: "start_step", stepId: step.id })}
        >
          {dispatching ? copy.starting : copy.start}
        </Button>
        <p className="text-caption text-muted-foreground">
          {!current ? copy.noHandler : draft ? copy.draftPending : heldByRun ? copy.startWaiting : copy.startHint}
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Button
          type="button"
          variant="outline"
          disabled={!canAccept}
          aria-busy={accepting}
          onClick={() => dispatch({ type: "accept_step", stepId: step.id })}
        >
          {accepting ? copy.accepting : copy.accept}
        </Button>
        <p className="text-caption text-muted-foreground">
          {status === "completed" ? copy.acceptDone : copy.acceptHint}
        </p>
      </div>
    </div>
  );
}

export function GateFormPanel({
  state,
  graph,
  snapshot,
  dispatch,
  gatekeeper,
}: {
  state: WorkbenchState;
  graph: CollabGraph;
  snapshot: WorkbenchSnapshot;
  dispatch: (action: WorkbenchAction) => void;
  /** Who the gate waits for; null when the project names nobody the workspace can assign. */
  gatekeeper: Gatekeeper | null;
}) {
  const selectedId = state.selection?.kind === "step" ? state.selection.id : "";
  const gate =
    state.config.gates.find((candidate) => candidate.id === selectedId) ??
    state.config.gates.find((candidate) => candidate.afterStep === selectedId);
  const noteId = useId();
  if (!gate) return null;
  const copy = COLLAB_COPY.panel.gate;
  const status = graph.nodes.find((node) => node.id === `gate:${gate.id}`)?.status ?? "not_started";
  const approved = snapshot.facts.approvedGates.includes(gate.id);
  // A return is recorded from the step the gate unlocks back to the step it reviews.
  const rework = snapshot.facts.returns.find(
    (fact) => fact.open && fact.toStep === gate.afterStep && gate.unlocks.includes(fact.fromStep),
  );
  const busy = state.busyKey !== null;
  const open = status === "waiting_human";
  const deciding = state.busyKey === `gate:${gate.id}`;
  const upstream = state.config.steps.find((step) => step.id === gate.afterStep);
  // The scope gate confirms the product step's own PRD and UED, so it shows
  // what has been registered and refuses approval until both are on the root.
  const scopeGate = isScopeGate(state.config, gate.id);
  const scopeReport = scopeGate ? scopeArtifacts(state.config, snapshot.facts.artifacts) : null;
  const scopeProblems = scopeGate ? scopeApprovalProblems(state.config, gate.id, snapshot.facts.artifacts) : [];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <p className="text-caption text-muted-foreground">{chainLabel(state.config, gate.id)}</p>
        <p className="text-label text-muted-foreground">{gate.summary}</p>
        <StatusLine status={status} />
      </div>

      {approved || rework ? (
        <p className="flex items-start gap-2 rounded-lg bg-muted/40 p-3 text-label text-muted-foreground">
          <Check className="mt-0.5 size-4 shrink-0" />
          {approved ? copy.approved : copy.returned}
        </p>
      ) : null}
      {!open && !approved ? (
        <p className="flex items-start gap-2 rounded-lg bg-muted/40 p-3 text-label text-muted-foreground">
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          {copy.locked}
        </p>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <p className="text-label font-medium text-foreground">{copy.upstream}</p>
        <p className="text-label text-muted-foreground">
          {upstream?.title ?? COLLAB_COPY.inputs.unknown}
        </p>
      </div>

      {scopeReport ? (
        <div className="flex flex-col gap-1.5">
          <p className="text-label font-medium text-foreground">{copy.scopeTitle}</p>
          <p className="text-label text-muted-foreground">
            {copy.scopePrd}
            {COLLAB_COPY.separator}
            {copy.scopeCount(scopeReport.prd.length)}
          </p>
          <p className="text-label text-muted-foreground">
            {copy.scopeUed}
            {COLLAB_COPY.separator}
            {copy.scopeCount(scopeReport.ued.length)}
          </p>
          <p className="text-caption text-muted-foreground">{copy.scopeHint}</p>
          {scopeProblems.length > 0 ? (
            <ul className="flex flex-col gap-0.5">
              {scopeProblems.map((problem) => (
                <li key={problem} className="text-caption text-destructive">
                  {problem}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <p className="text-label font-medium text-foreground">{copy.gatekeeper}</p>
        {gatekeeper ? (
          <p className="flex items-baseline gap-1.5 text-label">
            <span>{gatekeeper.name}</span>
            <span className="text-caption text-muted-foreground">{copy.gatekeeperOrigin[gatekeeper.origin]}</span>
          </p>
        ) : (
          <p className="text-label text-muted-foreground">{copy.gatekeeperMissing}</p>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={noteId} className="sr-only">
          {copy.notePlaceholder}
        </label>
        <Textarea
          id={noteId}
          value={state.gateNote}
          onChange={(event) => dispatch({ type: "set_gate_note", text: event.target.value })}
          placeholder={copy.notePlaceholder}
          rows={3}
          className="resize-y text-label"
        />
      </div>

      <div className="flex flex-col gap-2">
        <Button
          type="button"
          disabled={busy || !open || scopeProblems.length > 0}
          aria-busy={deciding}
          onClick={() => dispatch({ type: "decide_gate", gateId: gate.id, decision: "approve" })}
        >
          {deciding ? copy.submitting : copy.approve}
        </Button>
        <Button
          type="button"
          variant="destructive"
          disabled={busy || !open}
          onClick={() => dispatch({ type: "decide_gate", gateId: gate.id, decision: "return" })}
        >
          <Undo2 className="size-4" />
          {copy.return}
        </Button>
        <p className="text-caption text-muted-foreground">{copy.hint}</p>
      </div>
    </div>
  );
}

export function ArtifactPanel({
  state,
  graph,
  snapshot,
}: {
  state: WorkbenchState;
  graph: CollabGraph;
  snapshot: WorkbenchSnapshot;
}) {
  const id = state.selection?.kind === "artifact" ? state.selection.id : "";
  const node = graph.nodes.find((candidate) => candidate.id === id && candidate.kind === "artifact");
  const step = node?.step ? state.config.steps.find((candidate) => candidate.id === node.step) : undefined;
  const href = node ? snapshot.docHref(node.docId) : null;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <p className="text-title-sm font-semibold break-words">{node?.label}</p>
        {step ? (
          <p className="text-label text-muted-foreground">
            {COLLAB_COPY.panel.artifact.fromStep}
            {COLLAB_COPY.separator}
            {step.title}
          </p>
        ) : null}
      </div>
      {href ? (
        <AppLink
          href={href}
          className="inline-flex h-8 items-center justify-center rounded-lg bg-primary px-3 text-label font-medium text-primary-foreground transition-opacity duration-150 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {COLLAB_COPY.panel.artifact.open}
        </AppLink>
      ) : (
        <p className="text-label text-muted-foreground">{COLLAB_COPY.panel.artifact.noLink}</p>
      )}
    </div>
  );
}
