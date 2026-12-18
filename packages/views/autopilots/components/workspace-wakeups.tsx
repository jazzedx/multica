"use client";

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { AlarmClock, Bell, Clock3, AlertCircle, ListChecks, Lock, TriangleAlert } from "@multica/ui/icons";
import { toast } from "sonner";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths, issueRouteRef } from "@multica/core/paths";
import {
  workspaceWakeupsInfiniteOptions,
  useDisableWorkspaceWakeups,
  useDisableIssueWakeup,
  useEnableIssueWakeup,
  useUpdateIssueSystemWakeup,
} from "@multica/core/issues/wakeups";
import type {
  Issue,
  WorkspaceWakeup,
  WorkspaceWakeupFilters,
} from "@multica/core/types";
import { Switch } from "@multica/ui/components/ui/switch";
import { Button } from "@multica/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@multica/ui/components/ui/dialog";
import { cn } from "@multica/ui/lib/utils";
import { useLocale, useT } from "../../i18n";
import {
  CollectionCreateButton,
  CollectionFilterButton,
  CollectionNoMatches,
  CollectionPageHeader,
  CollectionPageState,
  CollectionResetButton,
  CollectionScopeItems,
} from "../../layout/collection-page";
import {
  CollectionBatchBar,
  CollectionList,
  type CollectionColumn,
  type CollectionColumnGroup,
} from "../../layout/collection-list";
import { ActorAvatar } from "../../common/actor-avatar";
import { TranscriptButton } from "../../common/task-transcript";
import { useViewingTimezone } from "../../common/use-viewing-timezone";
import { WakeupInstructionEditor } from "../../issues/components/wakeup-instruction-editor";
import { WakeupControl } from "../../issues/components/wakeup-control";
import { WakeupCreateForm } from "../../issues/components/wakeup-create";
import { conditionIcon } from "../../issues/components/wakeups-section";
import { IssuePickerModal } from "../../modals/issue-picker-modal";
import {
  isActiveWakeupRun,
  useWakeupText,
  wakeupState,
} from "../../issues/components/wakeup-presentation";
import { wakeupCountsOptions } from "./wakeups-tab";
import { WakeupsIntro } from "./wakeups-intro";
import { SystemWakeupDefaults } from "./system-wakeup-defaults";

const SCOPES = ["active", "paused", "disabled", "ended", "all"] as const;

type WakeupFilters = Omit<WorkspaceWakeupFilters, "offset">;

const rowId = (row: WorkspaceWakeup) => (row.source === "system" ? `system-${row.id}` : row.id);

function useSystemTitle() {
  const { t } = useT("issues");
  return (row: WorkspaceWakeup) =>
    row.system_stage != null
      ? t(($) => $.wakeups.system.title_stage, { stage: row.system_stage })
      : t(($) => $.wakeups.system.title_all);
}

type WakeupVisualState = "waiting" | "running" | "attention" | "paused" | "disabled" | "ended";

/**
 * The row's headline state, highest priority first: a finished rule, an
 * active run, an error to handle, an automatic pause, a rule waiting to
 * fire, then the remaining off states. Kept pure so it can be unit-tested
 * and reused by the pill, the expiry cell, and the controls.
 */
export function presentWakeup(row: WorkspaceWakeup): WakeupVisualState {
  if (row.issue_closed || row.timed_out_at) return "ended";
  if (isActiveWakeupRun(row.task?.status)) return "running";
  if (row.last_error) return "attention";
  if (row.paused_reason) return "paused";
  if (row.enabled) return "waiting";
  const state = wakeupState(row, row.issue_closed);
  return state === "triggered" || state === "expired" ? "ended" : "disabled";
}

