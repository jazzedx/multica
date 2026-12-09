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
import { STATUS_META, stepOf, stepOrder } from "./network";
import type { WorkbenchAction, WorkbenchState } from "./workbench-state";
import type {
  CollabArtifactFact,
  CollabDirectory,
  CollabHandlerKind,
  CollabSnapshot,
  CollabStatus,
} from "./types";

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

export function StatusLine({ status, prefix }: { status: CollabStatus; prefix?: string }) {
  const meta = STATUS_META[status];
  return (
    <p className="flex items-center gap-2 text-label">
      {prefix ? <span className="text-muted-foreground">{prefix}</span> : null}
      <span className={cn("inline-flex items-center gap-1.5", meta.text)}>
        <span className={cn("size-2 rounded-full", status === "idle" ? "bg-muted-foreground/40" : "bg-current")} />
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

function TaskRows({ tasks }: { tasks: CollabSnapshot["steps"][string]["tasks"] }) {
  if (tasks.length === 0) return <Empty>{COLLAB_COPY.panel.stepConfig.noTasks}</Empty>;
  return (
    <>
      {tasks.map((task) => {
        const row = (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="shrink-0 text-caption text-muted-foreground">{task.identifier}</span>
            <span className="min-w-0 flex-1 truncate text-label">{task.title}</span>
            <span className="shrink-0 text-caption text-muted-foreground">
              {COLLAB_COPY.panel.taskState[task.state]}
            </span>
          </span>
        );
        return (
          <li key={task.id} className="flex min-w-0 items-center">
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

const HANDLER_KINDS: readonly CollabHandlerKind[] = ["member", "agent", "squad"];

export function StepConfigPanel({
  state,
  snapshot,
  directory,
  dispatch,
}: {
  state: WorkbenchState;
  snapshot: CollabSnapshot;
  directory: CollabDirectory;
  dispatch: (action: WorkbenchAction) => void;
}) {
  const stepId = state.selection?.kind === "step" ? state.selection.id : "";
  const step = stepOf(state.config, stepId);
  const labelId = useId();
  if (!step) return null;
  const copy = COLLAB_COPY.panel.stepConfig;
  const draft = state.draft?.stepId === step.id ? state.draft : null;
  const current = step.handler;
  const kind = draft?.kind ?? current?.kind ?? "member";
  const targetId = draft?.id ?? current?.id ?? "";
  const startMode = draft?.startMode ?? step.startMode;
  const options =
    kind === "member" ? directory.members : kind === "agent" ? directory.agents : directory.squads;
  const edit = (patch: Partial<{ kind: CollabHandlerKind; id: string; startMode: "todo" | "backlog" }>) => {
    const nextKind = patch.kind ?? kind;
    const nextId = patch.id ?? targetId;
    // Switching the kind of handler drops a target that does not belong to it.
    const pool = nextKind === "member" ? directory.members : nextKind === "agent" ? directory.agents : directory.squads;
    const kept = pool.some((entry) => entry.id === nextId) ? nextId : "";
    const name = pool.find((entry) => entry.id === kept)?.name ?? current?.name ?? "";
    dispatch({
      type: "edit_handler",
      stepId: step.id,
      kind: nextKind,
      id: kept,
      name,
      startMode: patch.startMode ?? startMode,
    });
  };
  const busy = state.busyKey !== null;
  const locked = state.lockedSteps.includes(step.id);
  const canStart = Boolean(current) && !draft && !busy && !locked;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <p className="text-caption text-muted-foreground">
          {COLLAB_COPY.chain.stepLabel(stepOrder(state.config, step.id), step.title)}
        </p>
        <p className="text-label text-muted-foreground">{step.summary}</p>
        <StatusLine status={snapshot.steps[step.id]?.status ?? "idle"} />
      </div>

      <Section title={copy.handler}>
        <div role="group" aria-labelledby={labelId} className="grid grid-cols-3 gap-1 rounded-lg bg-muted/60 p-1">
          {HANDLER_KINDS.map((candidate) => (
            <button
              key={candidate}
              type="button"
              aria-pressed={kind === candidate}
              onClick={() => edit({ kind: candidate })}
              className={cn(
                "rounded-md px-2 py-1.5 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                "hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
                kind === candidate ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground",
              )}
            >
              {candidate === "squad" ? COLLAB_COPY.network.squad : COLLAB_COPY.network[candidate]}
            </button>
          ))}
        </div>
      </Section>

      <Section title={copy.handlerTarget}>
        <Select
          items={options.map((entry) => ({ value: entry.id, label: entry.name }))}
          value={targetId || null}
          onValueChange={(next) => edit({ id: next ?? "" })}
        >
          <SelectTrigger className="w-full" aria-labelledby={labelId}>
            <SelectValue placeholder={options.length === 0 ? copy.noOptions : copy.none} />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {options.map((entry) => (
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
            {(directory.squads.find((squad) => squad.id === targetId)?.members ?? []).map((member) => {
              const name =
                member.kind === "agent"
                  ? directory.agents.find((agent) => agent.id === member.id)?.name
                  : directory.members.find((person) => person.id === member.id)?.name;
              return (
                <li key={`${member.kind}:${member.id}`} className="flex items-center justify-between gap-2 text-label">
                  <span className="min-w-0 truncate">{name ?? member.id}</span>
                  <span className="shrink-0 text-caption text-muted-foreground">{member.role}</span>
                </li>
              );
            })}
          </List>
          </div>
        ) : null}
      </Section>

      {kind === "agent" || kind === "squad" ? (
        <Section title={copy.startMode}>
          <div className="flex flex-col gap-2">
            {(["todo", "backlog"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={startMode === mode}
                onClick={() => edit({ startMode: mode })}
                className={cn(
                  "flex items-start gap-2 rounded-lg border px-3 py-2 text-left transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                  "hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  startMode === mode ? "border-primary/40 bg-primary/5" : "border-border",
                )}
              >
                <span
                  className={cn(
                    "mt-1 flex size-3.5 shrink-0 items-center justify-center rounded-full border",
                    startMode === mode ? "border-primary bg-primary" : "border-border",
                  )}
                >
                  {startMode === mode ? <Check className="size-2.5 text-primary-foreground" /> : null}
                </span>
                <span className="text-label">{mode === "todo" ? copy.modeTodo : copy.modeBacklog}</span>
              </button>
            ))}
          </div>
        </Section>
      ) : null}

      <Section title={COLLAB_COPY.panel.stat.tasks}>
        <List>
          <TaskRows tasks={snapshot.steps[step.id]?.tasks ?? []} />
        </List>
      </Section>

      <div className="flex flex-col gap-2 rounded-lg bg-muted/40 p-3">
        <p className="text-caption text-muted-foreground">{copy.savedHint}</p>
        {locked ? <p className="text-caption text-destructive">{copy.locked}</p> : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {draft ? (
          <>
            <Button type="button" size="sm" variant="ghost" onClick={() => dispatch({ type: "cancel_draft" })}>
              {copy.cancel}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => dispatch({ type: "apply_draft" })}>
              {copy.apply}
            </Button>
          </>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || Boolean(draft) || state.config === state.savedConfig}
          onClick={() => dispatch({ type: "save_config" })}
        >
          {state.busyKey === "save" ? copy.saving : copy.save}
        </Button>
      </div>
      <div className="flex flex-col gap-1.5">
        <Button
          type="button"
          disabled={!canStart}
          aria-busy={state.busyKey === `dispatch:${step.id}`}
          onClick={() => dispatch({ type: "start_step", stepId: step.id })}
        >
          {state.busyKey === `dispatch:${step.id}` ? copy.starting : copy.start}
        </Button>
        <p className="text-caption text-muted-foreground">
          {!current ? copy.noHandler : draft ? copy.draftPending : copy.startHint}
        </p>
      </div>
    </div>
  );
}

export function GateFormPanel({
  state,
  snapshot,
  dispatch,
}: {
  state: WorkbenchState;
  snapshot: CollabSnapshot;
  dispatch: (action: WorkbenchAction) => void;
}) {
  const stepId = state.selection?.kind === "step" ? state.selection.id : "";
  const step = stepOf(state.config, stepId);
  const noteId = useId();
  if (!step) return null;
  const copy = COLLAB_COPY.panel.gate;
  const status = snapshot.steps[step.id]?.status ?? "idle";
  const fact = snapshot.gates[step.id];
  const busy = state.busyKey !== null;
  const open = status === "waiting_human" || status === "done";
  const deciding = state.busyKey === `gate:${step.id}`;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <p className="text-caption text-muted-foreground">
          {COLLAB_COPY.chain.stepLabel(stepOrder(state.config, step.id), step.title)}
        </p>
        <p className="text-label text-muted-foreground">{step.summary}</p>
        <StatusLine status={status} />
      </div>

      {!open ? (
        <p className="flex items-start gap-2 rounded-lg bg-muted/40 p-3 text-label text-muted-foreground">
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          {status === "returned" ? copy.returned : copy.locked}
        </p>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <p className="text-label font-medium text-foreground">{COLLAB_COPY.panel.gate.upstream}</p>
        <p className="text-label text-muted-foreground">
          {step.after ? stepOf(state.config, step.after)?.title : COLLAB_COPY.inputs.unknown}
        </p>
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
          disabled={busy || !open}
          aria-busy={deciding}
          onClick={() => dispatch({ type: "decide_gate", stepId: step.id, decision: "approve" })}
        >
          {deciding ? copy.submitting : copy.approve}
        </Button>
        <Button
          type="button"
          variant="destructive"
          disabled={busy || !open}
          onClick={() => dispatch({ type: "decide_gate", stepId: step.id, decision: "return" })}
        >
          <Undo2 className="size-4" />
          {copy.return}
        </Button>
        <p className="text-caption text-muted-foreground">{copy.hint}</p>
      </div>

      {fact?.decision ? (
        <Section title={copy.history}>
          <p className="text-label">
            {fact.decision === "approve" ? copy.approved : copy.returned}
            {fact.actor ? `${COLLAB_COPY.dot}${fact.actor}` : ""}
          </p>
          {fact.note ? <p className="text-label text-muted-foreground">{fact.note}</p> : null}
        </Section>
      ) : null}
    </div>
  );
}

export function ArtifactPanel({ state, snapshot }: { state: WorkbenchState; snapshot: CollabSnapshot }) {
  const id = state.selection?.kind === "artifact" ? state.selection.id : "";
  const artifact: CollabArtifactFact | undefined = snapshot.artifacts.find((candidate) => candidate.id === id);
  const step = artifact ? stepOf(state.config, artifact.stepId) : undefined;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <p className="text-title-sm font-semibold break-words">{artifact?.title}</p>
        {artifact && step ? (
          <>
            <p className="text-label text-muted-foreground">
              {COLLAB_COPY.panel.artifact.fromStep}
              {COLLAB_COPY.separator}
              {step.title}
            </p>
            <StatusLine status={snapshot.steps[step.id]?.status ?? "idle"} />
          </>
        ) : null}
      </div>
      {artifact?.href ? (
        <AppLink
          href={artifact.href}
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
