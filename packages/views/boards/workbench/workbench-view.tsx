"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentMember } from "@multica/core/permissions";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { collaborationOptions } from "@multica/core/collaboration";
import { inboxListOptions } from "@multica/core/inbox/queries";
import { issueDetailOptions } from "@multica/core/issues/queries";
import { selectRecentIssues, useRecentIssuesStore } from "@multica/core/issues/stores";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows/queries";
import { projectListOptions } from "@multica/core/projects/queries";
import {
  workbenchOptions,
  primaryWorkbenchScopes,
  workbenchOwners,
  workbenchKeys,
  type WorkbenchIssue,
} from "@multica/core/workbench";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@multica/ui/components/ui/select";
import { Search, CheckCheck, TriangleAlert } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useDebouncedValue } from "../../common/use-debounced-value";
import { TablePager } from "../../common/table-pager";
import { SegmentedToggle } from "../../common/segmented-toggle";
import { AppLink, useNavigation } from "../../navigation";
import { unreadIssueMentions } from "../task-board/task-mine-data";
import { useBoardDay } from "../use-board-day";
import { BoardSkeletonFrame } from "../board-skeleton";
import { useBoardsT } from "../i18n";
import type { BoardHeaderSyncState } from "../board-header-sync";
import { columnIdForStatus } from "../task-board/columns";
import { TaskDetailDrawer } from "../task-board/task-detail-drawer";
import { buildTaskRows, indexCollaboration } from "../boards-model";
import { formatWorkbenchAge, WorkbenchRows } from "./workbench-rows";
import { parseWorkbenchView, workbenchSearch, type WorkbenchViewFilter } from "./workbench-route";