// Same recipe as the feedback type tag: a 10% tint, a 25-35% border and an
// 8px dot, with the label left in `--foreground` so it stays legible. The
// label carries the state; the dot and tint only reinforce it.
const STATE_TONE: Record<WakeupVisualState, { tag: string; dot: string }> = {
  waiting: { tag: "border-info/25 bg-info/10 dark:bg-info/15", dot: "bg-info" },
  running: {
    tag: "border-info/35 bg-info/15 dark:bg-info/[0.18]",
    dot: "bg-info animate-pulse motion-reduce:animate-none",
  },
  attention: {
    tag: "border-destructive/25 bg-destructive/10 dark:bg-destructive/15",
    dot: "bg-destructive",
  },
  paused: { tag: "border-warning/35 bg-warning/10 dark:bg-warning/15", dot: "bg-warning" },
  ended: { tag: "border-success/25 bg-success/10 dark:bg-success/15", dot: "bg-success" },
  disabled: { tag: "border-border bg-muted", dot: "bg-muted-foreground/60" },
};

function StatePill({ state }: { state: WakeupVisualState }) {
  const { t } = useT("autopilots");
  const tone = STATE_TONE[state];
  return (
    <span
      data-state={state}
      className={cn(
        "inline-flex h-5.5 min-w-19 shrink-0 items-center justify-center gap-1 rounded-full border px-2 text-micro font-semibold whitespace-nowrap text-foreground",
        tone.tag,
      )}
    >
      <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", tone.dot)} />
      {t(($) => $.wakeups.state[state])}
    </span>
  );
}

/** State pill and title, then the identifier and what wakes it. */
function IssueCell({ row }: { row: WorkspaceWakeup }) {
  const text = useWakeupText();
  const systemTitle = useSystemTitle();
  const system = row.source === "system";
  const Icon = system
    ? ListChecks
    : (conditionIcon(row.condition) ?? (row.kind === "event" ? Bell : Clock3));
  const trigger = system ? systemTitle(row) : text.trigger(row);
  const detail = system ? undefined : row.kind === "cron" ? row.timezone : text.frequency(row);
  const state = presentWakeup(row);
  const fullTitle = `${row.issue_identifier} ${row.issue_title}`;
  return (
    <span className="flex min-w-0 flex-1 flex-col items-stretch gap-0.5">
      <span className="flex min-w-0 items-center gap-2">
        <StatePill state={state} />
        <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground" title={fullTitle}>
          {row.issue_title}
        </span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
        <span className="inline-flex h-4.5 shrink-0 items-center rounded-xs bg-muted px-1.5 font-mono text-micro tabular-nums tracking-[-0.01em]">
          {row.issue_identifier}
        </span>
        <span
          className="inline-flex min-w-0 items-center gap-1"
          title={detail ? `${trigger} · ${detail}` : trigger}
        >
          <Icon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">{trigger}</span>
        </span>
        {detail && (
          <>
            <span aria-hidden="true" className="shrink-0 text-faint-foreground">
              ·
            </span>
            <span className="shrink-0 whitespace-nowrap">{detail}</span>
          </>
        )}
      </span>
    </span>
  );
}

function AgentCell({ row }: { row: WorkspaceWakeup }) {
  const { t } = useT("autopilots");
  if (!row.agent_id) {
    const label = t(($) => $.wakeups.no_target);
    return (
      <>
        <span
          aria-hidden="true"
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-dashed border-input text-micro text-faint-foreground"
        >
          —
        </span>
        <span className="truncate text-muted-foreground" title={label}>
          {label}
        </span>
      </>
    );
  }
  const label =
    row.source === "system"
      ? t(($) => $.wakeups.assignee_target, { name: row.agent_name })
      : row.agent_name;
  return (
    <>
      <ActorAvatar actorType="agent" actorId={row.agent_id} name={row.agent_name} size="sm" />
      <span className="truncate text-label text-foreground" title={label}>
        {label}
      </span>
    </>
  );
}

