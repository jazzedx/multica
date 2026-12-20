"use client";

import { useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { Plus, Server, X } from "@multica/ui/icons";
import {
  MAX_MACHINE_LABEL_LENGTH,
  MAX_MACHINE_LABELS,
  normalizeMachineLabels,
  useUpdateWorkspaceMachine,
} from "@multica/core/runtimes";
import type { MachineKind, MemberWithUser } from "@multica/core/types";
import { isImeComposing } from "@multica/core/utils";
import { Input } from "@multica/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { cn } from "@multica/ui/lib/utils";
import { ActorAvatar } from "../../common/actor-avatar";
import { useT } from "../../i18n";
import { ObjectProperty } from "../../layout/object-page";
import type { RuntimeMachine } from "./runtime-machines";

type MachineRef = Pick<RuntimeMachine, "daemonId" | "kind" | "kindSource" | "labels">;

/**
 * Who may edit a machine's kind and labels. Mirrors the server: kind is
 * owner/admin only; labels also accept the machine's runtime owner.
 */
export function machineEditPermissions(
  machine: Pick<RuntimeMachine, "daemonId" | "mode" | "runtimes">,
  {
    isAdmin,
    currentUserId,
  }: { isAdmin: boolean; currentUserId: string | null | undefined },
): { canEditKind: boolean; canEditLabels: boolean } {
  if (!machine.daemonId || machine.mode === "cloud") {
    return { canEditKind: false, canEditLabels: false };
  }
  const ownsMachine =
    !!currentUserId &&
    machine.runtimes.some((runtime) => runtime.owner_id === currentUserId);
  return { canEditKind: isAdmin, canEditLabels: isAdmin || ownsMachine };
}

/** Badge shown next to a self-hosted machine's name; nothing for others. */
export function MachineKindBadge({
  machine,
  className,
}: {
  machine: Pick<RuntimeMachine, "kind" | "section">;
  className?: string;
}) {
  const { t } = useT("runtimes");
  if (machine.kind !== "self_hosted" || machine.section === "cloud") return null;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-xs bg-info/10 px-1 text-micro font-medium leading-4 text-info",
        className,
      )}
    >
      <Server aria-hidden="true" className="size-3" />
      {t(($) => $.machine_kind.self_hosted)}
    </span>
  );
}

export function MachineLabelChips({
  labels,
  max,
  className,
}: {
  labels: string[];
  /** Show at most this many chips, then "+N". */
  max?: number;
  className?: string;
}) {
  if (labels.length === 0) return null;
  const shown = max === undefined ? labels : labels.slice(0, max);
  const extra = labels.length - shown.length;
  return (
    <span className={cn("flex min-w-0 items-center gap-1", className)}>
      {shown.map((label) => (
        <span
          key={label}
          className="max-w-32 shrink-0 truncate rounded-xs bg-muted px-1 text-micro font-medium leading-4 text-muted-foreground"
        >
          {label}
        </span>
      ))}
      {extra > 0 && (
        <span className="shrink-0 text-micro tabular-nums text-muted-foreground">
          +{extra}
        </span>
      )}
    </span>
  );
}

function useKindLabel() {
  const { t } = useT("runtimes");
  return (kind: MachineKind) =>
    kind === "self_hosted"
      ? t(($) => $.machine_kind.self_hosted)
      : t(($) => $.machine_kind.personal);
}

/** Read-only kind with where it came from. */
export function MachineKindText({ machine }: { machine: MachineRef }) {
  const { t } = useT("runtimes");
  const kindLabel = useKindLabel();
  const source =
    machine.kindSource === "override"
      ? t(($) => $.machine_kind.source_override)
      : machine.kindSource === "service_account"
        ? t(($) => $.machine_kind.source_service_account)
        : null;
  return (
    <span className="truncate">
      {kindLabel(machine.kind)}
      {source ? <span className="text-muted-foreground"> · {source}</span> : null}
    </span>
  );
}

const AUTOMATIC = "automatic";
type KindChoice = MachineKind | typeof AUTOMATIC;

/**
 * Kind picker for owners and admins. "Automatic" clears the override and
 * shows what the server would infer without it.
 */
