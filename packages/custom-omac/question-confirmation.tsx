"use client";

import { CheckCircle2, MessageCircleQuestion, Plus, Trash2 } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import type { GlossaryConflict, OpenQuestion } from "./model";
import { OMAC_COPY } from "./copy";

interface QuestionConfirmationProps {
  openQuestions: OpenQuestion[];
  conflicts: GlossaryConflict[];
  disabled?: boolean;
  onChange: (next: { openQuestions: OpenQuestion[]; conflicts: GlossaryConflict[] }) => void;
}

function nextScopedSequence(items: Array<{ id: string }>, prefix: string): number {
  const pattern = new RegExp(`^${prefix}([0-9]+)$`);
  const largest = items.reduce((max, item) => {
    const match = pattern.exec(item.id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return largest + 1;
}

export function QuestionConfirmation({
  openQuestions,
  conflicts,
  disabled = false,
  onChange,
}: QuestionConfirmationProps) {
  const blockingQuestions = openQuestions.filter((question) => question.blocking).length;
  const blockingConflicts = conflicts.filter(
    (conflict) => conflict.blocking && !conflict.resolution.trim(),
  ).length;
  const blockingCount = blockingQuestions + blockingConflicts;

  const updateQuestion = (id: string, patch: Partial<OpenQuestion>) => {
    onChange({
      openQuestions: openQuestions.map((question) =>
        question.id === id ? { ...question, ...patch } : question,
      ),
      conflicts,
    });
  };

  const addQuestion = () => {
    const question: OpenQuestion = {
      id: `Q-${nextScopedSequence(openQuestions, "Q-")}`,
      question: "待确认问题",
      blocking: true,
      assumption: "",
      owner: "",
    };
    onChange({ openQuestions: [...openQuestions, question], conflicts });
  };

  const removeQuestion = (id: string) => {
    onChange({
      openQuestions: openQuestions.filter((question) => question.id !== id),
      conflicts,
    });
  };

  const updateConflict = (id: string, patch: Partial<GlossaryConflict>) => {
    onChange({
      openQuestions,
      conflicts: conflicts.map((conflict) =>
        conflict.id === id ? { ...conflict, ...patch } : conflict,
      ),
    });
  };

  const addConflict = () => {
    const conflict: GlossaryConflict = {
      id: `C-${nextScopedSequence(conflicts, "C-")}`,
      term: "术语",
      conflict: "待确认的冲突",
      blocking: true,
      resolution: "",
    };
    onChange({ openQuestions, conflicts: [...conflicts, conflict] });
  };

  const removeConflict = (id: string) => {
    onChange({
      openQuestions,
      conflicts: conflicts.filter((conflict) => conflict.id !== id),
    });
  };

  if (openQuestions.length === 0 && conflicts.length === 0) {
    return (
      <section
        aria-label={OMAC_COPY.confirmationTitle}
        className="mr-6 flex flex-wrap items-center gap-2 rounded-xl border border-dashed p-3 text-label text-muted-foreground"
      >
        <MessageCircleQuestion className="size-4 shrink-0" aria-hidden="true" />
        <span className="flex-1">{OMAC_COPY.confirmationEmpty}</span>
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={addQuestion}>
          <Plus aria-hidden="true" />
          {OMAC_COPY.addOpenQuestion}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={addConflict}>
          <Plus aria-hidden="true" />
          {OMAC_COPY.addConflict}
        </Button>
      </section>
    );
  }

  return (
    <section
      aria-label={OMAC_COPY.confirmationTitle}
      className="mr-6 grid gap-3 rounded-xl border border-primary/30 bg-card p-3 shadow-sm"
    >
      <div className="flex items-start gap-2">
        <MessageCircleQuestion className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3 className="text-label font-semibold">{OMAC_COPY.confirmationTitle}</h3>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {blockingCount > 0
              ? OMAC_COPY.confirmationBlockingHint(blockingCount)
              : OMAC_COPY.confirmationResolvedHint}
          </p>
        </div>
        {blockingCount > 0 ? (
          <Badge variant="destructive">{OMAC_COPY.confirmationBlockingBadge(blockingCount)}</Badge>
        ) : (
          <Badge variant="secondary" className="gap-1">
            <CheckCircle2 aria-hidden="true" />
            {OMAC_COPY.confirmationReadyBadge}
          </Badge>
        )}
      </div>

      <section aria-label={OMAC_COPY.openQuestionsTitle} className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="flex-1 text-label font-semibold">{OMAC_COPY.openQuestionsTitle}</h4>
          <Badge variant="outline">{OMAC_COPY.openQuestionCount(openQuestions.length)}</Badge>
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={addQuestion}>
            <Plus aria-hidden="true" />
            {OMAC_COPY.addOpenQuestion}
          </Button>
        </div>
        {openQuestions.length === 0 ? (
          <p className="text-caption text-muted-foreground">{OMAC_COPY.openQuestionsEmpty}</p>
        ) : (
          <ul className="grid gap-2">
            {openQuestions.map((question) => (
              <li key={question.id}>
                <article
                  aria-label={OMAC_COPY.openQuestionItem(question.id)}
                  className={question.blocking
                    ? "rounded-lg border border-destructive/30 bg-destructive/5 p-3"
                    : "rounded-lg border bg-background p-3"}
                >
                  <div className="mb-2 flex items-center gap-2">
                    <Badge variant="outline">{question.id}</Badge>
                    <span className="flex items-center gap-1.5 text-label">
                      <Checkbox
                        aria-label={OMAC_COPY.openQuestionBlocking(question.id)}
                        checked={question.blocking}
                        disabled={disabled}
                        onCheckedChange={(checked) =>
                          updateQuestion(question.id, { blocking: checked === true })}
                      />
                      <span>
                        {question.blocking
                          ? OMAC_COPY.openQuestionBlockingLabel
                          : OMAC_COPY.openQuestionNonBlockingLabel}
                      </span>
                    </span>
                    <span className="flex-1" />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={OMAC_COPY.removeOpenQuestion(question.id)}
                      disabled={disabled}
                      onClick={() => removeQuestion(question.id)}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </div>
                  <label className="grid gap-1.5 text-label font-medium">
                    <span>{OMAC_COPY.openQuestionText(question.id)}</span>
                    <Input
                      aria-label={OMAC_COPY.openQuestionText(question.id)}
                      value={question.question}
                      disabled={disabled}
                      onChange={(event) =>
                        updateQuestion(question.id, { question: event.target.value })}
                    />
                  </label>
                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    <label className="grid gap-1.5 text-label font-medium">
                      <span>{OMAC_COPY.openQuestionAssumption(question.id)}</span>
                      <Input
                        aria-label={OMAC_COPY.openQuestionAssumption(question.id)}
                        value={question.assumption}
                        placeholder={OMAC_COPY.openQuestionAssumptionPlaceholder}
                        disabled={disabled}
                        onChange={(event) =>
                          updateQuestion(question.id, { assumption: event.target.value })}
                      />
                    </label>
                    <label className="grid gap-1.5 text-label font-medium">
                      <span>{OMAC_COPY.openQuestionOwner(question.id)}</span>
                      <Input
                        aria-label={OMAC_COPY.openQuestionOwner(question.id)}
                        value={question.owner}
                        placeholder={OMAC_COPY.openQuestionOwnerPlaceholder}
                        disabled={disabled}
                        onChange={(event) =>
                          updateQuestion(question.id, { owner: event.target.value })}
                      />
                    </label>
                  </div>
                  {question.blocking ? (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-caption text-muted-foreground">
                        {OMAC_COPY.openQuestionResolveHint}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={disabled || !question.assumption.trim()}
                        aria-label={OMAC_COPY.resolveQuestion(question.id)}
                        onClick={() => updateQuestion(question.id, { blocking: false })}
                      >
                        <CheckCircle2 aria-hidden="true" />
                        {OMAC_COPY.resolveQuestionLabel}
                      </Button>
                    </div>
                  ) : null}
                </article>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={OMAC_COPY.conflictsTitle} className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="flex-1 text-label font-semibold">{OMAC_COPY.conflictsTitle}</h4>
          <Badge variant="outline">{OMAC_COPY.conflictCount(conflicts.length)}</Badge>
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={addConflict}>
            <Plus aria-hidden="true" />
            {OMAC_COPY.addConflict}
          </Button>
        </div>
        {conflicts.length === 0 ? (
          <p className="text-caption text-muted-foreground">{OMAC_COPY.conflictsEmpty}</p>
        ) : (
          <ul className="grid gap-2">
            {conflicts.map((conflict) => {
              const unresolved = conflict.blocking && !conflict.resolution.trim();
              return (
                <li key={conflict.id}>
                  <article
                    aria-label={OMAC_COPY.conflictItem(conflict.id)}
                    className={unresolved
                      ? "rounded-lg border border-destructive/30 bg-destructive/5 p-3"
                      : "rounded-lg border bg-background p-3"}
                  >
                    <div className="mb-2 flex items-center gap-2">
                      <Badge variant="outline">{conflict.id}</Badge>
                      <span className="flex items-center gap-1.5 text-label">
                        <Checkbox
                          aria-label={OMAC_COPY.conflictBlocking(conflict.id)}
                          checked={conflict.blocking}
                          disabled={disabled}
                          onCheckedChange={(checked) =>
                            updateConflict(conflict.id, { blocking: checked === true })}
                        />
                        <span>
                          {conflict.blocking
                            ? OMAC_COPY.conflictBlockingLabel
                            : OMAC_COPY.conflictNonBlockingLabel}
                        </span>
                      </span>
                      <span className="flex-1" />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={OMAC_COPY.removeConflict(conflict.id)}
                        disabled={disabled}
                        onClick={() => removeConflict(conflict.id)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                    <div className="grid gap-3 md:grid-cols-2">
                      <label className="grid gap-1.5 text-label font-medium">
                        <span>{OMAC_COPY.conflictTerm(conflict.id)}</span>
                        <Input
                          aria-label={OMAC_COPY.conflictTerm(conflict.id)}
                          value={conflict.term}
                          disabled={disabled}
                          onChange={(event) =>
                            updateConflict(conflict.id, { term: event.target.value })}
                        />
                      </label>
                      <label className="grid gap-1.5 text-label font-medium">
                        <span>{OMAC_COPY.conflictDescription(conflict.id)}</span>
                        <Input
                          aria-label={OMAC_COPY.conflictDescription(conflict.id)}
                          value={conflict.conflict}
                          disabled={disabled}
                          onChange={(event) =>
                            updateConflict(conflict.id, { conflict: event.target.value })}
                        />
                      </label>
                    </div>
                    <label className="mt-3 grid gap-1.5 text-label font-medium">
                      <span>{OMAC_COPY.conflictResolution(conflict.id)}</span>
                      <Textarea
                        aria-label={OMAC_COPY.conflictResolution(conflict.id)}
                        value={conflict.resolution}
                        placeholder={OMAC_COPY.conflictResolutionPlaceholder}
                        disabled={disabled}
                        className="min-h-16 resize-y"
                        onChange={(event) =>
                          updateConflict(conflict.id, { resolution: event.target.value })}
                      />
                    </label>
                  </article>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </section>
  );
}
