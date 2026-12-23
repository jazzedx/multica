"use client";

import { useRef, type ReactNode } from "react";
import { ArrowRight, FileText, Info, Loader2, Upload } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { AppLink } from "@multica/views/navigation";
import { COLLAB_COPY } from "./copy";
import { GateFormPanel, type ChatMessage } from "./panels";
import { ChatPanel } from "./side-panel";
import type { CollabGraph } from "./contract";
import type { Gatekeeper } from "./materials";
import type { ResearchBrief } from "./research-brief";
import type { WorkbenchAction, WorkbenchState } from "./workbench-state";
import type { StepMaterial, WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";

const MATERIAL_TYPE = COLLAB_COPY.research.materialTypes;

/** Which reader-friendly kind a material file is, from its extension. */
function materialType(title: string): string {
  const ext = title.split(".").pop()?.toLowerCase() ?? "";
  if (["mp3", "wav", "m4a", "aac", "ogg"].includes(ext)) return MATERIAL_TYPE.audio;
  if (["png", "jpg", "jpeg", "webp", "gif", "bmp"].includes(ext)) return MATERIAL_TYPE.image;
  if (["xlsx", "xls", "csv"].includes(ext)) return MATERIAL_TYPE.table;
  if (["md", "txt", "doc", "docx", "pdf", "rtf"].includes(ext)) return MATERIAL_TYPE.doc;
  return MATERIAL_TYPE.other;
}

function MaterialsHub({
  state,
  directory,
  brief,
  materials,
  uploading,
  onUpload,
  setupIssues,
}: {
  state: WorkbenchState;
  directory: WorkbenchDirectory;
  brief: { title: string; href: string } | null;
  materials: readonly StepMaterial[];
  uploading: boolean;
  onUpload: (files: File[]) => void;
  setupIssues: readonly string[];
}) {
  const copy = COLLAB_COPY.research;
  const inputs = COLLAB_COPY.inputs;
  const fileInput = useRef<HTMLInputElement>(null);
  const stepsOf = (personId: string) =>
    state.config.steps
      .filter((step) => step.handler?.kind === "member" && step.handler.id === personId)
      .map((step) => step.title)
      .join("、");
  const staffed = directory.members.filter((person) => stepsOf(person.id));

  return (
    <Card className="min-w-0 gap-3 shadow-none">
      <CardHeader className="gap-1">
        <CardTitle className="font-heading text-title-sm">{copy.materialsTitle}</CardTitle>
        <p className="text-caption text-muted-foreground">{copy.materialsHint}</p>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <input
          ref={fileInput}
          type="file"
          multiple
          className="hidden"
          aria-label={inputs.upload}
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
          className="w-full"
          disabled={uploading}
          aria-busy={uploading}
          onClick={() => fileInput.current?.click()}
        >
          {uploading ? (
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
          ) : (
            <Upload className="size-4" />
          )}
          {uploading ? inputs.uploading : inputs.upload}
        </Button>

        {materials.length > 0 ? (
          <ul className="flex flex-col gap-2" aria-label={inputs.uploaded}>
            {materials.map((material) => (
              <li key={material.id} className="flex min-w-0 items-start gap-2">
                <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <a
                  href={material.href}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 flex-1 rounded-md text-label hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span className="block break-words">{material.title}</span>
                  <span className="text-caption text-muted-foreground">{materialType(material.title)}</span>
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-4 text-caption text-muted-foreground">
            {inputs.noInput}
          </p>
        )}

        {brief ? (
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-caption text-muted-foreground">{inputs.brief}</p>
            <AppLink
              href={brief.href}
              className="flex items-center gap-2 rounded-md px-0.5 py-0.5 text-label hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-caption text-primary">
                {brief.title.slice(0, 1)}
              </span>
              <span className="truncate">{brief.title}</span>
            </AppLink>
          </div>
        ) : null}

        {staffed.length > 0 ? (
          <div className="flex min-w-0 flex-col gap-1.5">
            <p className="text-caption text-muted-foreground">{copy.peopleTitle}</p>
            <ul className="flex flex-col gap-1.5">
              {staffed.map((person) => (
                <li key={person.id} className="flex items-center gap-2">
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
          </div>
        ) : null}

        {setupIssues.length > 0 ? (
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-caption text-muted-foreground">{inputs.setup}</p>
            <ul className="flex flex-col gap-1">
              {setupIssues.map((issue) => (
                <li key={issue} className="break-words text-caption text-muted-foreground">
                  {issue}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="flex flex-col gap-1 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
          <span>{copy.uploadedSummary(materials.length)}</span>
          <span>{brief ? copy.briefReady : copy.briefMissing}</span>
          <p className="text-caption text-muted-foreground">{inputs.uploadHint}</p>
        </div>
      </CardContent>
    </Card>
  );
}

function ModuleHeader({ title, hint, count }: { title: string; hint: string; count?: string }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="font-heading text-title-sm font-semibold">{title}</h3>
        <p className="mt-0.5 text-caption text-muted-foreground">{hint}</p>
      </div>
      {count ? <span className="shrink-0 text-caption text-muted-foreground">{count}</span> : null}
    </div>
  );
}

function EmptyHint({ children }: { children: string }) {
  return (
    <p className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-4 text-caption text-muted-foreground">
      {children}
    </p>
  );
}

function PainPointSection({ research }: { research: ResearchBrief }) {
  const copy = COLLAB_COPY.research;
  return (
    <section aria-label={copy.painTitle} className="flex flex-col gap-3">
      <ModuleHeader title={copy.painTitle} hint={copy.painHint} count={copy.countBadge(research.painPoints.length)} />
      {research.painPoints.length === 0 ? (
        <EmptyHint>{copy.painEmpty}</EmptyHint>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {research.painPoints.map((point, index) => (
            <li key={point.id} className="flex min-w-0 flex-col gap-2 rounded-xl border border-border/60 bg-background p-3.5">
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 break-words text-label font-medium">
                  <span className="mr-1 text-muted-foreground">{copy.painLabel(index)}</span>
                  {point.title}
                </p>
                <span className="shrink-0 rounded-md border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-caption font-medium text-destructive">
                  {point.priority}
                </span>
              </div>
              {point.impacts.length > 0 ? (
                <ul className="flex flex-wrap gap-1.5">
                  {point.impacts.map((impact) => (
                    <li key={impact} className="rounded-md bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">
                      {impact}
                    </li>
                  ))}
                </ul>
              ) : null}
              {point.source ? (
                <p className="break-words text-caption text-muted-foreground">
                  {copy.sourceLabel}
                  {COLLAB_COPY.separator}
                  {point.source}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function FlowSection({ research }: { research: ResearchBrief }) {
  const copy = COLLAB_COPY.research;
  return (
    <section aria-label={copy.flowTitle} className="flex flex-col gap-3">
      <ModuleHeader title={copy.flowTitle} hint={copy.flowHint} />
      {research.flowNodes.length === 0 ? (
        <EmptyHint>{copy.flowEmpty}</EmptyHint>
      ) : (
        <ol className="flex flex-wrap items-center gap-2" aria-label={copy.flowTitle}>
          {research.flowNodes.map((node, index) => (
            <li key={node.id} className="flex items-center gap-2">
              <span className="rounded-lg border border-border/60 bg-background px-3 py-1.5 text-label">{node.label}</span>
              {index < research.flowNodes.length - 1 ? (
                <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function QuestionSection({ research }: { research: ResearchBrief }) {
  const copy = COLLAB_COPY.research;
  return (
    <section aria-label={copy.questionsTitle} className="flex flex-col gap-3">
      <ModuleHeader
        title={copy.questionsTitle}
        hint={copy.questionsHint}
        count={copy.countBadge(research.questions.length)}
      />
      {research.questions.length === 0 ? (
        <EmptyHint>{copy.questionsEmpty}</EmptyHint>
      ) : (
        <ol className="flex flex-col gap-2.5">
          {research.questions.map((question) => (
            <li key={question.id} className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-border/60 bg-background p-3.5">
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 break-words text-label">
                  <span className="mr-1.5 font-mono text-caption text-muted-foreground">{question.id}.</span>
                  {question.text}
                </p>
                <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">
                  {question.blocking ? copy.blocking : copy.nonBlocking}
                </span>
              </div>
              {question.suggestion ? (
                <p className="flex items-start gap-1.5 break-words text-caption text-muted-foreground">
                  <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0">
                    {copy.suggestionLabel}
                    {COLLAB_COPY.separator}
                    {question.suggestion}
                  </span>
                </p>
              ) : null}
              {question.source ? (
                <p className="break-words text-caption text-muted-foreground">
                  {copy.sourceLabel}
                  {COLLAB_COPY.separator}
                  {question.source}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * The discovery station's workspace: materials on the left, the distilled
 * research brief in the middle and the questioning assistant on the right.
 * The top action bar and station chain stay outside this component, so
 * approving or returning the gate keeps one home.
 */
export function ResearchWorkspace({
  state,
  graph,
  snapshot,
  directory,
  comments,
  dispatch,
  brief,
  materials,
  uploading,
  onUpload,
  setupIssues,
  gatekeeper,
  research,
  assistantPicker,
}: {
  state: WorkbenchState;
  graph: CollabGraph;
  snapshot: WorkbenchSnapshot;
  directory: WorkbenchDirectory;
  comments: readonly ChatMessage[];
  dispatch: (action: WorkbenchAction) => void;
  brief: { title: string; href: string } | null;
  materials: readonly StepMaterial[];
  uploading: boolean;
  onUpload: (files: File[]) => void;
  setupIssues: readonly string[];
  gatekeeper: Gatekeeper | null;
  research: ResearchBrief;
  /** Optional assistant agent picker shown above the questioning composer. */
  assistantPicker?: ReactNode;
}) {
  const copy = COLLAB_COPY.research;
  const selectedId = state.selection?.kind === "step" ? state.selection.id : "";
  const hasGate = state.config.gates.some((gate) => gate.afterStep === selectedId);

  return (
    <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 content-start gap-4 overflow-y-auto lg:grid-cols-[280px_minmax(0,1fr)_340px] lg:grid-rows-[minmax(0,1fr)] lg:content-stretch lg:overflow-hidden">
      <aside
        className="flex min-w-0 flex-col gap-4 lg:min-h-0 lg:overflow-y-auto"
        aria-label={copy.materialsRegion}
      >
        <MaterialsHub
          state={state}
          directory={directory}
          brief={brief}
          materials={materials}
          uploading={uploading}
          onUpload={onUpload}
          setupIssues={setupIssues}
        />
      </aside>

      <section
        className="flex min-w-0 flex-col gap-4 lg:min-h-0 lg:overflow-y-auto"
        aria-label={copy.insightsRegion}
      >
        <Card className="min-w-0 gap-4 shadow-none">
          <CardHeader className="gap-1">
            <CardTitle className="font-heading text-title-sm">{copy.insightsTitle}</CardTitle>
            <p className="text-caption text-muted-foreground">{copy.insightsHint}</p>
          </CardHeader>
          <CardContent className="flex min-w-0 flex-col gap-6">
            <PainPointSection research={research} />
            <FlowSection research={research} />
            <QuestionSection research={research} />
          </CardContent>
        </Card>

        {hasGate ? (
          <Card className="min-w-0 gap-4 shadow-none">
            <CardHeader>
              <CardTitle className="font-heading text-title-sm">{COLLAB_COPY.panel.gate.title}</CardTitle>
            </CardHeader>
            <CardContent>
              <GateFormPanel
                state={state}
                graph={graph}
                snapshot={snapshot}
                dispatch={dispatch}
                gatekeeper={gatekeeper}
              />
            </CardContent>
          </Card>
        ) : null}
      </section>

      <aside
        className="flex min-w-0 flex-col gap-4 lg:min-h-0 lg:overflow-hidden"
        aria-label={copy.assistantRegion}
      >
        <ChatPanel
          state={state}
          comments={comments}
          dispatch={dispatch}
          layout="column"
          heading={copy.assistantTitle}
          hint={copy.assistantHint}
          assistantPicker={assistantPicker}
        />
      </aside>
    </div>
  );
}