/** Who a rule came from: a member, an agent run, or the platform. */
function SourceCell({ row }: { row: WorkspaceWakeup }) {
  const { t } = useT("autopilots");
  if (row.source === "system") {
    const label = t(($) => $.wakeups.sources.system);
    return (
      <>
        <span
          aria-hidden="true"
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground"
        >
          <ListChecks className="size-3" aria-hidden="true" />
        </span>
        <span className="truncate text-label text-foreground" title={label}>
          {label}
        </span>
      </>
    );
  }
  const agent = row.source === "agent" && row.source_agent_id;
  const label = agent ? row.source_agent_name : row.created_by_name;
  return (
    <>
      <ActorAvatar
        actorType={agent ? "agent" : "member"}
        actorId={agent ? (row.source_agent_id ?? "") : ""}
        name={agent ? (row.source_agent_name ?? "") : (row.created_by_name ?? "")}
        size="sm"
      />
      <span className="truncate text-label text-foreground" title={label ?? undefined}>
        {label}
      </span>
    </>
  );
}

function EndsCell({ row }: { row: WorkspaceWakeup }) {
  const { t } = useT("autopilots");
  const locale = useLocale();
  const text = useWakeupText();
  const viewTZ = useViewingTimezone();
  if (row.source === "system") {
    const label = t(($) => $.wakeups.until_issue_ends);
    return <span className="truncate text-label text-muted-foreground" title={label}>{label}</span>;
  }
  const state = presentWakeup(row);
  const paused = state === "paused";
  // While enabled, a rule reads as when it ends; otherwise as its state.
  const ends = row.enabled && !row.issue_closed
    ? (text.ending(row) ?? (row.mode === "once" ? t(($) => $.wakeups.fires_once) : text.state(row)))
    : paused
      ? t(($) => $.wakeups.state.paused)
      : text.state(row, row.issue_closed);
  const muted = state === "ended" || state === "disabled";
  const sub = paused
    ? text.pausedReason(row)
    : row.last_error
      ? t(($) => $.wakeups.last_run_failed)
      : null;
  return (
    <span className="flex min-w-0 flex-col items-start gap-px">
      <span
        className={cn("max-w-full truncate text-label", muted ? "text-muted-foreground" : "text-foreground")}
        title={
          row.next_fire_at && row.enabled
            ? `${new Date(row.next_fire_at).toLocaleString(locale, { timeZone: viewTZ })} · ${viewTZ}`
            : undefined
        }
      >
        {ends}
      </span>
      {sub && (
        <span
          className={cn(
            "max-w-full truncate text-caption",
            paused ? "text-(--state-paused-fg)" : "text-(--state-attention-fg)",
          )}
          title={paused ? text.paused(row) ?? undefined : sub}
        >
          {sub}
        </span>
      )}
    </span>
  );
}

/** Runs in the last seven days, and the current run when there is one. */
function RunsCell({ row }: { row: WorkspaceWakeup }) {
  const { t } = useT("autopilots");
  const { t: ti } = useT("issues");
  const text = useWakeupText();
  const status = row.task?.status;
  const active = isActiveWakeupRun(status);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="text-label text-foreground">
        {t(($) => $.wakeups.runs_count, { count: row.runs_7d })}
      </span>
      {row.task && active && (
        <>
          <span aria-hidden="true" className="text-faint-foreground">
            ·
          </span>
          <span
            className="inline-flex min-w-0 items-center gap-1 text-caption text-(--state-running-fg)"
            title={row.active_runs > 1 ? t(($) => $.wakeups.active_runs, { count: row.active_runs }) : undefined}
          >
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-info animate-pulse motion-reduce:animate-none" />
            <span className="truncate">{text.runState(status)}</span>
          </span>
        </>
      )}
      {row.task && !active && row.last_error && (
        <>
          <span aria-hidden="true" className="text-faint-foreground">
            ·
          </span>
          <span className="whitespace-nowrap text-caption text-(--state-attention-fg)">
            {t(($) => $.wakeups.last_run_failed_short)}
          </span>
        </>
      )}
      {row.task && (
        <TranscriptButton task={row.task} agentName={row.agent_name} title={ti(($) => $.wakeups.last_run)} isLive={active} />
      )}
    </span>
  );
}

