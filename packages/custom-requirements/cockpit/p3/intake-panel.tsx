"use client";

import { useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { clarifyIntakeDraft, generateIntakeDraft, requestChannelRoute } from "./api";
import { P3_COPY } from "./copy";
import {
  degradedStatus,
  pendingDraftFields,
  type AIStatusView,
  type DraftFieldView,
  type IntakeDraftView,
} from "./model";

export interface IntakePanelProps {
  wsId?: string;
  projectId?: string;
  projects?: { id: string; title: string }[];
  source?: string;
  materials?: string[];
  onDraftChange?: (draft: IntakeDraftView) => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function DraftFieldLine({ label, field }: { label: string; field: DraftFieldView }) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-1.5 text-caption">
      <span className="shrink-0 font-medium text-muted-foreground">{label}</span>
      <span className={field.pending ? "text-warning" : "min-w-0 break-words text-foreground"}>
        {field.value}
      </span>
    </div>
  );
}

/**
 * MULT-150 P3 unified AI entry: natural language -> structured L0 + Story
 * draft, auto channel/project/labels, explicit pending markers and one-click
 * clarification. Degraded AI never shows a fabricated draft.
 */
export function IntakePanel({
  wsId,
  projectId,
  projects = [],
  source,
  materials = [],
  onDraftChange,
}: IntakePanelProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [clarifyingField, setClarifyingField] = useState<string | null>(null);
  const [status, setStatus] = useState<AIStatusView | null>(null);
  const [draft, setDraft] = useState<IntakeDraftView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});

  const generate = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await generateIntakeDraft({
        text: text.trim(),
        ...(projectId ? { projectId } : {}),
        ...(projects.length ? { projects } : {}),
        ...(source ? { source } : {}),
        ...(materials.length ? { materials } : {}),
      });
      setStatus(result.status);
      setDraft(result.draft);
      if (result.draft) onDraftChange?.(result.draft);
    } catch (caught) {
      setStatus(degradedStatus(P3_COPY.errorPrefix + errorMessage(caught)));
      setDraft(null);
      setError(P3_COPY.errorPrefix + errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  const clarify = async (field: string) => {
    if (!draft) return;
    const value = (answers[field] ?? "").trim();
    if (!value) return;
    setClarifyingField(field);
    setError(null);
    setNotice(null);
    try {
      const result = await clarifyIntakeDraft({ draft, field, value });
      setStatus(result.status);
      if (result.draft) {
        setDraft(result.draft);
        onDraftChange?.(result.draft);
      }
      if (result.problems.length > 0) {
        setError(result.problems.join("；"));
      } else {
        setNotice(result.markdown);
        setAnswers((current) => ({ ...current, [field]: "" }));
      }
    } catch (caught) {
      setError(P3_COPY.errorPrefix + errorMessage(caught));
    } finally {
      setClarifyingField(null);
    }
  };

  const overrideChannel = async (channel: "standard" | "lightweight") => {
    const decision = draft?.channelDecision;
    if (!decision || decision.overridden) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await requestChannelRoute({
        text: text.trim(),
        override: channel,
        actor: "人工",
      });
      if (!next.available || !next.channel) {
        setStatus(degradedStatus(next.reason || P3_COPY.intakeDegradedHint));
        return;
      }
      if (draft) {
        const updated: IntakeDraftView = {
          ...draft,
          channel: next.channel,
          channelDecision: next,
        };
        setDraft(updated);
        onDraftChange?.(updated);
        setNotice(P3_COPY.intakeOverrideDone);
      }
    } catch (caught) {
      setError(P3_COPY.errorPrefix + errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  const pendingFields = draft ? pendingDraftFields(draft) : [];

  return (
    <section
      aria-label={P3_COPY.intakeTitle}
      data-intake-panel
      data-ws={wsId ?? ""}
      className="grid gap-2 rounded-xl border bg-card p-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-label font-semibold">{P3_COPY.intakeTitle}</h4>
          <p className="mt-0.5 text-caption text-muted-foreground">{P3_COPY.intakeHint}</p>
        </div>
        <Button type="button" size="sm" onClick={() => void generate()} disabled={busy || !text.trim()}>
          {busy ? P3_COPY.intakeGenerating : P3_COPY.intakeGenerate}
        </Button>
      </div>

      <label className="grid gap-1 text-caption">
        <span className="font-medium text-muted-foreground">{P3_COPY.intakeInputLabel}</span>
        <Textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={P3_COPY.intakePlaceholder}
          rows={4}
        />
      </label>

      {status?.degraded ? (
        <div
          role="status"
          data-intake-degraded
          className="grid gap-1 rounded-lg border border-warning/40 bg-warning/5 p-2.5 text-caption"
        >
          <p className="font-medium text-foreground">{P3_COPY.intakeDegradedTitle}</p>
          <p className="text-muted-foreground">{status.reason || P3_COPY.intakeDegradedHint}</p>
          <p className="text-muted-foreground">{P3_COPY.intakeDegradedHint}</p>
          <div>
            <Button type="button" size="xs" variant="outline" onClick={() => void generate()}>
              {P3_COPY.intakeRetry}
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p role="status" className="rounded-lg border border-destructive/40 bg-destructive/5 p-2 text-caption">
          {error}
        </p>
      ) : null}

      {draft ? (
        <div className="grid gap-2" data-intake-draft>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline">
              {draft.channel === "lightweight" ? P3_COPY.intakeChannelLightweight : P3_COPY.intakeChannelStandard}
            </Badge>
            <span className="text-caption text-muted-foreground">{P3_COPY.intakeChannel}</span>
            <span className="text-caption text-foreground">
              {draft.channelDecision.reasons.join("；")}
            </span>
            {draft.channelDecision.suggestedChannel === "lightweight" && !draft.channelDecision.overridden ? (
              <>
                <span className="text-caption text-muted-foreground">{P3_COPY.intakeSuggestLight}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void overrideChannel("lightweight")}
                  disabled={busy}
                >
                  {P3_COPY.intakeOverrideToLight}
                </Button>
              </>
            ) : null}
            {!draft.channelDecision.overridden ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => void overrideChannel(draft.channel === "lightweight" ? "standard" : "lightweight")}
                disabled={busy}
              >
                {draft.channel === "lightweight" ? P3_COPY.intakeOverrideToStandard : P3_COPY.intakeOverrideToLight}
              </Button>
            ) : null}
          </div>

          <div className="grid gap-1 text-caption sm:grid-cols-2">
            <p>
              <span className="font-medium text-muted-foreground">{P3_COPY.intakeProject}</span>
              {"："}
              <span className={draft.projectPending ? "text-warning" : "text-foreground"}>
                {draft.projectTitle || draft.projectId}
              </span>
            </p>
            <p>
              <span className="font-medium text-muted-foreground">{P3_COPY.intakeLabels}</span>
              {"："}
              <span className="text-foreground">{draft.labels.join("、")}</span>
            </p>
            <p>
              <span className="font-medium text-muted-foreground">{P3_COPY.intakeSource}</span>
              {"："}
              <span className={draft.source === "待确认" ? "text-warning" : "text-foreground"}>{draft.source}</span>
            </p>
          </div>

          <section aria-label={P3_COPY.intakeL0Title} className="grid gap-1 rounded-lg border bg-background p-2.5">
            <h5 className="text-label font-semibold">{P3_COPY.intakeL0Title}</h5>
            <DraftFieldLine label={P3_COPY.intakeFieldTitle} field={draft.l0.title} />
            <DraftFieldLine label={P3_COPY.intakeFieldGoal} field={draft.l0.goal} />
            <DraftFieldLine label={P3_COPY.intakeFieldScope} field={draft.l0.scope} />
            <DraftFieldLine label={P3_COPY.intakeFieldExclusions} field={draft.l0.exclusions} />
            <DraftFieldLine label={P3_COPY.intakeFieldSuccess} field={draft.l0.successMetrics} />
            <DraftFieldLine label={P3_COPY.intakeFieldProvenance} field={draft.l0.provenance} />
            <div className="grid gap-0.5">
              <span className="text-caption font-medium text-muted-foreground">{P3_COPY.intakeFieldNFR}</span>
              {draft.l0.nfrs.map((nfr) => (
                <div key={nfr.name} className="flex gap-1.5 text-caption">
                  <span className="text-muted-foreground">{nfr.name}</span>
                  <span className={nfr.pending ? "text-warning" : "text-foreground"}>{nfr.value}</span>
                </div>
              ))}
            </div>
          </section>

          <section aria-label={P3_COPY.intakeStoryTitle} className="grid gap-1 rounded-lg border bg-background p-2.5">
            <h5 className="text-label font-semibold">{P3_COPY.intakeStoryTitle}</h5>
            <DraftFieldLine label={P3_COPY.intakeFieldTitle} field={draft.story.title} />
            <span className="text-caption font-medium text-muted-foreground">{P3_COPY.intakeFieldGWT}</span>
            {draft.story.acceptance.map((gwt) => (
              <div key={gwt.id} className="grid gap-0.5 text-caption">
                <span className="font-mono text-muted-foreground">{gwt.id}</span>
                <DraftFieldLine label="Given" field={gwt.given} />
                <DraftFieldLine label="When" field={gwt.when} />
                <DraftFieldLine label="Then" field={gwt.then} />
              </div>
            ))}
            <span className="text-caption font-medium text-muted-foreground">{P3_COPY.intakeFieldStates}</span>
            {draft.story.keyStates.map((state) => (
              <div key={state.name} className="flex gap-1.5 text-caption">
                <span className="text-muted-foreground">{state.name}</span>
                <span className={state.pending ? "text-warning" : "text-foreground"}>{state.value}</span>
              </div>
            ))}
          </section>

          <section aria-label={P3_COPY.intakePendingTitle} className="grid gap-1">
            <h5 className="text-label font-semibold">{P3_COPY.intakePendingTitle}</h5>
            {pendingFields.length === 0 ? (
              <p className="text-caption text-muted-foreground">{P3_COPY.intakePendingEmpty}</p>
            ) : (
              pendingFields.map((pending) => (
                <div key={pending.field} className="grid gap-1 sm:grid-cols-[minmax(0,1fr)_auto]">
                  <span className="text-caption text-muted-foreground">{pending.label}</span>
                  <input
                    aria-label={pending.label}
                    value={answers[pending.field] ?? ""}
                    onChange={(event) =>
                      setAnswers((current) => ({ ...current, [pending.field]: event.target.value }))
                    }
                    placeholder={P3_COPY.intakeClarifyPlaceholder}
                    className="min-w-0 rounded-md border bg-background px-2 py-1 text-caption focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                  />
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={clarifyingField === pending.field || !(answers[pending.field] ?? "").trim()}
                    onClick={() => void clarify(pending.field)}
                  >
                    {clarifyingField === pending.field ? P3_COPY.intakeClarifying : P3_COPY.intakeClarifyAction}
                  </Button>
                </div>
              ))
            )}
          </section>
        </div>
      ) : null}

      {notice ? (
        <p role="status" className="rounded-lg border bg-muted/30 p-2 text-caption">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