type Sync = (next: BoardHeaderSyncState | null) => void;
export function WorkbenchView({ onHeaderSync }: { onHeaderSync: Sync }) {
  const { t } = useBoardsT();
  const { today, refresh: refreshDay } = useBoardDay();
  const navigation = useNavigation();
  const paths = useWorkspacePaths();
  const wsId = useWorkspaceId();
  const { userId } = useCurrentMember(wsId);
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const phrase = useDebouncedValue(search.trim(), 250);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selected, setSelected] = useState<WorkbenchIssue | null>(null);
  const { scope, owner, projectId } = parseWorkbenchView(navigation.searchParams);
  const filters = { scope, owner, projectId };
  function setFilters(next: Partial<WorkbenchViewFilter>) {
    setPage(1);
    const search = workbenchSearch({ ...filters, ...next });
    // Publish the new filters in the same input event: replaceSearch updates
    // the location snapshot synchronously, so the pressed filter and the
    // list never wait on a route navigation.
    if (navigation.replaceSearch) {
      navigation.replaceSearch(new URLSearchParams(search.slice(1)));
      return;
    }
    navigation.replace(paths.boards() + search);
  }
  // Clearing the filters keeps the tab the viewer is on; only the empty
  // state's "view all open tasks" moves them to the whole workspace.
  function clearFilters() {
    setSearch("");
    setFilters({ owner: "all", projectId: undefined });
  }
  function showAllOpen() {
    setSearch("");
    setFilters({ owner: "all", projectId: undefined, scope: "all" });
  }
  const projects = useQuery(projectListOptions(wsId));
  const projectItems = useMemo(
    () => [
      { label: t(($) => $.workbench.projects), value: "all" },
      ...(projects.data ?? []).map((p) => ({ label: p.title, value: p.id })),
    ],
    [t, projects.data],
  );
  const query = useQuery(
    workbenchOptions(wsId, userId ?? "", {
      ...filters,
      search: phrase,
      today,
      offset: (page - 1) * pageSize,
      limit: pageSize,
    }),
  );
  const data = query.data;
  // A mention row's "View mention" goes to the comment itself. The active
  // inbox carries the unread mention's comment id; once read it leaves the
  // inbox, while the recent-viewed strip below still keeps the task one click
  // away.
  const inbox = useQuery({ ...inboxListOptions(wsId), enabled: !!wsId });
  const mentionsByIssue = useMemo(() => unreadIssueMentions(inbox.data ?? []), [inbox.data]);
  const openMention = useCallback(
    (item: WorkbenchIssue) => {
      const commentId = mentionsByIssue.get(item.id)?.details?.comment_id;
      const base = paths.issueDetail(issueRouteRef(item));
      navigation.push(commentId ? `${base}#comment-${commentId}` : base);
    },
    [mentionsByIssue, navigation, paths],
  );
  const recentEntries = useRecentIssuesStore(selectRecentIssues(wsId));
  const recentQueries = useQueries({
    queries: recentEntries.slice(0, 5).map((entry) => issueDetailOptions(wsId, entry.id)),
  });
  const recentIssues = recentQueries.flatMap((result) => (result.data ? [result.data] : []));
  const refresh = useCallback(() => {
    refreshDay();
    void client.refetchQueries({ queryKey: workbenchKeys.all(wsId), type: "active" });
  }, [client, wsId, refreshDay]);
  useEffect(() => {
    onHeaderSync(
      !data ? null : { updatedAt: query.dataUpdatedAt, syncing: query.isFetching, onRefresh: refresh },
    );
  }, [query.dataUpdatedAt, query.isFetching, refresh, data, onHeaderSync]);
  useEffect(() => () => onHeaderSync(null), [onHeaderSync]);
  useEffect(() => {
    if (data && page > 1 && (page - 1) * pageSize >= data.total)
      setPage(Math.max(1, Math.ceil(data.total / pageSize)));
  }, [data, page, pageSize]);

  // A single task is enough to open the sheet. Only fetch the collaboration
  // history and workflow catalog when the viewer asks for the hand-off.
  const history = useQuery({ ...collaborationOptions(wsId, 168), enabled: !!selected });
  const workflows = useQuery({ ...issueWorkflowListOptions(wsId), enabled: !!selected });
  const index = useMemo(
    () => (selected && history.data ? indexCollaboration(history.data) : null),
    [selected, history.data],
  );
  const entry = useMemo(
    () =>
      selected
        ? {
            issueId: selected.id,
            title: selected.title,
            identifier: selected.identifier,
            status: selected.status,
            columnId: columnIdForStatus(selected.status),
            row: index ? (buildTaskRows(index).find((row) => row.id === selected.id) ?? null) : null,
          }
        : null,
    [selected, index],
  );
  const activeSearch = search.trim() !== phrase;
  const hasFilters = !!(phrase || projectId || owner !== "all");
  return (
    <div className="@container space-y-3">
      <div
        className="grid grid-cols-2 gap-2 @xl:grid-cols-3 @4xl:grid-cols-6"
        role="group"
        aria-label={t(($) => $.workbench.filters)}
      >
        {primaryWorkbenchScopes.map((key) => {
          const n = data?.counts[key];
          const label = t(($) => $.workbench.scopes[key]);
          return (
            <button
              type="button"
              key={key}
              onClick={() => setFilters({ scope: key })}
              aria-label={label + " " + (n ?? "—")}
              aria-pressed={scope === key}
              className={cn(
                "flex min-w-0 flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left text-caption font-medium transition-colors duration-150 ease-ui-out hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                scope === key
                  ? "border-brand/60 bg-brand/5 text-foreground"
                  : "bg-card text-muted-foreground",
              )}
            >
              <span>{label}</span>
              <span
                className={cn(
                  "text-title-lg font-medium tabular-nums text-foreground",
                  n && key === "waiting"
                    ? "text-warning"
                    : n && (key === "mine" || key === "review")
                      ? "text-brand"
                      : null,
                )}
              >
                {n === undefined ? "—" : <NumberFlow value={n} />}
              </span>
            </button>
          );
        })}
      </div>
      {data &&
      data.counts.risk !== undefined &&
      data.counts.overdue !== undefined &&
      data.counts.due_soon !== undefined &&
      data.counts.trouble !== undefined ? (
        <button
          type="button"
          aria-pressed={scope === "risk"}
          onClick={() => setFilters({ scope: scope === "risk" ? "all" : "risk" })}
          className={cn(
            "flex w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-3 py-2 text-left text-caption tabular-nums transition-colors duration-150 ease-ui-out hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
            scope === "risk" ? "border-warning/60 bg-warning/5" : "bg-card",
          )}
        >
          <span className="flex items-center gap-1.5 font-medium">
            {data.counts.risk ? (
              <TriangleAlert className="size-3.5 text-warning" aria-hidden />
            ) : (
              <CheckCheck className="size-3.5 text-success" aria-hidden />
            )}
            {t(($) => $.workbench.scopes.risk)} {data.counts.risk}
          </span>
          <span className="order-last flex w-full flex-wrap gap-x-3 gap-y-0.5 text-muted-foreground @xl:order-none @xl:w-auto">
            <span className={cn(data.counts.overdue > 0 && "text-destructive")}>
              {t(($) => $.workbench.overdue)} {data.counts.overdue}
            </span>
            <span>
              {t(($) => $.workbench.soon)} {data.counts.due_soon}
            </span>
            <span>
              {t(($) => $.workbench.trouble)} {data.counts.trouble}
            </span>
          </span>
          <span className="ml-auto text-brand">
            {scope === "risk" ? t(($) => $.workbench.all_open) : t(($) => $.workbench.inspect)}
          </span>
        </button>
      ) : null}
      <div className="flex flex-col items-stretch gap-2 @xl:flex-row @xl:flex-wrap @xl:items-center">
        <SegmentedToggle
          size="board"
          className="w-full min-w-0 @xl:w-auto"
          value={owner}
          onChange={(value) => setFilters({ owner: value })}
          aria-label={t(($) => $.workbench.owner)}
          options={workbenchOwners.map((key) => [key, t(($) => $.workbench.owners[key])] as const)}
        />
        <div className="w-full min-w-0 @xl:w-auto">
          <Select
            items={projectItems}
            value={projectId ?? "all"}
            onValueChange={(value) =>
              setFilters({ projectId: !value || value === "all" ? undefined : String(value) })
            }
          >
            <SelectTrigger
              size="sm"
              className="w-full min-w-0 max-w-full @xl:w-44"
              aria-label={t(($) => $.workbench.projects)}
            >
              <SelectValue className="truncate" />
            </SelectTrigger>
            <SelectContent width="content" className="max-sm:w-(--anchor-width)">
              {projectItems.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  <span className="min-w-0 truncate" title={label}>
                    {label}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="relative w-full min-w-0 @xl:min-w-44 @xl:flex-1 @xl:max-w-72">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            maxLength={120}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={t(($) => $.workbench.search)}
            aria-label={t(($) => $.workbench.search)}
            className="h-8 pl-8 text-label"
          />
        </div>
        {hasFilters ? (
          <Button size="sm" variant="ghost" onClick={clearFilters}>
            {t(($) => $.workbench.clear)}
          </Button>
        ) : null}
      </div>
      {recentIssues.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-1.5 text-caption"
          aria-label={t(($) => $.workbench.recent)}
        >
          <span className="shrink-0 text-muted-foreground">{t(($) => $.workbench.recent)}</span>
          {recentIssues.map((issue) => (
            <AppLink
              key={issue.id}
              href={paths.issueDetail(issueRouteRef(issue))}
              className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border bg-surface px-2 py-0.5 text-label text-foreground transition-colors duration-150 ease-ui-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
            >
              <span className="shrink-0 font-mono text-caption font-medium tabular-nums text-muted-foreground">
                {issue.identifier}
              </span>
              <span className="max-w-40 truncate">{issue.title}</span>
            </AppLink>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-baseline justify-between gap-1 text-caption text-muted-foreground">
        <p>{t(($) => $.workbench.hints[scope])}</p>
        {data?.oldest_wait ? (
          <span className="shrink-0 tabular-nums">
            {t(($) => $.workbench.longest, {
              age: formatWorkbenchAge(t, data.oldest_wait, data.generated_at),
            })}
          </span>
        ) : null}
      </div>
      {query.isError || projects.isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-caption"
        >
          <TriangleAlert className="size-4 text-warning" />
          {query.isError ? t(($) => $.workbench.failed) : t(($) => $.workbench.project_error)}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void query.refetch();
              if (projects.isError) void projects.refetch();
            }}
          >
            {t(($) => $.retry)}
          </Button>
        </div>
      ) : null}
      <section
        aria-busy={query.isFetching || activeSearch}
        aria-label={t(($) => $.workbench.scopes[scope])}
        className="overflow-hidden rounded-xl border bg-card"
      >
        {!data && query.isPending ? (
          <BoardSkeletonFrame className="p-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-12 rounded-lg" />
            ))}
          </BoardSkeletonFrame>
        ) : data && data.total === 0 ? (
          <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
            <CheckCheck className="size-6 text-muted-foreground" />
            <p className="text-label text-muted-foreground">
              {hasFilters ? t(($) => $.workbench.no_matches) : t(($) => $.workbench.empty[scope])}
            </p>
            {scope !== "all" || hasFilters ? (
              <Button variant="outline" size="sm" onClick={showAllOpen}>
                {t(($) => $.workbench.all_open)}
              </Button>
            ) : null}
          </div>
        ) : data ? (
          <>
            <WorkbenchRows
              items={data.items}
              now={data.generated_at}
              projects={projects.data}
              onOpen={setSelected}
              onOpenMention={openMention}
            />
            <TablePager
              total={data.total}
              page={page}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
          </>
        ) : null}
      </section>
      {selected ? (
        <TaskDetailDrawer
          entry={entry}
          open={true}
          onOpenChange={(open) => {
            if (!open) setSelected(null);
          }}
          index={index}
          projects={projects.data}
          issues={undefined}
          workflows={workflows.data}
          nowIso={history.data?.generated_at ?? data?.generated_at ?? selected.last_active}
        />
      ) : null}
    </div>
  );
}