/** The sub-issue system rule's per-issue switch. */
function SystemWakeupControl({ row, busy }: { row: WorkspaceWakeup; busy: boolean }) {
  const { t } = useT("issues");
  const { t: ta } = useT("autopilots");
  const wsId = useWorkspaceId();
  const update = useUpdateIssueSystemWakeup(wsId, row.issue_id);
  const readonly = !row.can_manage;
  return (
    <span
      className="flex items-center gap-1.5"
      title={readonly ? ta(($) => $.wakeups.read_only) : undefined}
    >
      {readonly ? (
        <ReadOnlyTag />
      ) : (
        <span className="text-caption whitespace-nowrap text-muted-foreground">
          {row.enabled ? ta(($) => $.wakeups.switch_on) : ta(($) => $.wakeups.switch_off)}
        </span>
      )}
      <Switch
        size="sm"
        checked={row.enabled}
        disabled={busy || readonly || update.isPending}
        aria-label={`${row.issue_identifier} · ${t(($) => $.wakeups.system.toggle)}`}
        onCheckedChange={(enabled) =>
          void update.mutateAsync({ rule: "child_done", enabled }).catch(() =>
            toast.error(t(($) => $.wakeups.system.save_error)),
          )
        }
      />
    </span>
  );
}

function ReadOnlyTag() {
  const { t } = useT("autopilots");
  return (
    <span className="inline-flex items-center gap-0.5 text-caption whitespace-nowrap text-muted-foreground">
      <Lock className="size-3 shrink-0" aria-hidden="true" />
      {t(($) => $.wakeups.read_only_short)}
    </span>
  );
}

function WakeupControls({ row, busy }: { row: WorkspaceWakeup; busy: boolean }) {
  const { t } = useT("autopilots");
  const { t: ti } = useT("issues");
  const wsId = useWorkspaceId();
  const text = useWakeupText();
  const disable = useDisableIssueWakeup(wsId, row.issue_id);
  const enable = useEnableIssueWakeup(wsId, row.issue_id);
  const readonly = !row.can_manage;
  const ended = presentWakeup(row) === "ended";
  const saving = busy || disable.isPending || enable.isPending;
  const hint = readonly
    ? t(($) => $.wakeups.read_only)
    : row.issue_closed
      ? ti(($) => $.wakeups.closed_hint)
      : undefined;
  const stateText = saving
    ? t(($) => $.wakeups.saving)
    : row.enabled
      ? t(($) => $.wakeups.switch_on)
      : t(($) => $.wakeups.switch_off);
  return (
    <span className="flex items-center gap-1.5" title={hint}>
      <WakeupInstructionEditor
        workspaceId={wsId}
        issueId={row.issue_id}
        wakeupId={row.id}
        disabled={busy || readonly || ended}
        triggerStyle="icon"
      />
      <span className="flex items-center gap-1.5">
        {readonly ? (
          <span id={`wakeup-ro-${row.id}`}>
            <ReadOnlyTag />
          </span>
        ) : (
          <span className="text-caption whitespace-nowrap text-muted-foreground">{stateText}</span>
        )}
        <WakeupControl
          size="xs"
          wakeup={row}
          task={row.task ?? undefined}
          closed={row.issue_closed}
          pending={busy || readonly || disable.isPending || enable.isPending}
          onDisable={() =>
            void disable.mutateAsync(row.id).catch((err) =>
              toast.error(text.error(err, ti(($) => $.wakeups.disable_error))),
            )
          }
          onEnable={async (input = {}) => {
            await enable.mutateAsync({ id: row.id, revision: row.revision ?? 0, ...input });
          }}
        />
      </span>
    </span>
  );
}


/**
 * "New wakeup" from the workspace list: a wakeup belongs to one issue, so pick
 * it first, then fill in the same form as the issue sidebar.
 */
