"use client";

import type { ReactNode } from "react";
import { Loader2, Send, X } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { AppLink } from "@multica/views/navigation";
import { COLLAB_COPY } from "./copy";
import { STATUS_META, stepOf } from "./network";
import {
  ArtifactPanel,
  GateFormPanel,
  List,
  Section,
  StepConfigPanel,
  type ChatMessage,
} from "./panels";
import { chatContext, panelFor, type WorkbenchAction, type WorkbenchState } from "./workbench-state";
import type {
  CollabArtifactFact,
  CollabDirectory,
  CollabFlowConfig,
  CollabRunState,
  CollabSnapshot,
  CollabStatus,
} from "./types";

const PRIMARY_LINK =
  "inline-flex h-8 items-center justify-center rounded-lg bg-primary px-3 text-label font-medium text-primary-foreground transition-opacity duration-150 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** The status a finished run leaves its step in until a person accepts the product. */
const RUN_STATUS: Record<CollabRunState, CollabStatus> = {
  queued: "queued",
  running: "running",
  completed: "waiting_human",
  failed: "failed",
  cancelled: "idle",
};

function OverviewPanel({ state, snapshot }: { state: WorkbenchState; snapshot: CollabSnapshot }) {
  const statuses = state.config.steps.map((step) => snapshot.steps[step.id]?.status ?? "idle");
  const count = (matching: readonly CollabStatus[]) =>
    statuses.filter((status) => matching.includes(status)).length;
  const taskCount = Object.values(snapshot.steps).reduce((sum, step) => sum + step.tasks.length, 0);
  const stats: [string, number][] = [
    [COLLAB_COPY.panel.stat.running, count(["running", "queued"])],
    [COLLAB_COPY.panel.stat.waiting, count(["waiting_human"])],
    [COLLAB_COPY.panel.stat.failed, count(["failed", "returned"])],
    [COLLAB_COPY.panel.stat.done, count(["done"])],
    [COLLAB_COPY.panel.stat.handoffs, snapshot.handoffs.length],
    [COLLAB_COPY.panel.stat.tasks, taskCount],
  ];
  return (
    <div className="flex flex-col gap-5">
      <Section title={COLLAB_COPY.panel.artifacts}>
        {snapshot.artifacts.length === 0 ? (
          <p className="text-label text-muted-foreground">{COLLAB_COPY.panel.noArtifacts}</p>
        ) : (
          <List>
            {snapshot.artifacts.map((artifact) => (
              <ArtifactRow
                key={artifact.id}
                artifact={artifact}
                suffix={stepOf(state.config, artifact.stepId)?.title}
              />
            ))}
          </List>
        )}
      </Section>
      <Section title={COLLAB_COPY.panel.stats}>
        <dl className="grid grid-cols-2 gap-2">
          {stats.map(([label, value]) => (
            <div key={label} className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
              <dd className="text-title-sm font-semibold tabular-nums">{value}</dd>
              <dt className="text-caption text-muted-foreground">{label}</dt>
            </div>
          ))}
        </dl>
      </Section>
    </div>
  );
}

function ArtifactRow({ artifact, suffix }: { artifact: CollabArtifactFact; suffix?: string }) {
  const row = (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
      <span className="min-w-0 flex-1 truncate text-label">{artifact.title}</span>
      {suffix ? <span className="shrink-0 text-caption text-muted-foreground">{suffix}</span> : null}
    </span>
  );
  return (
    <li className="flex min-w-0 items-center">
      {artifact.href ? (
        <AppLink href={artifact.href} className="flex min-w-0 flex-1 rounded-md hover:text-primary">
          {row}
        </AppLink>
      ) : (
        row
      )}
    </li>
  );
}

function TaskPanel({ state, snapshot }: { state: WorkbenchState; snapshot: CollabSnapshot }) {
  const id = state.selection?.kind === "task" ? state.selection.id : "";
  const task = Object.values(snapshot.steps)
    .flatMap((step) => step.tasks)
    .find((candidate) => candidate.id === id);
  const copy = COLLAB_COPY.panel.task;
  if (!task) return <p className="text-label text-muted-foreground">{COLLAB_COPY.panel.stepConfig.noTasks}</p>;
  const rows: [string, ReactNode][] = [
    [copy.identifier, task.identifier],
    [copy.state, COLLAB_COPY.panel.taskState[task.state]],
    [copy.assignee, task.assigneeName ?? copy.unassigned],
  ];
  return (
    <div className="flex flex-col gap-5">
      <p className="text-title-sm font-semibold break-words">{task.title}</p>
      <dl className="flex flex-col gap-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3">
            <dt className="shrink-0 text-label text-muted-foreground">{label}</dt>
            <dd className="min-w-0 text-right text-label">{value}</dd>
          </div>
        ))}
      </dl>
      {task.href ? <AppLink href={task.href} className={PRIMARY_LINK}>{copy.open}</AppLink> : null}
    </div>
  );
}

