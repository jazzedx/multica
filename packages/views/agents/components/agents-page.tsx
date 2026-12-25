"use client";

import { useCallback, useMemo, useState } from "react";
import {
  AlertCircle,
  Bot,
  Lock,
} from "@multica/ui/icons";
import { useQuery } from "@tanstack/react-query";
import type {
  Agent,
  AgentRuntime,
  MemberWithUser,
} from "@multica/core/types";
import {
  type AgentActivity,
  agentRunCounts30dOptions,
  effectiveAccessScope,
  isAgentRuntimeBound,
  useWorkspaceActivityMap,
  useWorkspacePresenceMap,
  VISIBILITY_TOOLTIP,
  type AgentPresenceDetail,
} from "@multica/core/agents";
import {
  type AgentListFilters,
  useAgentsViewStore,
  AGENT_SCOPES,
  type AgentColumnKey,
  type AgentsScope,
  type AgentSortField,
} from "@multica/core/agents/stores";
import { useAuthStore } from "@multica/core/auth";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { humanMembers, isServiceAccountMember } from "@multica/core/workspace/members";
import {
  agentListOptions,
  memberListOptions,
  ownedAgentEditorsOptions,
} from "@multica/core/workspace/queries";
import { runtimeDisplayLabel, runtimeListOptions } from "@multica/core/runtimes";
import { Button } from "@multica/ui/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { useNavigation } from "../../navigation";
import { ActorAvatar } from "../../common/actor-avatar";
import { ProviderLogo } from "../../runtimes/components/provider-logo";
import {
  CollectionCreateButton,
  CollectionNoMatches,
  CollectionPageHeader,
  CollectionPageState,
  CollectionResetButton,
  CollectionScopeItems,
  CollectionSearch,
} from "../../layout/collection-page";
import {
  CollectionDisplayMenu,
  CollectionEmptyValue,
  CollectionList,
  CollectionNameCell,
  CollectionTag,
  type CollectionColumn,
  type CollectionSort,
} from "../../layout/collection-list";
import { definitionBindings } from "../definition-bindings";
import { useBindingLabel } from "../use-binding-label";
import { SharedStatus } from "../shared/shared-status";
import { isStatusFromSharing, sharedAgentsToSetUp, shownPresence } from "../shared/shared-agent-state";
import { availabilityConfig } from "../presence";
import { AgentRowActions } from "./agent-row-actions";
import { AgentEditorCell } from "./agent-editor-cell";
import { AgentSetupChecklist } from "./agent-setup-checklist";
import {
  AgentListFilterMenu,
  countActiveFilterDimensions,
} from "./agent-list-toolbar";
import { useLocale, useT } from "../../i18n";
import { matchesPinyin } from "../../editor/extensions/pinyin-match";

export interface AgentListRow {
  agent: Agent;
  source?: Agent;
  /** Shared with the viewer, who has no personal copy yet. */
  needsComputer?: boolean;
  author?: string;
  runtimesLoaded?: boolean;
  runtime: AgentRuntime | null;
  presence: AgentPresenceDetail | null;
  activity: AgentActivity | null;
  runCount: number;
  /** Days since the last bucket with runs; null = nothing in the window. */
  lastActiveDays: number | null;
  owner: MemberWithUser | null;
  isOwnedByMe: boolean;
  canManage: boolean;
}

// Most recent activity bucket with runs, as "days ago" (0 = today).
// Day-granularity by design — derived from the same 30-day buckets the
// detail page charts, no extra API.
function lastActiveDaysAgo(activity: AgentActivity | null): number | null {
  if (!activity) return null;
  for (let i = activity.buckets.length - 1; i >= 0; i--) {
    const bucket = activity.buckets[i];
    if (bucket && bucket.total > 0) return activity.buckets.length - 1 - i;
  }
  return null;
}

/**
 * List search: the query, trimmed and case-folded, matches the name or the
 * description, directly or by pinyin. An empty query matches every row.
 */