export function MachineKindSelect({
  wsId,
  machine,
  className,
}: {
  wsId: string;
  machine: MachineRef;
  className?: string;
}) {
  const { t } = useT("runtimes");
  const kindLabel = useKindLabel();
  const update = useUpdateWorkspaceMachine(wsId);
  const value: KindChoice =
    machine.kindSource === "override" ? machine.kind : AUTOMATIC;
  // Without the override the server falls back to inference; the only
  // inference today is service-account ownership.
  const automaticKind: MachineKind =
    machine.kindSource === "service_account" ? "self_hosted" : "personal";
  const label = (choice: KindChoice) =>
    choice === AUTOMATIC
      ? t(($) => $.machine_kind.automatic, { kind: kindLabel(automaticKind) })
      : kindLabel(choice);

  const persist = (next: KindChoice) => {
    if (!machine.daemonId || next === value) return;
    update
      .mutateAsync({
        daemonId: machine.daemonId,
        patch: { kind: next === AUTOMATIC ? null : next },
      })
      .then(
        (result) => {
          if (result.service_account_required) {
            toast.warning(t(($) => $.machine_kind.service_account_required));
          }
          const sharedAgents = result.shared_definition_agents ?? 0;
          if (sharedAgents > 0) {
            toast.warning(
              t(($) => $.machine_kind.shared_definition_agents, { count: sharedAgents }),
            );
          }
        },
        () => toast.error(t(($) => $.machine_kind.update_failed)),
      );
  };

  const choices: KindChoice[] = [AUTOMATIC, "personal", "self_hosted"];
  return (
    <Select
      items={choices.map((choice) => ({ value: choice, label: label(choice) }))}
      value={value}
      onValueChange={(next) => next && persist(next as KindChoice)}
      disabled={update.isPending}
    >
      <SelectTrigger
        size="sm"
        className={cn("w-full", className)}
        aria-label={t(($) => $.machine_kind.kind_label)}
        aria-busy={update.isPending || undefined}
      >
        <SelectValue>{() => label(value)}</SelectValue>
      </SelectTrigger>
      <SelectContent align="start">
        {choices.map((choice) => (
          <SelectItem key={choice} value={choice}>
            {label(choice)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Labels with inline editing: each chip removes itself, and the trailing
 * input adds a label on Enter. Every change saves the whole set.
 */
export function MachineLabelsEditor({
  wsId,
  machine,
}: {
  wsId: string;
  machine: MachineRef;
}) {
  const { t } = useT("runtimes");
  const update = useUpdateWorkspaceMachine(wsId);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const busy = update.isPending;

  const save = (labels: string[]) => {
    if (!machine.daemonId) return Promise.resolve(false);
    return update
      .mutateAsync({ daemonId: machine.daemonId, patch: { labels } })
      .then(
        () => true,
        () => {
          toast.error(t(($) => $.machine_kind.update_failed));
          return false;
        },
      );
  };

  const add = () => {
    const label = draft.trim();
    if (!label) {
      setAdding(false);
      return;
    }
    if ([...label].length > MAX_MACHINE_LABEL_LENGTH) {
      toast.error(
        t(($) => $.machine_kind.label_too_long, { max: MAX_MACHINE_LABEL_LENGTH }),
      );
      return;
    }
    const next = normalizeMachineLabels([...machine.labels, label]);
    if (next.length === machine.labels.length) {
      setDraft("");
      return;
    }
    if (next.length > MAX_MACHINE_LABELS) {
      toast.error(t(($) => $.machine_kind.too_many_labels, { max: MAX_MACHINE_LABELS }));
      return;
    }
    void save(next).then((saved) => {
      if (saved) setDraft("");
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      add();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setDraft("");
      setAdding(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1" aria-busy={busy || undefined}>
      {machine.labels.map((label) => (
        <span
          key={label}
          className="inline-flex max-w-40 items-center gap-0.5 rounded-xs bg-muted py-0.5 pr-0.5 pl-1.5 text-caption text-muted-foreground"
        >
          <span className="truncate">{label}</span>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void save(machine.labels.filter((existing) => existing !== label))
            }
            aria-label={t(($) => $.machine_kind.remove_label, { label })}
            className="rounded-xs p-0.5 transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <X aria-hidden="true" className="size-3" />
          </button>
        </span>
      ))}
      {adding ? (
        <Input
          autoFocus
          value={draft}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => {
            if (!draft.trim()) setAdding(false);
          }}
          placeholder={t(($) => $.machine_kind.label_placeholder)}
          aria-label={t(($) => $.machine_kind.add_label)}
          className="h-6 w-36 px-1.5 text-caption"
        />
      ) : (
        <button
          type="button"
          disabled={busy || machine.labels.length >= MAX_MACHINE_LABELS}
          onClick={() => setAdding(true)}
          className="inline-flex items-center gap-0.5 rounded-xs px-1 py-0.5 text-caption text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <Plus aria-hidden="true" className="size-3" />
          {t(($) => $.machine_kind.add_label)}
        </button>
      )}
    </div>
  );
}

/**
 * The member whose own login runs a self-hosted machine the service account
 * owns. The machine stops when that member leaves or loses access, so admins
 * see the dependency here. Nothing when the machine signs in as the account.
 */
export function MachineConnectedByProperty({
  machine,
  members,
}: {
  machine: Pick<RuntimeMachine, "runtimes">;
  members: MemberWithUser[];
}) {
  const { t } = useT("runtimes");
  const memberId = machine.runtimes.find((runtime) => runtime.machine?.connected_by)
    ?.machine?.connected_by;
  if (!memberId) return null;
  const member = members.find((candidate) => candidate.user_id === memberId) ?? null;
  return (
    <ObjectProperty label={t(($) => $.machine_kind.connected_by_label)}>
      {member ? (
        <>
          <ActorAvatar actorType="member" actorId={member.user_id} size="xs" enableHoverCard />
          <span className="truncate" data-testid="machine-connected-by">
            {t(($) => $.machine_kind.connected_by, { name: member.name })}
          </span>
        </>
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
    </ObjectProperty>
  );
}

/** Read-only labels, or a muted "No labels". */
export function MachineLabelsText({ labels }: { labels: string[] }) {
  const { t } = useT("runtimes");
  if (labels.length === 0) {
    return <span className="text-muted-foreground">{t(($) => $.machine_kind.no_labels)}</span>;
  }
  return <MachineLabelChips labels={labels} className="flex-wrap" />;
}