function ActorPanel({
  state,
  snapshot,
  directory,
}: {
  state: WorkbenchState;
  snapshot: CollabSnapshot;
  directory: CollabDirectory;
}) {
  const id = state.selection?.kind === "actor" ? state.selection.id : "";
  const [, kind, actorId = ""] = id.split(":");
  const copy = COLLAB_COPY.panel.actor;
  const isLeader = kind === "leader";
  const stepIds = state.config.steps
    .filter((step) => step.handler && (isLeader ? step.handler.kind === "squad" && step.handler.id === actorId : step.handler.id === actorId))
    .map((step) => step.id);
  const squad = directory.squads.find((candidate) =>
    isLeader ? candidate.id === actorId : candidate.members.some((member) => member.id === actorId),
  );
  const role = isLeader
    ? COLLAB_COPY.network.leader
    : kind === "agent"
      ? (squad?.members.find((member) => member.id === actorId)?.role ?? COLLAB_COPY.network.agent)
      : COLLAB_COPY.network.member;
  const name = isLeader
    ? squad?.name
    : state.config.steps.find((step) => step.handler?.id === actorId)?.handler?.name;
  const runs = stepIds.flatMap((stepId) => snapshot.steps[stepId]?.runs ?? []).slice(-6).reverse();
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <p className="text-caption text-muted-foreground">{role}</p>
        <p className="text-title-sm font-semibold break-words">{name ?? COLLAB_COPY.inputs.unknown}</p>
      </div>
      <dl className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-label text-muted-foreground">{copy.steps}</dt>
          <dd className="min-w-0 text-right text-label">
            {stepIds.map((stepId) => stepOf(state.config, stepId)?.title).join("、") || COLLAB_COPY.inputs.noInput}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-label text-muted-foreground">{copy.squad}</dt>
          <dd className="text-right text-label">{squad?.name ?? copy.noSquad}</dd>
        </div>
      </dl>
      <Section title={copy.runs}>
        {runs.length === 0 ? (
          <p className="text-label text-muted-foreground">{copy.noRuns}</p>
        ) : (
          <List>
            {runs.map((run) => {
              const meta = STATUS_META[RUN_STATUS[run.state]];
              return (
                <li key={run.id} className="flex flex-col gap-0.5 rounded-lg border border-border/60 px-3 py-2">
                  <span className="flex items-center justify-between gap-2 text-label">
                    <span className={cn("inline-flex items-center gap-1.5", meta.text)}>
                      <span className="size-2 rounded-full bg-current" />
                      {COLLAB_COPY.panel.run.state[run.state]}
                    </span>
                    <span className="text-caption text-muted-foreground">
                      {run.durationSec === null
                        ? COLLAB_COPY.panel.run.noDuration
                        : COLLAB_COPY.panel.run.duration(run.durationSec)}
                    </span>
                  </span>
                  {run.error ? (
                    <span className="text-caption break-words text-destructive">
                      {COLLAB_COPY.panel.run.error}
                      {COLLAB_COPY.separator}
                      {run.error}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </List>
        )}
      </Section>
    </div>
  );
}

const PANEL_TITLE = {
  overview: COLLAB_COPY.panel.overviewTitle,
  step_config: COLLAB_COPY.panel.stepConfig.title,
  gate_form: COLLAB_COPY.panel.gate.title,
  artifact: COLLAB_COPY.panel.artifact.title,
  task: COLLAB_COPY.panel.task.title,
  actor: COLLAB_COPY.panel.actor.title,
} as const;

/** The right-hand workbench: whichever form or preview the selection opens. */
export function SidePanel({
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
  const panel = panelFor(state.selection, state.config);
  return (
    <Card className="gap-4 shadow-none">
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle className="font-heading text-title-sm">{PANEL_TITLE[panel]}</CardTitle>
        {state.selection ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={COLLAB_COPY.panel.clearSelection}
            onClick={() => dispatch({ type: "select", selection: null })}
          >
            <X className="size-4" />
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {panel === "overview" ? <OverviewPanel state={state} snapshot={snapshot} /> : null}
        {panel === "artifact" ? <ArtifactPanel state={state} snapshot={snapshot} /> : null}
        {panel === "task" ? <TaskPanel state={state} snapshot={snapshot} /> : null}
        {panel === "actor" ? <ActorPanel state={state} snapshot={snapshot} directory={directory} /> : null}
        {panel === "step_config" ? (
          <StepConfigPanel
            state={state}
            snapshot={snapshot}
            directory={directory}
            dispatch={dispatch}
          />
        ) : null}
        {panel === "gate_form" ? <GateFormPanel state={state} snapshot={snapshot} dispatch={dispatch} /> : null}
      </CardContent>
    </Card>
  );
}

export function ChatPanel({
  state,
  comments,
  dispatch,
}: {
  state: WorkbenchState;
  comments: readonly ChatMessage[];
  dispatch: (action: WorkbenchAction) => void;
}) {
  const copy = COLLAB_COPY.chat;
  const context = chatContext(state.selection, state.config);
  const sending = state.busyKey === "chat";
  return (
    <Card className="gap-3 shadow-none">
      <CardHeader>
        <CardTitle className="font-heading text-title-sm">{copy.title}</CardTitle>
        <p className="text-caption text-muted-foreground">{copy.hint}</p>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {context ? (
          <p className="inline-flex max-w-full items-center gap-1.5 self-start rounded-md border border-primary/25 bg-primary/5 px-2 py-1 text-caption text-primary">
            <span className="shrink-0">{copy.contextPrefix}</span>
            <span className="truncate">{context}</span>
            <button
              type="button"
              aria-label={copy.clearContext}
              onClick={() => dispatch({ type: "select", selection: null })}
              className="shrink-0 rounded-md hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <X className="size-3.5" />
            </button>
          </p>
        ) : null}
        <div className="flex max-h-72 flex-col gap-3 overflow-y-auto">
          {comments.length === 0 ? (
            <p className="text-label text-muted-foreground">{copy.empty}</p>
          ) : (
            comments.map((message) => (
              <div key={message.id} className="flex flex-col gap-0.5">
                <p className="flex items-baseline gap-2 text-caption text-muted-foreground">
                  <span className="font-medium text-foreground">{message.author}</span>
                  {message.at}
                </p>
                <p className="line-clamp-4 whitespace-pre-wrap break-words text-label">{message.text}</p>
              </div>
            ))
          )}
        </div>
        <div className="flex flex-col gap-2">
          <Textarea
            aria-label={copy.title}
            value={state.chatText}
            onChange={(event) => dispatch({ type: "set_chat_text", text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                dispatch({ type: "send_chat" });
              }
            }}
            placeholder={copy.placeholder}
            rows={3}
            className="resize-y text-label"
          />
          <Button
            type="button"
            size="sm"
            className="self-end"
            disabled={state.chatText.trim().length === 0 || state.busyKey !== null}
            aria-busy={sending}
            onClick={() => dispatch({ type: "send_chat" })}
          >
            {sending ? (
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <Send className="size-4" />
            )}
            {sending ? copy.sending : copy.send}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function InputsAndPeople({
  config,
  directory,
  brief,
}: {
  config: CollabFlowConfig;
  directory: CollabDirectory;
  brief: { title: string; href: string } | null;
}) {
  const copy = COLLAB_COPY.inputs;
  const stepsOf = (personId: string) =>
    config.steps
      .filter((step) => step.handler?.kind === "member" && step.handler.id === personId)
      .map((step) => step.title)
      .join("、");
  const people = directory.members.filter((person) => stepsOf(person.id));
  return (
    <Card className="gap-3 shadow-none">
      <CardHeader>
        <CardTitle className="font-heading text-title-sm">{copy.title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <p className="text-caption text-muted-foreground">{copy.inputs}</p>
          {brief ? (
            <AppLink
              href={brief.href}
              className="flex items-center gap-2 rounded-md px-1 py-0.5 text-label hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-caption text-primary">
                {COLLAB_COPY.page.brief.slice(0, 1)}
              </span>
              <span className="truncate">{brief.title}</span>
            </AppLink>
          ) : (
            <p className="text-label text-muted-foreground">{copy.noInput}</p>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <p className="text-caption text-muted-foreground">{copy.people}</p>
          {people.length === 0 ? (
            <p className="text-label text-muted-foreground">{COLLAB_COPY.panel.stepConfig.noHandler}</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {people.map((person) => (
                <li key={person.id} className="flex items-center gap-2 px-1">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-caption font-medium">
                    {person.name.slice(0, 1)}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-label">{person.name}</span>
                    <span className="block truncate text-caption text-muted-foreground">{stepsOf(person.id)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
