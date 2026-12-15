"use client";

import { Plus, Trash2 } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import {
  createEmptyTask,
  roleSchema,
  type BlueprintTask,
  type TaskRole,
  type WishBlueprint,
} from "./model";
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

export function BlueprintEditor({ blueprint, disabled = false, onChange }: BlueprintEditorProps) {
  const updateTask = (id: string, patch: Partial<BlueprintTask>) => {
    onChange({
      ...blueprint,
      tasks: blueprint.tasks.map((task) => task.id === id ? { ...task, ...patch } : task),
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
          onClick={() => onChange({
            ...blueprint,
            tasks: [...blueprint.tasks, createEmptyTask(nextTaskSequence(blueprint.tasks))],
          })}
        >
          <Plus aria-hidden="true" />
          {OMAC_COPY.addTask}
        </Button>
      </div>

      <div className="flex flex-col gap-3">
        {blueprint.tasks.map((task) => (
          <article key={task.id} className="rounded-xl border bg-card p-3 shadow-sm">
            <div className="mb-3 flex items-center gap-2">
              <Badge variant="outline">{task.id}</Badge>
              <span className="flex-1 text-caption text-muted-foreground">{task.role}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={OMAC_COPY.removeTask(task.id)}
                disabled={disabled}
                onClick={() => onChange({
                  ...blueprint,
                  tasks: blueprint.tasks.filter((candidate) => candidate.id !== task.id),
                })}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>

            <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_180px]">
              <label className="grid gap-1.5 text-label font-medium">
                <span>{OMAC_COPY.taskTitle(task.id)}</span>
                <Input
                  aria-label={OMAC_COPY.taskTitle(task.id)}
                  value={task.title}
                  disabled={disabled}
                  onChange={(event) => updateTask(task.id, { title: event.target.value })}
                />
              </label>
              <label className="grid gap-1.5 text-label font-medium">
                <span>{OMAC_COPY.taskRole(task.id)}</span>
                <select
                  aria-label={OMAC_COPY.taskRole(task.id)}
                  value={task.role}
                  disabled={disabled}
                  onChange={(event) => updateTask(task.id, { role: event.target.value as TaskRole })}
                  className="h-8 w-full rounded-input border border-input bg-background px-2.5 text-body outline-none transition-colors focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
                >
                  {roleSchema.options.map((role) => <option key={role} value={role}>{role}</option>)}
                </select>
              </label>
            </div>

            <label className="mt-3 grid gap-1.5 text-label font-medium">
              <span>{OMAC_COPY.taskDeps(task.id)}</span>
              <Input
                aria-label={OMAC_COPY.taskDeps(task.id)}
                value={dependencyText(task.deps)}
                disabled={disabled}
                onChange={(event) => updateTask(task.id, { deps: parseDependencyText(event.target.value) })}
                aria-describedby={`${task.id}-deps-hint`}
              />
              <span id={`${task.id}-deps-hint`} className="text-caption font-normal text-muted-foreground">
                {OMAC_COPY.depsHint}
              </span>
            </label>

            <label className="mt-3 grid gap-1.5 text-label font-medium">
              <span>{OMAC_COPY.taskAcceptance(task.id)}</span>
              <Textarea
                aria-label={OMAC_COPY.taskAcceptance(task.id)}
                value={task.acceptance.join("\n")}
                disabled={disabled}
                className="min-h-24 resize-y"
                onChange={(event) => updateTask(task.id, { acceptance: event.target.value.split("\n") })}
                aria-describedby={`${task.id}-acceptance-hint`}
              />
              <span id={`${task.id}-acceptance-hint`} className="text-caption font-normal text-muted-foreground">
                {OMAC_COPY.acceptanceHint}
              </span>
            </label>
          </article>
        ))}
      </div>
    </section>
  );
}