export function WorkspaceWakeupCreate({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useT("autopilots");
  const wsId = useWorkspaceId();
  const [issue, setIssue] = useState<Issue | null>(null);
  // The picker reports a selection and then closes itself; only a close
  // without a selection ends the flow.
  const picked = useRef(false);
  const close = () => {
    picked.current = false;
    setIssue(null);
    onOpenChange(false);
  };
  return (
    <>
      <IssuePickerModal
        open={open && !issue}
        onOpenChange={(next) => {
          if (!next && !picked.current) close();
        }}
        title={t(($) => $.wakeups.create_pick_issue)}
        description={t(($) => $.wakeups.create_pick_issue_description)}
        excludeIds={[]}
        isSelectable={(candidate) => candidate.status !== "done" && candidate.status !== "cancelled"}
        onSelect={(candidate) => {
          picked.current = true;
          setIssue(candidate);
        }}
      />
      <Dialog
        open={open && !!issue}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <DialogContent className="sm:max-w-[460px]">
          {issue && (
            <WakeupCreateForm
              workspaceId={wsId}
              issueId={issue.id}
              defaultAgentId={issue.assignee_type === "agent" ? (issue.assignee_id ?? "") : ""}
              inDialog
              onClose={close}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** One filter dimension of the header's filter menu; the first item is "any". */
function FilterSub<T extends string>({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: T;
  items: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const current = value !== items[0]?.value ? items.find((item) => item.value === value) : undefined;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <span className="flex-1">{label}</span>
        {current && (
          <span className="max-w-32 truncate pl-3 text-caption font-medium text-primary">{current.label}</span>
        )}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-72 w-auto min-w-44 overflow-y-auto">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const item = items.find((candidate) => candidate.value === next);
            if (item) onChange(item.value);
          }}
        >
          {items.map((item) => (
            <DropdownMenuRadioItem key={item.value} value={item.value}>
              <span className="truncate">{item.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export function WorkspaceWakeups() {
  const { t } = useT("autopilots");
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const text = useWakeupText();
  const [filters, setFilters] = useState<WakeupFilters>({
    scope: "active",
    kind: "all",
    source: "",
    search: "",
    agent_id: "",
    limit: 50,
  });
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmation, setConfirmation] = useState<WorkspaceWakeup[]>([]);
  const [batchResult, setBatchResult] = useState<{
    failed: string[];
    succeeded: number;
  } | null>(null);
  const query = useInfiniteQuery(workspaceWakeupsInfiniteOptions(wsId, filters));
  const page = query.data?.pages[0];
  // The newest rule the platform paused, for the banner above the list.
  const pausedQuery = useQuery({
    ...wakeupCountsOptions(wsId),
    enabled: !!wsId && (page?.counts.paused ?? 0) > 0,
  });
  const batch = useDisableWorkspaceWakeups(wsId);
  // Offset pages can overlap when rules change between fetches.
  const rows = useMemo(() => {
    const seen = new Set<string>();
    return (query.data?.pages ?? []).flatMap((p) =>
      p.items.filter((row) => {
        const id = rowId(row);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      }),
    );
  }, [query.data]);
  const isSelectable = (row: WorkspaceWakeup) =>
    row.enabled && row.can_manage && row.source !== "system";
  const picked = rows.filter((row) => isSelectable(row) && selected.has(row.id));
  const change = useCallback((patch: Partial<WakeupFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
    setSelected(new Set());
    setBatchResult(null);
  }, []);
  const kinds = [
    { value: "all" as const, label: t(($) => $.wakeups.all_triggers) },
    { value: "event" as const, label: t(($) => $.wakeups.event) },
    { value: "at" as const, label: t(($) => $.wakeups.at) },
    { value: "recurring" as const, label: t(($) => $.wakeups.recurring) },
  ];
  const agents = [
    { value: "", label: t(($) => $.wakeups.all_agents) },
    ...(page?.agents ?? []).map((a) => ({ value: a.id, label: a.name })),
  ];
  const sources = [
    { value: "" as const, label: t(($) => $.wakeups.sources.all) },
    { value: "member" as const, label: t(($) => $.wakeups.sources.member) },
    { value: "agent" as const, label: t(($) => $.wakeups.sources.agent) },
    { value: "system" as const, label: t(($) => $.wakeups.sources.system) },
  ];
  const pausedCount = page?.counts.paused ?? 0;
  const latestPaused = pausedQuery.data?.items[0];
  const filtered = filters.scope !== "all" || filters.kind !== "all" || !!filters.source || !!filters.agent_id;
  const filterCount = [filters.kind !== "all", !!filters.source, !!filters.agent_id].filter(Boolean).length;
  const busy = batch.isPending;
  const columns: CollectionColumn<WorkspaceWakeup>[] = [
    { key: "issue", header: t(($) => $.wakeups.issue), cell: (row) => <IssueCell row={row} /> },
    {
      key: "agent",
      header: t(($) => $.wakeups.target_agent),
      width: 164,
      cell: (row) => <AgentCell row={row} />,
    },
    {
      key: "source",
      header: t(($) => $.wakeups.source),
      width: 104,
      cell: (row) => <SourceCell row={row} />,
    },
    {
      key: "ends",
      header: t(($) => $.wakeups.ends),
      width: 150,
      cell: (row) => <EndsCell row={row} />,
    },
    {
      key: "runs",
      header: t(($) => $.wakeups.runs_7d),
      width: 126,
      interactive: true,
      cell: (row) => <RunsCell row={row} />,
    },
    {
      key: "enabled",
      header: t(($) => $.wakeups.columns.action),
      width: 124,
      align: "end",
      core: true,
      interactive: true,
      cell: (row) =>
        row.source === "system" ? (
          <SystemWakeupControl row={row} busy={busy} />
        ) : (
          <WakeupControls row={row} busy={busy} />
        ),
    },
  ];
  const columnGroups: CollectionColumnGroup[] = [
    { key: "relation", label: t(($) => $.wakeups.groups.relation), columns: ["agent"] },
    { key: "source_ends", label: t(($) => $.wakeups.groups.source_ends), columns: ["source", "ends"] },
    { key: "runs", label: t(($) => $.wakeups.groups.runs), columns: ["runs"] },
  ];
  let body: ReactNode;
  if (query.isError) {
    body = (
      <CollectionPageState
        icon={AlertCircle}
        tone="destructive"
        role="alert"
        title={t(($) => $.wakeups.load_error)}
        actions={
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            {t(($) => $.page.retry)}
          </Button>
        }
      />
    );
  } else if (query.isPending) {
    body = (
      <CollectionList
        scrollKey="wakeups"
        label={t(($) => $.wakeups.loading)}
        columns={columns}
        columnGroups={columnGroups}
        stackedRows
        rowHeight={60}
        rows={[]}
        getRowId={rowId}
        loading
      />
    );
  } else if (!rows.length && (page?.counts.all ?? 0) === 0 && filterCount === 0) {
    body = <WakeupsIntro onCreate={() => setCreateOpen(true)} />;
  } else if (!rows.length) {
    const hasAny = (page?.counts.all ?? 0) > 0;
    body = (
      <CollectionNoMatches
        title={t(($) => $.wakeups.empty_filtered)}
        onReset={
          hasAny
            ? () => change({ scope: "all", kind: "all", source: "", agent_id: "" })
            : undefined
        }
        hasFilters={filtered}
      />
    );
  } else {
    body = (
      <CollectionList
        // Shares the autopilots route with that page's own list.
        scrollKey="wakeups"
        label={t(($) => $.wakeups.scopes[filters.scope])}
        columns={columns}
        columnGroups={columnGroups}
        stackedRows
        rowHeight={60}
        rows={rows}
        getRowId={rowId}
        getRowHref={(row) => paths.issueDetail(issueRouteRef({ id: row.issue_id, identifier: row.issue_identifier }))}
        getRowTitle={(row) => `${row.issue_identifier} ${row.issue_title}`}
        selection={{
          selectedIds: selected,
          onChange: (next) => {
            if (!batch.isPending) setSelected(new Set(next));
          },
          isSelectable,
          getLabel: (row) =>
            t(($) => $.wakeups.select_row, { issue: row.issue_identifier, agent: row.agent_name }),
          allLabel: t(($) => $.wakeups.select_page),
        }}
        hasMore={query.hasNextPage}
        loadingMore={query.isFetchingNextPage}
        onLoadMore={() => void query.fetchNextPage()}
      />
    );
  }
  return (
    <>
      <CollectionPageHeader
        icon={AlarmClock}
        title={t(($) => $.wakeups.scopes[filters.scope])}
        menu={
          <CollectionScopeItems
            value={filters.scope}
            options={SCOPES.map((scope) => ({
              value: scope,
              label: t(($) => $.wakeups.scopes[scope]),
              count: page?.counts[scope],
            }))}
            onChange={(scope) => {
              if (!batch.isPending) change({ scope });
            }}
          />
        }
        tools={
          <>
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={batch.isPending}
                render={<CollectionFilterButton count={filterCount} />}
              />
              <DropdownMenuContent align="start" className="w-auto min-w-44">
                <FilterSub label={t(($) => $.wakeups.source)} value={filters.source} items={sources} onChange={(source) => change({ source })} />
                <FilterSub label={t(($) => $.wakeups.trigger)} value={filters.kind} items={kinds} onChange={(kind) => change({ kind })} />
                <FilterSub label={t(($) => $.wakeups.target_agent)} value={filters.agent_id} items={agents} onChange={(agent_id) => change({ agent_id })} />
              </DropdownMenuContent>
            </DropdownMenu>
            {filterCount > 0 && (
              <CollectionResetButton
                onClick={() => change({ kind: "all", source: "", agent_id: "" })}
              />
            )}
          </>
        }
        actions={
          <CollectionCreateButton label={t(($) => $.wakeups.create)} onClick={() => setCreateOpen(true)} />
        }
      />
      <SystemWakeupDefaults
        onShowCustomized={() => {
          // Issues that turned the rule off sit under "Turned off", so widen the scope.
          if (!batch.isPending) change({ scope: "all", kind: "all", source: "system", agent_id: "" });
        }}
      />
      {pausedCount > 0 && latestPaused && filters.scope !== "paused" && (
        <div
          role="status"
          className="mx-4 mt-3 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-caption"
        >
          <TriangleAlert className="size-4 shrink-0 text-destructive" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            {pausedCount === 1
              ? t(($) => $.wakeups.banner_single, {
                  issue: latestPaused.issue_identifier,
                  condition: text.trigger(latestPaused),
                  reason: text.pausedReason(latestPaused) ?? "",
                })
              : t(($) => $.wakeups.banner, {
                  count: pausedCount,
                  issue: latestPaused.issue_identifier,
                  condition: text.trigger(latestPaused),
                  reason: text.pausedReason(latestPaused) ?? "",
                })}
          </span>
          <Button size="sm" variant="outline" onClick={() => change({ scope: "paused" })}>
            {t(($) => $.wakeups.banner_view)}
          </Button>
        </div>
      )}
      {batchResult && (
        <p
          role="status"
          className={`px-4 py-2 text-caption ${batchResult.failed.length ? "text-destructive" : "text-muted-foreground"}`}
        >
          {t(($) => (batchResult.failed.length ? $.wakeups.batch_partial : $.wakeups.batch_success), {
            count: batchResult.succeeded,
            succeeded: batchResult.succeeded,
            failed: batchResult.failed.length,
          })}
        </p>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {body}
        <CollectionBatchBar count={picked.length} onClear={() => setSelected(new Set())}>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmation(picked)}>
            {t(($) => $.wakeups.disable_selected)}
          </Button>
        </CollectionBatchBar>
      </div>
      <Dialog
        open={confirmation.length > 0}
        onOpenChange={(open) => {
          if (!open && !batch.isPending) setConfirmation([]);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t(($) => $.wakeups.confirm_title, { count: confirmation.length })}</DialogTitle>
            <DialogDescription>{t(($) => $.wakeups.confirm_body)}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={batch.isPending} onClick={() => setConfirmation([])}>
              {t(($) => $.wakeups.cancel)}
            </Button>
            <Button
              disabled={batch.isPending}
              onClick={async () => {
                const result = await batch.mutateAsync(confirmation);
                setBatchResult(result);
                setSelected(new Set(result.failed));
                setConfirmation([]);
              }}
            >
              {batch.isPending ? t(($) => $.wakeups.disabling) : t(($) => $.wakeups.confirm)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <WorkspaceWakeupCreate open={createOpen} onOpenChange={setCreateOpen} />
    </>
  );
}
