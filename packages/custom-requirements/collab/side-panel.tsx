"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { FileText, Loader2, Send, Upload, X } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { isImeComposing } from "@multica/core/utils";
import { AppLink } from "@multica/views/navigation";
import { MESSAGE_RUNE_LIMIT, messageTooLong } from "./chat";
import { COLLAB_COPY } from "./copy";
import { ArtifactPanel, GateFormPanel, List, Section, StepConfigPanel, TaskRows, type ChatMessage } from "./panels";
import type { Gatekeeper } from "./materials";
import { handlerName, taskRows } from "./workbench-facts";
import { squadRoleOf } from "./workflow";
import { chatContext, panelFor, type WorkbenchAction, type WorkbenchState } from "./workbench-state";
import type { CollabGraph } from "./contract";
import type { StepMaterial, WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";

function chainStatuses(state: WorkbenchState, graph: CollabGraph) {
  return state.config.steps.map((step) => graph.nodes.find((node) => node.id === `step:${step.id}`)?.status ?? "not_started");
}

function OverviewPanel({ state, graph, snapshot }: { state: WorkbenchState; graph: CollabGraph; snapshot: WorkbenchSnapshot }) {
  const statuses = chainStatuses(state, graph);
  const count = (matching: readonly string[]) => statuses.filter((status) => matching.includes(status)).length;
  const stats: [string, number][] = [
    [COLLAB_COPY.panel.stat.running, count(["running", "queued"])],
    [COLLAB_COPY.panel.stat.waiting, count(["waiting_human"])],
    [COLLAB_COPY.panel.stat.failed, count(["failed"])],
    [COLLAB_COPY.panel.stat.done, count(["completed"])],
    [COLLAB_COPY.panel.stat.handoffs, snapshot.handoffs.length],
    [COLLAB_COPY.panel.stat.tasks, snapshot.facts.tasks.length],
  ];
  const artifacts = graph.nodes.filter((node) => node.kind === "artifact");
  return (
    <div className="flex flex-col gap-5">
      <Section title={COLLAB_COPY.panel.artifacts}>
        {artifacts.length === 0 ? (
          <p className="text-label text-muted-foreground">{COLLAB_COPY.panel.noArtifacts}</p>
        ) : (
          <List>
            {artifacts.map((artifact) => {
              const href = snapshot.docHref(artifact.docId);
              const row = (
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
                  <span className="min-w-0 flex-1 truncate text-label">{artifact.label}</span>
                  {artifact.step ? (
                    <span className="shrink-0 text-caption text-muted-foreground">
                      {state.config.steps.find((step) => step.id === artifact.step)?.title}
                    </span>
                  ) : null}
                </span>
              );
              return (
                <li key={artifact.id} className="flex min-w-0 items-center">
                  {href ? (
                    <AppLink href={href} className="flex min-w-0 flex-1 rounded-md hover:text-primary">
                      {row}
                    </AppLink>
                  ) : (
                    row
                  )}
                </li>
              );
            })}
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

function TaskPanel({
  state,
  snapshot,
  directory,
}: {
  state: WorkbenchState;
  snapshot: WorkbenchSnapshot;
  directory: WorkbenchDirectory;
}) {
  const id = state.selection?.kind === "task" ? state.selection.id : "";
  const row = taskRows(snapshot).find((candidate) => candidate.key === id);
  const copy = COLLAB_COPY.panel.task;
  if (!row) return <p className="text-label text-muted-foreground">{COLLAB_COPY.panel.stepConfig.noTasks}</p>;
  const issueState = COLLAB_COPY.panel.taskState as Record<string, string>;
  const rows: [string, string][] = [
    [copy.identifier, row.identifier],
    [copy.state, row.issueStatus ? (issueState[row.issueStatus] ?? row.issueStatus) : COLLAB_COPY.inputs.unknown],
    [COLLAB_COPY.panel.run.latest, row.run ? COLLAB_COPY.panel.run.state[row.run.status] ?? row.run.status : COLLAB_COPY.panel.run.noRun],
    [copy.assignee, handlerName(row.target, directory)],
  ];
  return (
    <div className="flex flex-col gap-5">
      <p className="text-title-sm font-semibold break-words">{row.title}</p>
      <dl className="flex flex-col gap-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3">
            <dt className="shrink-0 text-label text-muted-foreground">{label}</dt>
            <dd className="min-w-0 text-right text-label">{value}</dd>
          </div>
        ))}
      </dl>
      {row.href ? (
        <AppLink
          href={row.href}
          className="inline-flex h-8 items-center justify-center rounded-lg bg-primary px-3 text-label font-medium text-primary-foreground transition-opacity duration-150 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {copy.open}
        </AppLink>
      ) : null}
    </div>
  );
}

function ActorPanel({
  state,
  snapshot,
  directory,
}: {
  state: WorkbenchState;
  snapshot: WorkbenchSnapshot;
  directory: WorkbenchDirectory;
}) {
  const copy = COLLAB_COPY.panel.actor;
  const agentId = state.selection?.kind === "leader" ? state.selection.id : "";
  // The leader takes a step through its squad; an agent member takes its own.
  const stepTitles = state.config.steps
    .flatMap((step) => (step.handler ? [{ title: step.title, handler: step.handler }] : []))
    .filter(
      ({ handler }) =>
        handler.kind === "agent"
          ? handler.id === agentId
          : handler.kind === "squad" &&
            (snapshot.squadLeaders?.[handler.id] ??
              directory.squads.find((squad) => squad.id === handler.id)?.leaderId) === agentId,
    )
    .map(({ title }) => title);
  const squad = directory.squads.find((candidate) => candidate.leaderId === agentId);
  const name = directory.agents.find((agent) => agent.id === agentId)?.name ?? COLLAB_COPY.inputs.unknown;
  // The role comes from the Squad's own roster, not from the agent's name.
  const role = squadRoleOf(directory, agentId) ?? copy.agentRole;
  const rows = taskRows(
    snapshot,
    (fact) =>
      fact.dispatchedBy?.id === agentId || (fact.record.target.kind === "agent" && fact.record.target.id === agentId),
  );
  return (
    <div className="flex flex-col gap-5">
      <p className="text-title-sm font-semibold break-words">{name}</p>
      <dl className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-label text-muted-foreground">{copy.role}</dt>
          <dd className="min-w-0 text-right text-label">{role}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-label text-muted-foreground">{copy.steps}</dt>
          <dd className="min-w-0 text-right text-label">{stepTitles.join("、") || COLLAB_COPY.inputs.noInput}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-label text-muted-foreground">{copy.squad}</dt>
          <dd className="text-right text-label">{squad?.name ?? copy.noSquad}</dd>
        </div>
      </dl>
      <Section title={COLLAB_COPY.panel.stat.tasks}>
        <List>
          <TaskRows rows={rows} />
        </List>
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
  graph,
  snapshot,
  directory,
  dispatch,
  gatekeeper = null,
}: {
  state: WorkbenchState;
  graph: CollabGraph;
  snapshot: WorkbenchSnapshot;
  directory: WorkbenchDirectory;
  dispatch: (action: WorkbenchAction) => void;
  /** The person a gate waits for, shown on the gate's card. */
  gatekeeper?: Gatekeeper | null;
}) {
  const panel = panelFor(state.selection, state.config, graph);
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
        {panel === "overview" ? <OverviewPanel state={state} graph={graph} snapshot={snapshot} /> : null}
        {panel === "artifact" ? <ArtifactPanel state={state} graph={graph} snapshot={snapshot} /> : null}
        {panel === "task" ? <TaskPanel state={state} snapshot={snapshot} directory={directory} /> : null}
        {panel === "actor" ? <ActorPanel state={state} snapshot={snapshot} directory={directory} /> : null}
        {panel === "step_config" ? (
          <StepConfigPanel state={state} graph={graph} snapshot={snapshot} directory={directory} dispatch={dispatch} />
        ) : null}
        {panel === "gate_form" ? (
          <GateFormPanel
            state={state}
            graph={graph}
            snapshot={snapshot}
            dispatch={dispatch}
            gatekeeper={gatekeeper}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}

export function ChatPanel({
  state,
  comments,
  dispatch,
  layout = "wide",
  heading,
  hint,
  messageActions,
  assistantPicker,
}: {
  state: WorkbenchState;
  comments: readonly ChatMessage[];
  dispatch: (action: WorkbenchAction) => void;
  /** `column` stacks the messages over the composer for a narrow side rail. */
  layout?: "wide" | "column";
  heading?: string;
  hint?: string;
  /** Optional per-message actions rendered under each comment, e.g. adopting it into a document. */
  messageActions?: (message: ChatMessage) => ReactNode;
  /** Optional assistant agent picker rendered above the composer. */
  assistantPicker?: ReactNode;
}) {
  const copy = COLLAB_COPY.chat;
  const title = heading ?? copy.title;
  const hintText = hint ?? copy.hint;
  const bodyId = useId();
  const [open, setOpen] = useState(true);
  const context = chatContext(state.selection, state.config);
  const sending = state.busyKey === "chat";
  const latest = comments.at(-1) ?? null;
  const pending = state.chatPending;
  const tooLong = messageTooLong(state.chatText.trim());
  const status = state.chatStatus;
  return (
    <Card
      className={cn(
        "min-w-0 gap-3 shadow-none",
        layout === "column" && "lg:h-full lg:min-h-0",
      )}
    >
      <CardHeader className="shrink-0 gap-2">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
              <CardTitle className="font-heading text-title-sm">{title}</CardTitle>
              <span className="shrink-0 text-caption text-muted-foreground">{copy.count(comments.length)}</span>
              {latest ? (
                <span className="min-w-0 truncate text-caption text-muted-foreground">
                  {copy.latestLabel}
                  {COLLAB_COPY.separator}
                  {latest.author}
                  {"— "}
                  {latest.text}
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-caption text-muted-foreground">{hintText}</p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => setOpen((value) => !value)}
            className="shrink-0"
          >
            {open ? copy.collapse : copy.expand}
          </Button>
        </div>
      </CardHeader>
      {open ? (
        <CardContent
          id={bodyId}
          className={
            layout === "column"
              ? "flex min-h-0 min-w-0 flex-1 flex-col gap-3"
              : "grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]"
          }
        >
          <div
            className={
              layout === "column"
                ? "flex max-h-72 min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto lg:max-h-none"
                : "flex max-h-72 min-w-0 flex-col gap-3 overflow-y-auto"
            }
          >
            {comments.length === 0 && !pending ? (
              <p className="text-label text-muted-foreground">{copy.empty}</p>
            ) : (
              <>
                {comments.map((message) => (
                  <div key={message.id} className="flex flex-col gap-0.5">
                    <p className="flex items-baseline gap-2 text-caption text-muted-foreground">
                      <span
                        className={cn(
                          "font-medium",
                          message.role === "assistant" ? "text-primary" : "text-foreground",
                        )}
                      >
                        {message.author}
                      </span>
                      {message.at}
                    </p>
                    <p
                      className={cn(
                        "whitespace-pre-wrap break-words text-label",
                        message.role ? undefined : "line-clamp-4",
                        message.role === "assistant" && "rounded-lg border border-border/60 bg-muted/30 px-2.5 py-2",
                      )}
                    >
                      {message.text}
                    </p>
                    {messageActions?.(message)}
                  </div>
                ))}
                {pending ? (
                  <div className="flex flex-col gap-0.5">
                    <p className="flex items-baseline gap-2 text-caption text-muted-foreground">
                      <span className="font-medium text-foreground">{copy.role.user}</span>
                      <span>{copy.pending}</span>
                    </p>
                    <p className="whitespace-pre-wrap break-words text-label">{pending.text}</p>
                  </div>
                ) : null}
              </>
            )}
          </div>
          <div className="flex min-w-0 shrink-0 flex-col gap-2">
            {status ? (
              <p
                role={status.tone === "error" ? "alert" : "status"}
                className={cn("text-caption break-words", status.tone === "error" ? "text-destructive" : "text-muted-foreground")}
              >
                {status.text}
              </p>
            ) : null}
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
            {assistantPicker}
            <Textarea
              aria-label={copy.title}
              value={state.chatText}
              onChange={(event) => dispatch({ type: "set_chat_text", text: event.target.value })}
              onKeyDown={(event) => {
                if (isImeComposing(event)) return;
                if (event.key !== "Enter" || event.shiftKey) return;
                event.preventDefault();
                if (tooLong) return;
                dispatch({ type: "send_chat" });
              }}
              placeholder={copy.placeholder}
              rows={3}
              className="resize-y text-label"
            />
            {tooLong ? (
              <p role="alert" className="text-caption text-destructive">
                {copy.tooLong(MESSAGE_RUNE_LIMIT)}
              </p>
            ) : null}
            <Button
              type="button"
              size="sm"
              className="self-end"
              disabled={state.chatText.trim().length === 0 || state.busyKey !== null || tooLong}
              aria-busy={sending}
              onClick={() => dispatch({ type: "send_chat" })}
            >
              {sending ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" /> : <Send className="size-4" />}
              {sending ? copy.sending : copy.send}
            </Button>
          </div>
        </CardContent>
      ) : null}
    </Card>
  );
}

export function InputsAndPeople({
  config,
  directory,
  brief,
  setupIssues,
  materials,
  uploading,
  onUpload,
}: {
  config: WorkbenchState["config"];
  directory: WorkbenchDirectory;
  brief: { title: string; href: string } | null;
  /** Roles of the default template the workspace could not bind. */
  setupIssues: readonly string[];
  /** Files already uploaded to the root requirement issue. */
  materials: readonly StepMaterial[];
  uploading: boolean;
  onUpload: (files: File[]) => void;
}) {
  const copy = COLLAB_COPY.inputs;
  const fileInput = useRef<HTMLInputElement>(null);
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
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-caption text-muted-foreground">{copy.brief}</p>
              <AppLink
                href={brief.href}
                className="flex items-center gap-2 rounded-md px-1 py-0.5 text-label hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-caption text-primary">
                  {brief.title.slice(0, 1)}
                </span>
                <span className="truncate">{brief.title}</span>
              </AppLink>
            </div>
          ) : null}
          {materials.length > 0 ? (
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-caption text-muted-foreground">
                {copy.uploaded}
                {COLLAB_COPY.separator}
                {materials.length}
              </p>
              <ul className="flex flex-col gap-1.5">
                {materials.map((material) => (
                  <li key={material.id} className="flex min-w-0 items-center">
                    <a
                      href={material.href}
                      target="_blank"
                      rel="noreferrer"
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-0.5 text-label hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{material.title}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {!brief && materials.length === 0 ? (
            <p className="text-label text-muted-foreground">{copy.noInput}</p>
          ) : null}
          <input
            ref={fileInput}
            type="file"
            multiple
            className="hidden"
            aria-label={copy.upload}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              if (files.length === 0) return;
              event.target.value = "";
              onUpload(files);
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="self-start"
            disabled={uploading}
            aria-busy={uploading}
            onClick={() => fileInput.current?.click()}
          >
            {uploading ? (
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <Upload className="size-4" />
            )}
            {uploading ? copy.uploading : copy.upload}
          </Button>
          <p className="text-caption text-muted-foreground">{copy.uploadHint}</p>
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
        {setupIssues.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-caption text-muted-foreground">{copy.setup}</p>
            <List>
              {setupIssues.map((issue) => (
                <li key={issue} className="text-caption break-words text-muted-foreground">
                  {issue}
                </li>
              ))}
            </List>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
