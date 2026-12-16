"use client";

import { useState } from "react";
import { Plus, Trash2 } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import {
  addTaskDependency,
  createEmptyTask,
  roleSchema,
  type BlueprintTask,
  type GlossaryConflict,
  type OpenQuestion,
  type TaskRole,
  type WishBlueprint,
} from "./model";
import { BlueprintDag } from "./blueprint-dag";
import { OMAC_COPY } from "./copy";

interface BlueprintEditorProps {
  blueprint: WishBlueprint;
  disabled?: boolean;
  onChange: (blueprint: WishBlueprint) => void;
}

function dependencyText(deps: string[]): string {
  return deps.join(", ");
}

function parseDependencyText(value: string): string[] {
  return value.split(/[,，\s]+/).map((item) => item.trim()).filter(Boolean);
}

function nextTaskSequence(tasks: BlueprintTask[]): number {
  const largest = tasks.reduce((max, task) => {
    const sequence = Number(task.id.slice(5));
    return Number.isFinite(sequence) ? Math.max(max, sequence) : max;
  }, 0);
  return largest + 1;
}

function nextScopedSequence(items: Array<{ id: string }>, prefix: string): number {
  const pattern = new RegExp(`^${prefix}([0-9]+)$`);
  const largest = items.reduce((max, item) => {
    const match = pattern.exec(item.id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return largest + 1;
}

export function BlueprintEditor({ blueprint, disabled = false, onChange }: BlueprintEditorProps) {
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(
    () => blueprint.tasks[0]?.id ?? null,
  );
  const selectedTask = blueprint.tasks.find((task) => task.id === selectedTaskId)
    ?? blueprint.tasks[0];
  const [connectError, setConnectError] = useState<string | null>(null);

  const connectTasks = (taskId: string, depId: string) => {
    const nextTasks = addTaskDependency(blueprint.tasks, taskId, depId);
    if (!nextTasks) {
      setConnectError(OMAC_COPY.connectFailed);
      return;
    }
    setConnectError(null);
    setSelectedTaskId(taskId);
    onChange({ ...blueprint, tasks: nextTasks });
  };

  const updateTask = (id: string, patch: Partial<BlueprintTask>) => {
    onChange({
      ...blueprint,
      tasks: blueprint.tasks.map((task) => task.id === id ? { ...task, ...patch } : task),
    });
  };

  const addTask = () => {
    const task = createEmptyTask(nextTaskSequence(blueprint.tasks));
    onChange({ ...blueprint, tasks: [...blueprint.tasks, task] });
    setSelectedTaskId(task.id);
  };

  const updateQuestion = (id: string, patch: Partial<OpenQuestion>) => {
    onChange({
      ...blueprint,
      openQuestions: blueprint.openQuestions.map((question) =>
        question.id === id ? { ...question, ...patch } : question,
      ),
    });
  };

  const addQuestion = () => {
    const question: OpenQuestion = {
      id: `Q-${nextScopedSequence(blueprint.openQuestions, "Q-")}`,
      question: "待确认问题",
      blocking: true,
      assumption: "",
      owner: "",
    };
    onChange({ ...blueprint, openQuestions: [...blueprint.openQuestions, question] });
  };

  const removeQuestion = (id: string) => {
    onChange({
      ...blueprint,
      openQuestions: blueprint.openQuestions.filter((question) => question.id !== id),
    });
  };

  const updateConflict = (id: string, patch: Partial<GlossaryConflict>) => {
    onChange({
      ...blueprint,
      conflicts: blueprint.conflicts.map((conflict) =>
        conflict.id === id ? { ...conflict, ...patch } : conflict,
      ),
    });
  };

  const addConflict = () => {
    const conflict: GlossaryConflict = {
      id: `C-${nextScopedSequence(blueprint.conflicts, "C-")}`,
      term: "术语",
      conflict: "待确认的冲突",
      blocking: true,
      resolution: "",
    };
    onChange({ ...blueprint, conflicts: [...blueprint.conflicts, conflict] });
  };

  const removeConflict = (id: string) => {
    onChange({
      ...blueprint,
      conflicts: blueprint.conflicts.filter((conflict) => conflict.id !== id),
    });
  };

  const removeTask = (id: string) => {
    if (selectedTask?.id === id) {
      const index = blueprint.tasks.findIndex((task) => task.id === id);
      const nextSelection = blueprint.tasks[index + 1] ?? blueprint.tasks[index - 1];
      setSelectedTaskId(nextSelection && nextSelection.id !== id ? nextSelection.id : null);
    }
    onChange({
      ...blueprint,
      tasks: blueprint.tasks
        .filter((task) => task.id !== id)
        .map((task) => task.deps.includes(id)
          ? { ...task, deps: task.deps.filter((dep) => dep !== id) }
          : task),
    });
  };

  return (
    <section aria-label={OMAC_COPY.blueprintTitle} className="flex min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-title-sm font-semibold">{OMAC_COPY.blueprintTitle}</h2>
        <Badge variant="outline">{OMAC_COPY.blueprintVersion(blueprint.version)}</Badge>
        <Badge variant="secondary">{OMAC_COPY.taskCount(blueprint.tasks.length)}</Badge>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={addTask}
        >
          <Plus aria-hidden="true" />
          {OMAC_COPY.addTask}
        </Button>
      </div>

      <BlueprintDag
        tasks={blueprint.tasks}
        selectedId={selectedTask?.id ?? null}
        onSelect={setSelectedTaskId}
        onConnect={connectTasks}
        disabled={disabled}
      />
      {connectError ? (
        <p role="alert" className="rounded-lg bg-destructive/10 p-2 text-label text-destructive">
          {connectError}
        </p>
      ) : null}

      {selectedTask ? (
        <article
          aria-label={OMAC_COPY.editTask(selectedTask.id)}
          className="rounded-xl border bg-card p-3 shadow-sm"
        >
          <div className="mb-3 flex items-center gap-2">
            <Badge variant="outline">{selectedTask.id}</Badge>
            <span className="flex-1 text-caption text-muted-foreground">{selectedTask.role}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={OMAC_COPY.removeTask(selectedTask.id)}
              disabled={disabled}
              onClick={() => removeTask(selectedTask.id)}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>

          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_180px]">
            <label className="grid gap-1.5 text-label font-medium">
              <span>{OMAC_COPY.taskTitle(selectedTask.id)}</span>
              <Input
                aria-label={OMAC_COPY.taskTitle(selectedTask.id)}
                value={selectedTask.title}
                disabled={disabled}
                onChange={(event) => updateTask(selectedTask.id, { title: event.target.value })}
              />
            </label>
            <label className="grid gap-1.5 text-label font-medium">
              <span>{OMAC_COPY.taskRole(selectedTask.id)}</span>
              <select
                aria-label={OMAC_COPY.taskRole(selectedTask.id)}
                value={selectedTask.role}
                disabled={disabled}
                onChange={(event) => updateTask(selectedTask.id, { role: event.target.value as TaskRole })}
                className="h-8 w-full rounded-input border border-input bg-background px-2.5 text-body outline-none transition-colors focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
              >
                {roleSchema.options.map((role) => <option key={role} value={role}>{role}</option>)}
              </select>
            </label>
          </div>

          <label className="mt-3 grid gap-1.5 text-label font-medium">
            <span>{OMAC_COPY.taskDeps(selectedTask.id)}</span>
            <Input
              aria-label={OMAC_COPY.taskDeps(selectedTask.id)}
              value={dependencyText(selectedTask.deps)}
              disabled={disabled}
              onChange={(event) => updateTask(selectedTask.id, { deps: parseDependencyText(event.target.value) })}
              aria-describedby={`${selectedTask.id}-deps-hint`}
            />
            <span id={`${selectedTask.id}-deps-hint`} className="text-caption font-normal text-muted-foreground">
              {OMAC_COPY.depsHint}
            </span>
          </label>

          <label className="mt-3 grid gap-1.5 text-label font-medium">
            <span>{OMAC_COPY.taskAcceptance(selectedTask.id)}</span>
            <Textarea
              aria-label={OMAC_COPY.taskAcceptance(selectedTask.id)}
              value={selectedTask.acceptance.join("\n")}
              disabled={disabled}
              className="min-h-24 resize-y"
              onChange={(event) => updateTask(selectedTask.id, { acceptance: event.target.value.split("\n") })}
              aria-describedby={`${selectedTask.id}-acceptance-hint`}
            />
            <span id={`${selectedTask.id}-acceptance-hint`} className="text-caption font-normal text-muted-foreground">
              {OMAC_COPY.acceptanceHint}
            </span>
          </label>
        </article>
      ) : (
        <div className="grid min-h-32 place-items-center rounded-xl border border-dashed p-6 text-center text-body text-muted-foreground">
          <p>{OMAC_COPY.emptyTasks}</p>
        </div>
      )}

      <section aria-label={OMAC_COPY.openQuestionsTitle} className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="flex-1 text-label font-semibold">{OMAC_COPY.openQuestionsTitle}</h3>
          <Badge variant="outline">{OMAC_COPY.openQuestionCount(blueprint.openQuestions.length)}</Badge>
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={addQuestion}>
            <Plus aria-hidden="true" />
            {OMAC_COPY.addOpenQuestion}
          </Button>
        </div>
        {blueprint.openQuestions.length === 0 ? null : (
          <ul className="grid gap-2">
            {blueprint.openQuestions.map((question) => (
              <li key={question.id}>
                <article
                  aria-label={OMAC_COPY.openQuestionItem(question.id)}
                  className="rounded-xl border bg-card p-3 shadow-sm"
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
                </article>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={OMAC_COPY.conflictsTitle} className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="flex-1 text-label font-semibold">{OMAC_COPY.conflictsTitle}</h3>
          <Badge variant="outline">{OMAC_COPY.conflictCount(blueprint.conflicts.length)}</Badge>
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={addConflict}>
            <Plus aria-hidden="true" />
            {OMAC_COPY.addConflict}
          </Button>
        </div>
        {blueprint.conflicts.length === 0 ? null : (
          <ul className="grid gap-2">
            {blueprint.conflicts.map((conflict) => (
              <li key={conflict.id}>
                <article
                  aria-label={OMAC_COPY.conflictItem(conflict.id)}
                  className="rounded-xl border bg-card p-3 shadow-sm"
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
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