export function matchesAgentSearch(row: AgentListRow, search: string): boolean {
  const query = search.trim().toLowerCase();
  if (!query) return true;
  const { name, description } = row.agent;
  return (
    row.source?.name.toLowerCase().includes(query) ||
    (!!row.source && matchesPinyin(row.source.name, query)) ||
    name.toLowerCase().includes(query) ||
    matchesPinyin(name, query) ||
    (!!description &&
      (description.toLowerCase().includes(query) ||
        matchesPinyin(description, query)))
  );
}

/**
 * Pure row-filter predicate: returns true if the row matches all active
 * filter dimensions. Empty filter arrays are inactive (the row passes). The
 * `access` dimension derives its key via `effectiveAccessScope` so the column
 * and the filter share one derivation. Exported for testing — the page wires
 * it inside its `useMemo`.
 */
export function rowMatchesFilters(
  row: AgentListRow,
  filters: AgentListFilters,
): boolean {
  const presence = shownPresence(row);
  if (
    filters.availability.length > 0 &&
    (!presence || !filters.availability.includes(presence.availability))
  ) {
    return false;
  }
  if (
    filters.runtimes.length > 0 &&
    !filters.runtimes.includes(row.agent.runtime_id)
  ) {
    return false;
  }
  if (
    filters.owners.length > 0 &&
    (!row.agent.owner_id || !filters.owners.includes(row.agent.owner_id))
  ) {
    return false;
  }
  if (
    filters.models.length > 0 &&
    !filters.models.includes(row.agent.model)
  ) {
    return false;
  }
  if (
    filters.access.length > 0 &&
    !filters.access.includes(
      effectiveAccessScope(
        row.agent.permission_mode,
        row.agent.invocation_targets,
      ),
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Bulk-access dialog confirm-button enablement is centralized in
 * `@multica/core/agents` as `isAccessChangeReady` (MUL-3963). The dialog
 * consumes it; the picker also gates its internal Save button on the same
 * predicate (its own Save button is hidden via `hideFooter` in the bulk flow).
 */
import { isAccessChangeReady } from "@multica/core/agents";
import { AgentBatchToolbar } from "./agent-batch-toolbar";
import { AgentsIntro } from "./agents-intro";
export { isAccessChangeReady };

export interface AgentsPageProps {
  /** Desktop-only daemon wiring, currently unused by the list (kept for
   *  platform-layer compatibility; the runtime filter lists runtimes by
   *  name rather than grouped machines). */
  localDaemonId?: string | null;
  localMachineName?: string | null;
  hasLocalMachine?: boolean;
}

// Page header

function ListError({
  listError,
  onRetry,
}: {
  listError: unknown;
  onRetry: () => void;
}) {
  const { t } = useT("agents");
  return (
    <CollectionPageState
      role="alert"
      tone="destructive"
      icon={AlertCircle}
      title={t(($) => $.page.list_load_failed)}
      description={
        listError instanceof Error
          ? listError.message
          : t(($) => $.page.list_load_failed_default)
      }
      actions={
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          {t(($) => $.page.try_again)}
        </Button>
      }
    />
  );
}

// Cells

function NameCell({ row }: { row: AgentListRow }) {
  const { t } = useT("agents");
  const { agent, isOwnedByMe } = row;
  const bindingLabel = useBindingLabel();
  const { t: squadT } = useT("squads");
  const isArchived = !!agent.archived_at;
  const isPrivate = agent.visibility === "private";
  const icon = (
    <ActorAvatar
      actorType="agent"
      actorId={agent.id}
      size="sm"
      className={`shrink-0 ${isArchived ? "opacity-50 grayscale" : ""}`}
      showStatusDot={!isStatusFromSharing(row)}
    />
  );
  const badges = (
    <>
      {isPrivate && !isArchived && (
        <Tooltip>
          <TooltipTrigger render={<Lock className="h-3 w-3 shrink-0 text-faint-foreground" />} />
          <TooltipContent>{VISIBILITY_TOOLTIP.private}</TooltipContent>
        </Tooltip>
      )}
      {/* A private copy of a shared agent carries its source id; the tag
          tells it apart from the original, which may share its name. */}
      {agent.definition_source_id ? (
        <CollectionTag>{t(($) => $.row.copy)}</CollectionTag>
      ) : row.needsComputer ? (
        <CollectionTag>{squadT(($) => $.binding.shared)}</CollectionTag>
      ) : (
        isOwnedByMe && <CollectionTag>{t(($) => $.row.you)}</CollectionTag>
      )}
    </>
  );
  if (row.source && row.author) {
    const from = squadT(($) => $.binding.from, { author: row.author });
    const { status } = bindingLabel(agent, row.runtime ?? undefined, row.runtimesLoaded ?? false);
    const binding = [from, status].filter(Boolean).join(" · ");
    return (
      <span className="flex min-w-0 flex-1 items-center gap-2" title={`${row.source.name} · ${binding}`}>
        {icon}
        <span className="min-w-0">
          <span className="flex items-center gap-1 leading-4">
            <span className="truncate font-medium">{row.source.name}</span>
            {badges}
          </span>
          <span className="flex text-caption leading-4 text-muted-foreground">
            <span className="truncate">{from}</span>
            {status && <span className="max-w-full shrink-0 truncate whitespace-pre">{` · ${status}`}</span>}
          </span>
        </span>
      </span>
    );
  }
  return (
    <CollectionNameCell
      icon={icon}
      title={agent.name}
      muted={isArchived}
      badges={badges}
      description={agent.description || undefined}
    />
  );
}

function rowName(row: AgentListRow) {
  return row.source?.name ?? row.agent.name;
}

// Availability dot + label, with the workload folded in as a suffix
// ("Online · 2 tasks") — a 0-2 integer doesn't earn its own column.
function StatusCell({ row }: { row: AgentListRow }) {
  const { t } = useT("agents");
  const { agent, presence } = row;
  if (agent.archived_at) return <span>{t(($) => $.row.archived)}</span>;
  if (agent.definition_unavailable) return <SharedStatus state="unavailable" />;
  if (row.needsComputer) return <SharedStatus state="choose_computer" />;
  if (!isAgentRuntimeBound(agent)) {
    return (
      <>
        <AlertCircle className="size-3.5 shrink-0 text-warning" />
        <span className="truncate text-warning">
          {t(($) => $.row.needs_runtime)}
        </span>
      </>
    );
  }
  if (!presence) return <CollectionEmptyValue />;
  const visual = availabilityConfig[presence.availability];
  const active = presence.runningCount + presence.queuedCount;
  return (
    <>
      <span className={`size-1.5 shrink-0 rounded-full ${visual.dotClass}`} />
      <span className={`truncate ${visual.textClass}`}>
        {t(($) => $.availability[presence.availability])}
        {active > 0 && (
          <span className="text-muted-foreground">
            {" · "}
            {t(($) => $.row.task_count, { count: active })}
          </span>
        )}
      </span>
    </>
  );
}

// Owner = the agent's owner_id, which is set to the creator at creation and
// never transferred (so owner ≡ creator). It carries management rights, so
// the column is "Owner", not "Created by".
function OwnerCell({ row }: { row: AgentListRow }) {
  const { agent, owner } = row;
  if (!agent.owner_id) return <CollectionEmptyValue />;
  return (
    <>
      <ActorAvatar actorType="member" actorId={agent.owner_id} size="sm" />
      <span className="min-w-0 truncate">
        {owner?.name ?? agent.owner_id.slice(0, 8)}
      </span>
    </>
  );
}

// Effective access scope derived from permission_mode + invocation_targets
// (not the lossy derived `visibility`). Text label, not icon-only, so screen
// readers announce the scope.
export function AccessCell({ row }: { row: AgentListRow }) {
  const { t } = useT("agents");
  const scope = useMemo(
    () =>
      effectiveAccessScope(
        row.agent.permission_mode,
        row.agent.invocation_targets,
      ),
    [row.agent.permission_mode, row.agent.invocation_targets],
  );
  const label = t(($) =>
    scope === "workspace"
      ? $.access.scope_labels.workspace
      : scope === "specific-people"
        ? $.access.scope_labels.specific_people
        : $.access.scope_labels.owner_only,
  );
  return <span className="min-w-0 truncate">{label}</span>;
}

function RuntimeCell({ row }: { row: AgentListRow }) {
  const { t } = useT("agents");
  if (!isAgentRuntimeBound(row.agent)) {
    return (
      <span className="truncate text-warning">
        {t(($) => $.row.needs_runtime)}
      </span>
    );
  }
  const runtime = row.runtime;
  if (!runtime) return <CollectionEmptyValue />;
  // Provider mark before the label: scanning this column for "which of these
  // run on Codex" is a shape match, not a read.
  return (
    <>
      <ProviderLogo provider={runtime.provider} className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 truncate">{runtimeDisplayLabel(runtime)}</span>
    </>
  );
}

function LastActiveCell({ row }: { row: AgentListRow }) {
  const { t } = useT("agents");
  const days = row.lastActiveDays;
  if (days === null) {
    return (
      <span className="truncate">
        {row.agent.archived_at ? "—" : t(($) => $.last_active.none)}
      </span>
    );
  }
  return (
    <span className="tabular-nums">
      {days === 0
        ? t(($) => $.last_active.today)
        : t(($) => $.last_active.days_ago, { count: days })}
    </span>
  );
}

function ownsOriginal({ agent, isOwnedByMe }: AgentListRow, wsId: string) {
  return isOwnedByMe && agent.workspace_id === wsId && !agent.archived_at &&
    !agent.system_key && !agent.definition_source_id;
}

// Page

export function AgentsPage(_props: AgentsPageProps = {}) {
  const { t } = useT("agents");
  const locale = useLocale();
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const navigation = useNavigation();
  const currentUser = useAuthStore((s) => s.user);

  const {
    data: allAgents = [],
    isLoading,
    error: listError,
    refetch: refetchList,
  } = useQuery(agentListOptions(wsId));
  const { rows: agents, sourceByWorker, workers } = useMemo(
    () => definitionBindings(allAgents, wsId, currentUser?.id ?? null),
    [allAgents, wsId, currentUser?.id],
  );
  const { data: runtimes = [], isSuccess: runtimesLoaded } = useQuery(
    runtimeListOptions(wsId),
  );
  const { data: members = [], isError: membersFailed, isPending: membersPending, refetch: retryMembers } =
    useQuery(memberListOptions(wsId));
  const { data: runCountsRaw = [], isPending: runCountsPending } = useQuery(
    agentRunCounts30dOptions(wsId),
  );
  const { byAgent: presenceMap, loading: presenceLoading } =
    useWorkspacePresenceMap(wsId);
  const { byAgent: activityMap, loading: activityLoading } =
    useWorkspaceActivityMap(wsId);

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const rawScope = useAgentsViewStore((s) => s.scope);
  const scope = AGENT_SCOPES.includes(rawScope) ? rawScope : "mine";
  const setScope = useAgentsViewStore((s) => s.setScope);
  const sortField = useAgentsViewStore((s) => s.sortField);
  const sortDirection = useAgentsViewStore((s) => s.sortDirection);
  const hiddenColumns = useAgentsViewStore((s) => s.hiddenColumns);
  const filters = useAgentsViewStore((s) => s.filters);
  const handleSort = useAgentsViewStore((s) => s.toggleSort);
  const handleSortFieldSelect = useAgentsViewStore((s) => s.setSortField);
  const setSortDirection = useAgentsViewStore((s) => s.setSortDirection);
  const toggleColumn = useAgentsViewStore((s) => s.toggleColumn);
  const toggleFilter = useAgentsViewStore((s) => s.toggleFilter);
  const clearFilters = useAgentsViewStore((s) => s.clearFilters);
  // Session-only, so the query survives opening an agent and coming back.
  const search = useAgentsViewStore((s) => s.search);
  const setSearch = useAgentsViewStore((s) => s.setSearch);

  const runtimesById = useMemo(() => {
    const m = new Map<string, AgentRuntime>();
    for (const r of runtimes) m.set(r.id, r);
    return m;
  }, [runtimes]);

  const runCountsById = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of runCountsRaw) m.set(r.agent_id, r.run_count);
    return m;
  }, [runCountsRaw]);

  const membersById = useMemo(() => {
    const m = new Map<string, MemberWithUser>();
    for (const mem of members) m.set(mem.user_id, mem);
    return m;
  }, [members]);

  const isWorkspaceAdmin = useMemo(() => {
    if (!currentUser) return false;
    const me = members.find((m) => m.user_id === currentUser.id);
    return me?.role === "owner" || me?.role === "admin";
  }, [members, currentUser]);

  const toSetUp = useMemo(
    () => sharedAgentsToSetUp(
      allAgents, workers, currentUser?.id, members.find((m) => m.user_id === currentUser?.id)?.role,
    ),
    [allAgents, workers, currentUser?.id, members],
  );

  // Scope counts come from the FULL set (filters never affect them).
  // Archived ignores the ownership lens (see the view store comment).
  const scopeCounts = useMemo<Record<AgentsScope, number>>(() => {
    let mine = 0;
    let all = 0;
    let archived = 0;
    for (const a of agents) {
      if (a.archived_at) {
        archived++;
        continue;
      }
      all++;
      if (currentUser && a.owner_id === currentUser.id) mine++;
    }
    return { mine, all, archived };
  }, [agents, currentUser]);

  // Rows within the current scope, unfiltered, fully assembled — the
  // filter menu's option lists derive from this; cells never pull their
  // own queries.
  const scopeRows = useMemo<AgentListRow[]>(() => {
    const inScope = agents.filter((a) => {
      if (scope === "archived") return !!a.archived_at;
      if (a.archived_at) return false;
      if (scope === "mine") {
        return !!currentUser && a.owner_id === currentUser.id;
      }
      return true;
    });
    return inScope.map((agent) => {
      const isOwner = !!currentUser?.id && agent.owner_id === currentUser.id;
      const activity = activityMap.get(agent.id) ?? null;
      const source = sourceByWorker.get(agent.id);
      const author = source?.owner_id ? membersById.get(source.owner_id)?.name || source.owner_id.slice(0, 8) : undefined;
      return {
        agent,
        source,
        author,
        runtimesLoaded,
        runtime: runtimesById.get(agent.runtime_id) ?? null,
        needsComputer: toSetUp.has(agent.id),
        presence: presenceMap.get(agent.id) ?? null,
        activity,
        runCount: runCountsById.get(agent.id) ?? 0,
        lastActiveDays: lastActiveDaysAgo(activity),
        owner: agent.owner_id ? membersById.get(agent.owner_id) ?? null : null,
        isOwnedByMe: isOwner,
        canManage: isWorkspaceAdmin || isOwner,
      };
    });
  }, [
    agents,
    scope,
    currentUser,
    runtimesById,
    runtimesLoaded,
    sourceByWorker,
    toSetUp,
    membersById,
    presenceMap,
    activityMap,
    runCountsById,
    isWorkspaceAdmin,
  ]);

  const hasOriginals = scopeRows.some((row) => ownsOriginal(row, wsId));
  const showEditors = hasOriginals && !hiddenColumns.includes("editors");
  const { data: grants, isError: rosterFailed, refetch: retryRoster } = useQuery(
    ownedAgentEditorsOptions(wsId, showEditors ? currentUser?.id ?? "" : ""),
  );
  const managers = useMemo(() => humanMembers(members).filter(
    (member) => member.role === "owner" || member.role === "admin",
  ), [members]);
  const editorsByAgent = useMemo(() => {
    const grouped = new Map<string, MemberWithUser[] | null>();
    for (const grant of grants ?? []) {
      const member = membersById.get(grant.user_id);
      const list = grouped.get(grant.agent_id);
      // A missing member can mean the two requests straddled a membership
      // change. Do not present a partial roster as a complete one.
      if (!member || member.role !== "member" || isServiceAccountMember(member)) {
        grouped.set(grant.agent_id, null);
      } else if (list === undefined) {
        grouped.set(grant.agent_id, [member]);
      } else {
        list?.push(member);
      }
    }
    return grouped;
  }, [grants, membersById]);
  const renderEditors = useCallback((row: AgentListRow, compact = false) => {
    if (!showEditors || !ownsOriginal(row, wsId)) return compact ? null : <CollectionEmptyValue />;
    const editors = editorsByAgent.get(row.agent.id);
    const failed = rosterFailed || membersFailed || (!membersPending && (!row.owner || editors === null));
    return (
      <AgentEditorCell
        agent={row.agent}
        owner={row.owner}
        managers={managers}
        editors={grants && !membersPending ? editors ?? [] : undefined}
        compact={compact}
        retry={failed ? () => { void retryMembers(); void retryRoster(); } : undefined}
      />
    );
  }, [showEditors, wsId, rosterFailed, membersFailed, membersPending, managers, grants, editorsByAgent, retryMembers, retryRoster]);

  // Visible rows: search and filters, then sort.
  const rows = useMemo<AgentListRow[]>(() => {
    const filtered = scopeRows.filter(
      (row) => matchesAgentSearch(row, search) && rowMatchesFilters(row, filters),
    );

    const dir = sortDirection === "asc" ? 1 : -1;
    filtered.sort((a, b) => {
      if (sortField === "name") {
        return rowName(a).localeCompare(rowName(b)) * dir;
      }
      if (sortField === "runs") {
        return (a.runCount - b.runCount) * dir ||
          rowName(a).localeCompare(rowName(b));
      }
      if (sortField === "created") {
        return (
          (Date.parse(a.agent.created_at) - Date.parse(b.agent.created_at)) *
          dir
        );
      }
      // lastActive: smaller daysAgo = more recent. "desc" (the default)
      // means most recently active first; never-active rows sort last in
      // both directions. Run count breaks ties.
      const av = a.lastActiveDays ?? Number.POSITIVE_INFINITY;
      const bv = b.lastActiveDays ?? Number.POSITIVE_INFINITY;
      const byDays = sortDirection === "desc" ? av - bv : bv - av;
      return (
        byDays || b.runCount - a.runCount ||
        rowName(a).localeCompare(rowName(b))
      );
    });
    return filtered;
  }, [scopeRows, search, filters, sortField, sortDirection]);

  const noMatchText = useMemo(() => {
    const query = search.trim();
    if (query) {
      if (scope === "archived") {
        return t(($) => $.no_matches.search_archived, { query });
      }
      if (countActiveFilterDimensions(filters) > 0) {
        return t(($) => $.no_matches.search_active_filtered, { query });
      }
      return t(($) => $.no_matches.search_active, { query });
    }
    if (scope === "archived") return t(($) => $.no_matches.no_archived);
    if (countActiveFilterDimensions(filters) > 0) {
      return t(($) => $.no_matches.no_filter_match);
    }
    return null;
  }, [filters, scope, search, t]);

  // Straight to the manual form: a duplicate already has every field decided,
  // so the method chooser would be a step with nothing to choose.
  const duplicateHref = useCallback(
    (agent: Agent) =>
      `${paths.newAgentManual()}?duplicate=${encodeURIComponent(agent.id)}`,
    [paths],
  );

  const selectedRows = rows.filter((row) => selectedIds.has(row.agent.id));

  const columns = useMemo<CollectionColumn<AgentListRow>[]>(
    () => [
      {
        key: "name",
        header: t(($) => $.columns.agent),
        width: showEditors ? 144 : undefined,
        sortKey: "name",
        cell: (row) => (
          <>
            <NameCell row={row} />
            <span className="shrink-0 @2xl:hidden">{renderEditors(row, true)}</span>
          </>
        ),
      },
      {
        key: "status",
        // Leave room for the editor roster alongside the default columns.
        header: t(($) => $.columns.status),
        width: showEditors ? 92 : 132,
        core: true,
        hideable: true,
        cell: (row) => <StatusCell row={row} />,
      },
      {
        key: "owner",
        header: t(($) => $.columns.owner),
        width: showEditors ? 84 : 132,
        hideable: true,
        cell: (row) => <OwnerCell row={row} />,
      },
      ...(hasOriginals ? [{
        key: "editors",
        header: t(($) => $.editor_roster.title),
        width: 96,
        hideable: true,
        interactive: true,
        cell: (row: AgentListRow) => renderEditors(row),
      }] : []),
      {
        key: "access",
        header: t(($) => $.columns.access),
        width: 120,
        hideable: true,
        cell: (row) => <AccessCell row={row} />,
      },
      {
        key: "runtime",
        header: t(($) => $.columns.runtime),
        width: showEditors ? 92 : 152,
        hideable: true,
        cell: (row) => <RuntimeCell row={row} />,
      },
      {
        key: "model",
        header: t(($) => $.columns.model),
        width: showEditors ? 84 : 140,
        hideable: true,
        cell: (row) => (
          <TruncatedTooltip content={row.agent.model || undefined}>
            <span className="min-w-0 truncate">{row.agent.model || "—"}</span>
          </TruncatedTooltip>
        ),
      },
      {
        key: "lastActive",
        header: t(($) => $.columns.last_active),
        width: showEditors ? 88 : 104,
        sortKey: "lastActive",
        hideable: true,
        cell: (row) => <LastActiveCell row={row} />,
      },
      {
        key: "runs",
        header: t(($) => $.columns.runs),
        width: 48,
        align: "end",
        sortKey: "runs",
        hideable: true,
        className: "font-mono tabular-nums",
        cell: (row) => row.runCount.toLocaleString(locale),
      },
      {
        key: "created",
        header: t(($) => $.columns.created),
        width: 104,
        sortKey: "created",
        hideable: true,
        cell: (row) => (
          <span className="tabular-nums">
            {new Date(row.agent.created_at).toLocaleDateString(locale)}
          </span>
        ),
      },
    ],
    [t, locale, hasOriginals, showEditors, renderEditors],
  );

  const sort: CollectionSort = {
    field: sortField,
    direction: sortDirection,
    onToggle: (field) => handleSort(field as AgentSortField),
    onFieldChange: (field) => handleSortFieldSelect(field as AgentSortField),
    onDirectionChange: setSortDirection,
  };

  const showEmpty = !listError && !isLoading && agents.length === 0;
  const hasNarrowing =
    countActiveFilterDimensions(filters) > 0 || search.trim() !== "";
  const resetNarrowing = () => {
    clearFilters();
    setSearch("");
  };
  const scopeTitles: Record<AgentsScope, string> = {
    mine: t(($) => $.page.scope_title.mine),
    all: t(($) => $.page.scope_title.all),
    archived: t(($) => $.page.scope_title.archived),
  };
  const openCreate = () => navigation.push(paths.newAgent());

  // The active sort field / availability filter reads columns that arrive in
  // separate queries from the main agent list (activity → lastActiveDays,
  // run-counts → runCount, presence → availability). Rendering real rows
  // before those land would sort on placeholder values (lastActiveDays
  // null→Infinity, runCount 0) and visibly re-order the list once each query
  // resolves. Gate the first real paint on exactly the auxiliary queries the
  // current sort / filter depends on — nothing for name/created, run-counts
  // for runs, activity + run-counts (its tiebreaker) for the default
  // lastActive, plus presence whenever an availability filter is active. The
  // queries still run in parallel, so this defers the first paint by at most
  // one extra round-trip (shown as skeleton) and never serialises them. An
  // empty workspace (showEmpty) skips the gate so the empty state is never
  // blocked on the auxiliary queries.
  const needsRunCounts = sortField === "lastActive" || sortField === "runs";
  const needsActivity = sortField === "lastActive";
  const needsPresence = filters.availability.length > 0;
  const listReady =
    (!needsActivity || !activityLoading) &&
    (!needsRunCounts || !runCountsPending) &&
    (!needsPresence || !presenceLoading);

  return (
    // relative: positioning anchor for the batch toolbar (page-centered,
    // not viewport-centered).
    <div className="relative flex flex-1 min-h-0 flex-col">
      <CollectionPageHeader
        icon={Bot}
        title={scopeTitles[scope]}
        menu={
          <CollectionScopeItems
            value={scope}
            onChange={setScope}
            options={AGENT_SCOPES.map((value) => ({
              value,
              label: scopeTitles[value],
              count: scopeCounts[value],
            }))}
          />
        }
        tools={
          <>
            <AgentListFilterMenu
              filters={filters}
              onToggleFilter={toggleFilter}
              allRows={scopeRows}
              members={members}
            />
            <CollectionSearch
              value={search}
              onChange={setSearch}
              label={t(($) => $.page.search)}
            />
            {hasNarrowing ? <CollectionResetButton onClick={resetNarrowing} /> : null}
          </>
        }
        actions={
          <>
            <CollectionDisplayMenu
              columns={columns}
              hiddenColumns={hiddenColumns}
              onToggleColumn={(key) => toggleColumn(key as AgentColumnKey)}
              sort={sort}
            />
            <CollectionCreateButton
              label={t(($) => $.page.new_agent)}
              onClick={openCreate}
            />
          </>
        }
      />

      {listError ? (
        <ListError listError={listError} onRetry={() => refetchList()} />
      ) : showEmpty ? (
        <AgentsIntro
          onCreate={openCreate}
          checklist={
            runtimesLoaded ? (
              <AgentSetupChecklist
                hasRuntime={runtimes.length > 0}
                runtimesHref={paths.runtimes()}
              />
            ) : null
          }
        />
      ) : (
        <CollectionList
          label={scopeTitles[scope]}
          columns={columns}
          hiddenColumns={hiddenColumns}
          rows={rows}
          loading={isLoading || !listReady}
          getRowId={(row) => row.agent.id}
          getRowHref={(row) => paths.agentDetail(row.agent.id)}
          getRowTitle={rowName}
          rowMenu={(row) => (
            <AgentRowActions
              agent={row.agent}
              presence={row.presence}
              canManage={row.canManage}
              duplicateHref={duplicateHref(row.agent)}
            />
          )}
          sort={sort}
          selection={{ selectedIds, onChange: setSelectedIds }}
          empty={
            <CollectionNoMatches
              title={t(($) => $.no_matches.title)}
              description={noMatchText}
              onReset={resetNarrowing}
              hasFilters={countActiveFilterDimensions(filters) > 0}
              hasSearch={search.trim() !== ""}
            />
          }
        />
      )}

      <AgentBatchToolbar
        rows={selectedRows}
        members={members}
        currentUserId={currentUser?.id ?? null}
        onClear={() => setSelectedIds(new Set())}
      />

    </div>
  );
}
