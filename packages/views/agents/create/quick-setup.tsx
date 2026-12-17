"use client";

import { useId, useState } from "react";
import { EMPTY_AGENT_DRAFT } from "@multica/core/agents";
import { isRuntimeUsableForUser, providerDisplayName } from "@multica/core/runtimes";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import { Label } from "@multica/ui/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { useT } from "../../i18n";
import type { HarnessOption } from "./runtime-choice";
import { useCreateAgentSubmit } from "./use-create-agent-submit";

type Option = { option: HarnessOption; where: string };

export function QuickSetup({
  options,
  currentUserId,
  selectedId,
  ownerName,
  onConnect,
}: {
  options: ReadonlyMap<string, Option>;
  currentUserId: string;
  selectedId: string | null;
  ownerName: (id: string | null) => string | null;
  onConnect: () => void;
}) {
  const { t } = useT("agents");
  const id = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [choice, setChoice] = useState<string | null>(null);
  const available = Array.from(options.values()).filter(
    ({ option: { runtime } }) =>
      runtime.status === "online" && isRuntimeUsableForUser(runtime, currentUserId),
  );
  const items = available.map(({ option, where }) => ({
    value: option.runtime.id,
    label: `${option.label === where ? providerDisplayName(option.runtime.provider) : option.label} · ${where}`,
  }));
  // A disconnect must not silently move the user's work to a different machine.
  const runtime = available.find(({ option }) => option.runtime.id === choice)?.option.runtime;
  const submit = useCreateAgentSubmit({
    draft: { ...EMPTY_AGENT_DRAFT, name, instructions },
    runtimeId: runtime?.id ?? null,
    runtimeProvider: runtime?.provider,
    squadId: null,
  });
  const error = submit.nameError ?? submit.formError;
  const ready = !!runtime && !!name.trim() && !submit.creating;
  const start = () => {
    setChoice(
      items.some((item) => item.value === selectedId)
        ? selectedId
        : items.length === 1
          ? (items[0]?.value ?? null)
          : null,
    );
    setOpen(true);
  };

  return (
    <div className="mb-6 flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-4">
      <div className="min-w-0 flex-1 space-y-1">
        <h2 className="text-label font-medium">{t(($) => $.quick_setup.title)}</h2>
        <p className="text-caption text-muted-foreground">
          {items.length ? t(($) => $.quick_setup.hint) : t(($) => $.quick_setup.unavailable)}
        </p>
      </div>
      {items.length ? (
        <Button size="sm" onClick={start}>
          {t(($) => $.quick_setup.start)}
        </Button>
      ) : (
        <Button size="sm" onClick={onConnect}>
          {t(($) => $.creation_studio.runtime_step.add_remote)}
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!submit.creating) setOpen(next);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t(($) => $.quick_setup.start)}</DialogTitle>
            <DialogDescription>{t(($) => $.quick_setup.defaults)}</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (ready) void submit.create();
            }}
          >
            <div className="space-y-2">
              <Label htmlFor={id}>{t(($) => $.create_dialog.name_label)}</Label>
              <Input
                id={id}
                autoFocus
                required
                disabled={submit.creating}
                value={name}
                placeholder={t(($) => $.create_dialog.name_placeholder)}
                onChange={(event) => {
                  setName(event.target.value);
                  submit.clearNameError();
                }}
              />
            </div>
            <div className="space-y-2">
              <Label id={id + "-runtime"}>{t(($) => $.quick_setup.machine)}</Label>
              <Select
                items={items}
                value={runtime?.id ?? null}
                onValueChange={setChoice}
                disabled={submit.creating || !items.length}
              >
                <SelectTrigger aria-labelledby={id + "-runtime"} className="w-full">
                  <SelectValue placeholder={t(($) => $.creation_studio.steps.runtime)} />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  {items.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {choice && !runtime && (
                <p role="alert" className="text-caption text-destructive">
                  {items.length
                    ? t(($) => $.quick_setup.reselect)
                    : t(($) => $.quick_setup.unavailable)}
                </p>
              )}
              {runtime?.owner_id && runtime.owner_id !== currentUserId && (
                <p className="text-caption text-warning">
                  {t(($) => $.creation_studio.runtime_step.remote_warning, {
                    owner: ownerName(runtime.owner_id) ?? runtime.owner_id,
                  })}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor={id + "-instructions"}>{t(($) => $.quick_setup.goal)}</Label>
              <Textarea
                id={id + "-instructions"}
                rows={2}
                disabled={submit.creating}
                placeholder={t(($) => $.create_dialog.instructions.editor_placeholder)}
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
              />
            </div>
            {error && (
              <p role="alert" className="text-caption text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={submit.creating}
                onClick={() => setOpen(false)}
              >
                {t(($) => $.creation_studio.runtime_step.cancel)}
              </Button>
              <Button type="submit" disabled={!ready}>
                {submit.creating
                  ? t(($) => $.creation_studio.creating)
                  : t(($) => $.creation_studio.create_agent)}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
