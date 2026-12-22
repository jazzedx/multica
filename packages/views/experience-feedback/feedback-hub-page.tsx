"use client";

import type { LinkedIssueChoice } from "./feedback-linked-issue-cell";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useDebouncedValue } from "../common/use-debounced-value";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { toast } from "sonner";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { useFeatureEnabled } from "@multica/core/config";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { TriangleAlert } from "@multica/ui/icons";
import { useWorkspaceId } from "@multica/core/hooks";
import {
  refreshExperienceFeedback,
  experienceFeedbackListOptions,
  experienceFeedbackSummaryOptions,
} from "@multica/core/experience-feedback/queries";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { PageIntro } from "../explain";
import { featureEntry } from "../feature-map/registry";
import { CollectionPageState } from "../layout/collection-page";
import { PAGE_GUTTER, PageHeader } from "../layout/page-header";
import { formattableTimeZone } from "../common/relative-time";
import { TablePager } from "../common/table-pager";
import { useViewingTimezone } from "../common/use-viewing-timezone";
import { useT } from "../i18n";
import { AppLink, useNavigation } from "../navigation";
import { paths } from "@multica/core/paths";
import { FeedbackKpiStrip, type FeedbackBucket } from "./feedback-kpi-strip";
import { ExperienceFeedbackList } from "./feedback-list";
import { FeedbackToolbar, VIEW_OPTIONS, type FeedbackView } from "./feedback-toolbar";
import { FeedbackCreateDialog } from "./feedback-create-dialog";
import { FeedbackDetailSheet, type FeedbackDetailTab } from "./feedback-detail-sheet";
import { openExperienceFeedbackHandover } from "./feedback-handover";
import { useFeedbackSceneCatalog } from "./feedback-scene-catalog";
import { FeedbackWorkflowDialog } from "./feedback-workflow-dialog";
import { FeedbackDeclineConfirmDialog } from "./feedback-decline-confirm";
import { FeedbackVerifyPassConfirmDialog } from "./feedback-verify-pass-confirm";
import { feedbackWriteErrorMessage } from "./feedback-errors";
import {
  EMPTY_EXPERIENCE_FEEDBACK_FILTER,
  experienceFeedbackFilterApiParams,
  experienceFeedbackFilterCount,
  experienceFeedbackFilterIsActive,
  parseExperienceFeedbackFilter,
  serializeExperienceFeedbackFilter,
  type ExperienceFeedbackFilter,
} from "@multica/core/experience-feedback/filters";
import {
  FeedbackAdvancedFilterPopover,
  FeedbackFilterChips,
} from "./feedback-filter-controls";
import { useFeedbackFilterOptions } from "./feedback-filter-options";
import { experienceFeedbackStatusOptions, experienceFeedbackTypeOptions } from "./feedback-labels";

// Quick views and KPI buckets a copied link may carry (?view=, ?bucket=).
const URL_VIEWS: readonly FeedbackView[] = VIEW_OPTIONS.map((option) => option.value).filter((view) => view !== "all");
const URL_BUCKETS: readonly FeedbackBucket[] = ["accepted", "closed"];

function parseUrlView(value: string | null): FeedbackView {
  return URL_VIEWS.find((view) => view === value) ?? "all";
}

function parseUrlBucket(value: string | null): FeedbackBucket {
  return URL_BUCKETS.find((bucket) => bucket === value) ?? "all";
}

const FeedbackIcon = featureEntry("feedback").icon;

/** The shared page header; it also carries the only way back to the nav on a phone. */
function FeedbackPageHeader() {
  const { t } = useT("issues");
  return (
    <PageHeader>
      <h1 className="flex min-w-0 items-center gap-2 text-body font-medium">
        <FeedbackIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{t(($) => $.feedback_board.hub)}</span>
      </h1>
    </PageHeader>
  );
}

export function FeedbackHubPage() {
  const { t } = useT("issues");
  const enabled = useFeatureEnabled(EXPERIENCE_FEEDBACK_V1_FLAG, false);
  const wsId = useWorkspaceId() ?? "";
  const queryClient = useQueryClient();
  const { searchParams, replaceSearch } = useNavigation();
  const { sceneLineFor } = useFeedbackSceneCatalog();
  const { t: tBoards } = useT("boards");
  const { t: tLayout } = useT("layout");
  const [bucket, setBucket] = useState<FeedbackBucket>(() => parseUrlBucket(searchParams.get("bucket")));
  const [selectedView, setView] = useState<FeedbackView>(() => parseUrlView(searchParams.get("view")));
  const [filter, setFilter] = useState<ExperienceFeedbackFilter>(() =>
    parseExperienceFeedbackFilter(searchParams),
  );
  const typeKey = filter.types.length === 1 ? filter.types[0]! : "all";
  const titleSearch = filter.keyword;
  const [page, setPage] = useState(1);
  const debouncedTitle = useDebouncedValue(titleSearch.trim(), 250);
  const titleQuery = titleSearch.trim() ? debouncedTitle : "";
  const [createOpen, setCreateOpen] = useState(false);
  const [detailRef, setDetailRef] = useState<string | null>(null);
  // A feedback link opens the item directly: /{workspace}/feedback?ref=VERT-BUG-12.
  const linkedRef = searchParams.get("ref");
  useEffect(() => {
    if (linkedRef) setDetailRef(linkedRef);
  }, [linkedRef]);
  const closeDetail = useCallback(() => {
    setDetailRef(null);
    setDetailTab("detail");
    if (searchParams.has("ref") && replaceSearch) {
      const next = new URLSearchParams(searchParams);
      next.delete("ref");
      replaceSearch(next);
    }
  }, [searchParams, replaceSearch]);
  const [detailEditing, setDetailEditing] = useState(false);
  const [detailTab, setDetailTab] = useState<FeedbackDetailTab>("detail");
  // The status-flow dialog follows the row by id, so it always shows the
  // row's current status and choices from the latest list, never a snapshot
  // taken before a transition.
  const [workflowRef, setWorkflowRef] = useState<string | null>(null);
  const [declineTarget, setDeclineTarget] = useState<ExperienceFeedbackListItem | null>(null);
  const [verifyPassTarget, setVerifyPassTarget] = useState<ExperienceFeedbackListItem | null>(null);
  const [pageSize, setPageSize] = useState(20);
  const [sortField, setSortField] = useState("created_at");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const summaryQuery = useQuery({
    ...experienceFeedbackSummaryOptions(wsId),
    enabled: enabled && !!wsId,
  });
  // The server decides who may use the 待受理 intake queue (hub managers, or
  // workspace admins when there is no hub); the local role does not.
  const isAdmin = summaryQuery.data?.can_manage ?? false;
  const view = selectedView === "pending_admin" && !isAdmin ? "all" : selectedView;
  const apiFilter: ExperienceFeedbackFilter = {
    ...filter,
    keyword: titleQuery,
  };
  // The same zone RelativeTime shows the created column in.
  const timeZone = formattableTimeZone(useViewingTimezone());
  const filterApiParams = experienceFeedbackFilterApiParams(apiFilter, timeZone);
  const listQuery = useQuery({
    ...experienceFeedbackListOptions(wsId, {
      page,
      page_size: pageSize,
      bucket: view === "all" && bucket !== "all" ? bucket : undefined,
      // Every view name is defined server-side (including pending_admin, the
      // admins' intake queue); the page only picks one.
      view: view !== "all" ? view : undefined,
      ...filterApiParams,
      q: titleQuery || undefined,
      sort: sortField,
      order: sortDir,
    }),
    enabled: enabled && !!wsId,
  });

  useEffect(() => {
    setPage(1);
  }, [titleQuery, view, bucket, filter]);

  // Rows can leave the list while a later page is open (a delete, or an
  // accept that moves the row out of the view). Step back to the last page
  // that still has rows instead of showing an empty page.
  const listTotal = listQuery.data?.total;
  useEffect(() => {
    if (!listTotal) return;
    const lastPage = Math.max(1, Math.ceil(listTotal / pageSize));
    if (page > lastPage) setPage(lastPage);
  }, [listTotal, page, pageSize]);

  // Keep the filter and the quick view in the URL so a copied link reopens
  // the same list. `ref` (an open detail) is preserved. The keyword is the
  // debounced one, so typing rewrites the URL once per pause. Until the
  // summary says whether 待受理 is allowed, keep the view the link asked for
  // instead of stripping it.
  const urlFilter = serializeExperienceFeedbackFilter(apiFilter);
  const urlView = summaryQuery.data ? view : selectedView;
  const urlSignature = `${urlFilter.toString()}|${urlView}|${bucket}`;
  const lastUrlSignature = useRef<string>("");
  useEffect(() => {
    if (!replaceSearch) return;
    if (lastUrlSignature.current === urlSignature) return;
    lastUrlSignature.current = urlSignature;
    const next = new URLSearchParams();
    urlFilter.forEach((value, key) => next.set(key, value));
    if (urlView !== "all") next.set("view", urlView);
    if (bucket !== "all") next.set("bucket", bucket);
    const ref = searchParams.get("ref");
    if (ref) next.set("ref", ref);
    replaceSearch(next);
    // searchParams is read only for `ref`; re-running on every searchParams
    // identity change would fight the URL update itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlSignature, replaceSearch]);

  // Every filter the list can narrow with, cleared in one go for the
  // no-matches empty state.
  const clearFilters = useCallback(() => {
    setBucket("all");
    setView("all");
    setFilter(EMPTY_EXPERIENCE_FEEDBACK_FILTER);
    setPage(1);
  }, []);

  const updateFilter = useCallback((next: ExperienceFeedbackFilter) => {
    // A personal view adds the viewer to the same set as explicit picks.
    // Keep the most recent choice instead of silently widening that set.
    if ((view === "mine_submitted" || view === "needs_verify") && next.submitterIds.length) {
      setView("all");
    }
    if (view === "pending" && next.assigneeIds.length) setView("all");
    setFilter(next);
    setPage(1);
  }, [view]);

  const { nameOf } = useFeedbackFilterOptions(
    wsId,
    filter.submitterIds.some((id) => id !== "me" && id !== "unassigned") ||
      filter.assigneeIds.some((id) => id !== "me" && id !== "unassigned"),
  );

  const filtered =
    bucket !== "all" || view !== "all" || experienceFeedbackFilterIsActive(filter);

  const handleToggleSort = useCallback((field: string) => {
    setSortField((prevField) => {
      if (prevField === field) {
        setSortDir((d) => (d === "asc" ? "desc" : "asc"));
        return prevField;
      }
      // Text fields read best A→Z first; time fields newest-first.
      setSortDir(field === "created_at" || field === "updated_at" ? "desc" : "asc");
      return field;
    });
    setPage(1);
  }, []);

  const openDetail = useCallback(
    (row: ExperienceFeedbackListItem, editing = false, tab: FeedbackDetailTab = "detail") => {
      setDetailEditing(editing);
      setDetailTab(tab);
      setDetailRef(row.display_id);
    },
    [],
  );

  const invalidateFeedback = useCallback(async () => {
    await refreshExperienceFeedback(queryClient, wsId);
  }, [queryClient, wsId]);

  // A failed write usually means the row is stale: refresh it so a retry
  // starts from the current state.
  const writeFailed = useCallback(
    (err: unknown, fallback: string) => {
      void invalidateFeedback();
      toast.error(feedbackWriteErrorMessage(err, { fallback, conflict: t(($) => $.feedback_board.conflict) }));
    },
    [invalidateFeedback, t],
  );

  const transitionStatusMutation = useMutation({
    mutationFn: ({
      row,
      choice,
    }: {
      row: ExperienceFeedbackListItem;
      choice: { to_status: string; action: string; handler_type?: string; handler_id?: string; note?: string };
    }) =>
      api.transitionExperienceFeedback(wsId, row.display_id, {
        action: choice.action,
        to_status: choice.to_status,
        handler_type: choice.handler_type,
        handler_id: choice.handler_id,
        ...(choice.note ? { note: choice.note } : {}),
      }),
    onSuccess: async () => {
      await invalidateFeedback();
      toast.success(t(($) => $.feedback_ui.toast.status_updated));
    },
    onError: (err) => writeFailed(err, t(($) => $.feedback_ui.toast.status_failed)),
  });
  const { mutate: transitionStatus } = transitionStatusMutation;

  const assignMutation = useMutation({
    mutationFn: ({
      row,
      handler,
    }: { row: ExperienceFeedbackListItem; handler: { type: "member"; id: string } }) =>
      api.transitionExperienceFeedback(wsId, row.display_id, {
        action: "set_handler",
        handler_type: handler.type,
        handler_id: handler.id,
      }),
    onSuccess: async () => {
      await invalidateFeedback();
      toast.success(t(($) => $.feedback_ui.toast.handler_updated));
    },
    onError: (err) => writeFailed(err, t(($) => $.feedback_ui.toast.assign_failed)),
  });
  const { mutate: assignHandler } = assignMutation;

  const linkMutation = useMutation({
    mutationFn: ({
      row,
      issue,
    }: {
      row: ExperienceFeedbackListItem;
      issue: LinkedIssueChoice | null;
    }) =>
      api.transitionExperienceFeedback(wsId, row.display_id, {
        action: issue?.action ?? "link_issue",
        issue_id: issue?.id ?? "",
      }),
    onSuccess: async (_data, { issue }) => {
      await invalidateFeedback();
      toast.success(
        issue && issue.action !== "remove_issue"
          ? t(($) => $.feedback_ui.toast.linked)
          : t(($) => $.feedback_ui.toast.unlinked),
      );
    },
    onError: (err) => writeFailed(err, t(($) => $.feedback_ui.toast.link_failed)),
  });
  const { mutate: linkIssue } = linkMutation;

  const deleteMutation = useMutation({
    mutationFn: (row: ExperienceFeedbackListItem) => api.deleteExperienceFeedback(wsId, row.display_id),
    onSuccess: async (_data, row) => {
      if (detailRef === row.display_id) setDetailRef(null);
      await invalidateFeedback();
      toast.success(t(($) => $.feedback_ui.toast.deleted));
    },
    onError: (err) => writeFailed(err, t(($) => $.feedback_ui.toast.delete_failed)),
  });
  const { mutate: deleteFeedback } = deleteMutation;

  // A handover reads the detail and projects before the create-issue modal
  // opens; the ref drops repeat clicks before the disabled state renders.
  const [handoverPending, setHandoverPending] = useState(false);
  const handoverInFlight = useRef(false);
  const handleHandover = useCallback(
    async (row: ExperienceFeedbackListItem) => {
      if (handoverInFlight.current) return;
      handoverInFlight.current = true;
      setHandoverPending(true);
      try {
        await openExperienceFeedbackHandover({
          queryClient,
          workspaceId: wsId,
          row,
          sceneLine: sceneLineFor(row.scene_key),
          onLinked: invalidateFeedback,
          t,
        });
      } catch {
        toast.error(t(($) => $.feedback_ui.toast.handover_failed));
      } finally {
        handoverInFlight.current = false;
        setHandoverPending(false);
      }
    },
    [queryClient, wsId, sceneLineFor, invalidateFeedback, t],
  );

  const handleTransitionStatus = useCallback(
    (row: ExperienceFeedbackListItem, choice: { to_status: string; action: string }) => {
      if (choice.action === "decline") {
        setDeclineTarget(row);
        return;
      }
      // Closing a feedback after verification asks for confirmation, as the
      // detail sheet does.
      if (choice.action === "verify_pass") {
        setVerifyPassTarget(row);
        return;
      }
      // A verification reject needs a note, which only the detail sheet's
      // verification section collects.
      if (choice.action === "verify_reject") {
        setWorkflowRef(null);
        openDetail(row, false, "comments");
        return;
      }
      transitionStatus({ row, choice });
    },
    [transitionStatus, openDetail],
  );

  // A row that left the list (deleted, or moved out of the current view)
  // closes the dialog for good instead of reopening if it comes back.
  useEffect(() => {
    if (!workflowRef || !listQuery.data) return;
    if (!listQuery.data.items.some((item) => item.display_id === workflowRef)) setWorkflowRef(null);
  }, [workflowRef, listQuery.data]);

  const handleViewWorkflow = useCallback((row: ExperienceFeedbackListItem) => {
    setWorkflowRef(row.display_id);
  }, []);

  const handleDelete = useCallback(
    (row: ExperienceFeedbackListItem, onDone?: () => void) => {
      deleteFeedback(row, { onSettled: () => onDone?.() });
    },
    [deleteFeedback],
  );

  const handleLink = useCallback(
    (row: ExperienceFeedbackListItem, issue: LinkedIssueChoice | null) => {
      linkIssue({ row, issue });
    },
    [linkIssue],
  );

  const handleAssign = useCallback(
    (row: ExperienceFeedbackListItem, handler: { type: "member"; id: string }) => {
      assignHandler({ row, handler });
    },
    [assignHandler],
  );

  // The list memoizes its columns on these props; inline objects and
  // closures would rebuild every row on each keystroke or refetch.
  const handleCreate = useCallback(() => setCreateOpen(true), []);
  const handleEditRow = useCallback(
    (row: ExperienceFeedbackListItem) => openDetail(row, true),
    [openDetail],
  );
  const submitterFilter = useMemo(
    () => ({
      wsId,
      selected: filter.submitterIds,
      onChange: (submitterIds: string[]) => updateFilter({ ...filter, submitterIds }),
    }),
    [wsId, filter, updateFilter],
  );
  const assigneeFilter = useMemo(
    () => ({
      wsId,
      selected: filter.assigneeIds,
      onChange: (assigneeIds: string[]) => updateFilter({ ...filter, assigneeIds }),
    }),
    [wsId, filter, updateFilter],
  );
  const linkedStatusFilter = useMemo(
    () => ({
      wsId,
      selected: filter.linkedIssueStatuses,
      onChange: (linkedIssueStatuses: string[]) => updateFilter({ ...filter, linkedIssueStatuses }),
    }),
    [wsId, filter, updateFilter],
  );
  const listSort = useMemo(
    () => ({ field: sortField, direction: sortDir, onToggle: handleToggleSort }),
    [sortField, sortDir, handleToggleSort],
  );

  if (!enabled) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <FeedbackPageHeader />
        <CollectionPageState
          icon={FeedbackIcon}
          title={t(($) => $.feedback_board.hub)}
          description={t(($) => $.feedback_board.not_enabled)}
        />
      </div>
    );
  }

  const summary = summaryQuery.data;
  const list = listQuery.data;
  const workflowRow = workflowRef
    ? list?.items.find((item) => item.display_id === workflowRef) ?? null
    : null;
  // Source workspace options (with counts) come from the summary and are only returned
  // to hub members; everyone else sees no source filter at all.
  const sourceOptions = [
    { value: "", label: t(($) => $.feedback_counts.all) },
    ...(summary?.sources ?? []).map((source) => ({
      value: source.workspace_id,
      label: `${source.name || source.slug} (${source.count})`,
    })),
  ];
  const showSourceFilter = (summary?.sources ?? []).length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <FeedbackPageHeader />
      <PageIntro feature="feedback" />
      {/* The list fills what is left, but never less than a few rows: on a
          phone or in a short window this column scrolls instead. */}
      <div className={cn("@container/feedback flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-4", PAGE_GUTTER)}>
        <div className="flex flex-col gap-1">
          <p className="text-caption text-muted-foreground">{t(($) => $.feedback_board.scope)}</p>
          {summary?.hub_workspace_slug ? (
            <p className="text-caption text-muted-foreground">
              {t(($) => $.feedback_board.manage_in_hub)}{" "}
              <AppLink
                href={paths.workspace(summary.hub_workspace_slug).feedback()}
                className="text-info hover:underline"
              >
                {t(($) => $.feedback_board.open_hub)}
              </AppLink>
            </p>
          ) : null}
        </div>

        <FeedbackKpiStrip
          counts={{
            all: summary?.all ?? 0,
            accepted: summary?.accepted_bucket ?? 0,
            closed: summary?.closed_bucket ?? 0,
            pending_admin: isAdmin ? summary?.pending_for_admin ?? 0 : undefined,
            needs_verify: summary?.needs_verify_for_reporter ?? 0,
          }}
          selected={view === "all" ? bucket : view === "pending_admin" || view === "needs_verify" ? view : null}
          onSelect={(next) => {
            // The cards count the whole hub, unfiltered, so every card opens
            // exactly the set it counts: filters are cleared for all of them.
            if (next === "pending_admin" || next === "needs_verify") {
              setBucket("all");
              setView(next);
            } else {
              setBucket(next);
              setView("all");
            }
            setFilter(EMPTY_EXPERIENCE_FEEDBACK_FILTER);
            setPage(1);
          }}
        />

        <FeedbackToolbar
          view={view}
          isAdmin={isAdmin}
          typeKey={typeKey}
          titleSearch={titleSearch}
          onTitleSearchChange={(keyword) => updateFilter({ ...filter, keyword })}
          onViewChange={(next) => {
            if (next === "mine_submitted" || next === "needs_verify") {
              setFilter({ ...filter, submitterIds: [] });
            } else if (next === "pending") {
              setFilter({ ...filter, assigneeIds: [] });
            }
            setBucket("all");
            setView(next);
            setPage(1);
          }}
          onTypeChange={(next) => {
            updateFilter({ ...filter, types: next === "all" ? [] : [next] });
          }}
          sourceWorkspaceId={filter.sourceWorkspaceId}
          sourceOptions={showSourceFilter ? sourceOptions : []}
          onSourceChange={(next) => updateFilter({ ...filter, sourceWorkspaceId: next })}
          onCreate={() => setCreateOpen(true)}
          filterControl={
            <FeedbackAdvancedFilterPopover
              wsId={wsId}
              filter={filter}
              total={list?.total ?? 0}
              statusOptions={experienceFeedbackStatusOptions(t)}
              typeOptions={experienceFeedbackTypeOptions(t)}
              sourceOptions={showSourceFilter ? sourceOptions : []}
              activeFilterCount={experienceFeedbackFilterCount(filter)}
              onApply={(next) => updateFilter({ ...next, keyword: filter.keyword })}
              onReset={() =>
                updateFilter({
                  ...filter,
                  submitterIds: [],
                  assigneeIds: [],
                  statuses: [],
                  types: [],
                  createdFrom: "",
                  createdTo: "",
                  sourceWorkspaceId: "",
                  linkedIssueStatuses: [],
                })
              }
            />
          }
        />

        <FeedbackFilterChips
          filter={filter}
          memberName={nameOf}
          sourceOptions={showSourceFilter ? sourceOptions : []}
          onChange={updateFilter}
          onClearAll={clearFilters}
        />

        <div className="flex min-h-80 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-surface">
          {/* A failed (re)fetch with rows already loaded keeps showing them. Only
              a list that never loaded shows the error, and it stays inside the
              table so the toolbar, the filters that may have caused it and any
              open dialog remain mounted. */}
          {listQuery.isError && !list ? (
            <CollectionPageState
              icon={TriangleAlert}
              title={t(($) => $.feedback_board.hub)}
              description={t(($) => $.feedback_board.load_failed)}
              tone="destructive"
              actions={
                <>
                  <Button variant="outline" size="sm" onClick={() => void invalidateFeedback()}>
                    {tBoards(($) => $.retry)}
                  </Button>
                  {filtered ? (
                    <Button variant="ghost" size="sm" onClick={clearFilters}>
                      {tLayout(($) => $.collection.clear_filters)}
                    </Button>
                  ) : null}
                </>
              }
            />
          ) : (
            <ExperienceFeedbackList
              rows={list?.items ?? []}
              loading={listQuery.isLoading}
              totalInWorkspace={summary?.all ?? 0}
              filtered={filtered}
              hasSearch={titleSearch.trim() !== ""}
              onClearFilters={clearFilters}
              onCreate={handleCreate}
              onOpenRow={openDetail}
              onEditRow={handleEditRow}
              onDeleteRow={handleDelete}
              onAssignRow={handleAssign}
              onLinkRow={handleLink}
              onTransitionStatus={handleTransitionStatus}
              onViewWorkflow={handleViewWorkflow}
              onHandover={handleHandover}
              statusPending={transitionStatusMutation.isPending}
              handoverPending={handoverPending}
              deletePending={deleteMutation.isPending}
              submitterFilter={submitterFilter}
              assigneeFilter={assigneeFilter}
              linkedStatusFilter={linkedStatusFilter}
              sort={listSort}
              footer={
                list && list.total > 0 ? (
                  <TablePager
                    total={list.total}
                    page={page}
                    pageSize={pageSize}
                    pageSizeOptions={[10, 20, 50]}
                    className="border-t-0 bg-transparent px-0 py-0"
                    onPageChange={setPage}
                    onPageSizeChange={(size) => {
                      setPageSize(size);
                      setPage(1);
                    }}
                  />
                ) : undefined
              }
            />
          )}
        </div>
      </div>

      <FeedbackCreateDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        workspaceId={wsId}
        // The dialog stays mounted here, so its draft survives viewing a
        // similar feedback and is back when "New feedback" is opened again.
        keepsDraftOnExisting
        onExisting={(ref) => {
          setDetailEditing(false);
          setDetailTab("detail");
          setDetailRef(ref);
        }}
      />
      <FeedbackDetailSheet
        workspaceId={wsId}
        refId={detailRef}
        initialEditing={detailEditing}
        initialTab={detailTab}
        onClose={closeDetail}
      />
      <FeedbackWorkflowDialog
        row={workflowRow}
        open={!!workflowRow}
        onOpenChange={(open) => {
          if (!open) setWorkflowRef(null);
        }}
        pending={transitionStatusMutation.isPending}
        onTransitionStatus={(choice) => {
          if (!workflowRow) return;
          handleTransitionStatus(workflowRow, choice);
        }}
      />
      <FeedbackDeclineConfirmDialog
        target={declineTarget}
        open={!!declineTarget}
        onOpenChange={(open) => {
          if (!open) setDeclineTarget(null);
        }}
        onConfirm={(note) => {
          if (!declineTarget) return;
          const row = declineTarget;
          // Stay open until the decline lands, so a failed request keeps the
          // typed reason; the mutation's own onError reports the failure.
          transitionStatusMutation
            .mutateAsync({ row, choice: { to_status: "declined", action: "decline", note } })
            .then(
              () => setDeclineTarget((current) => (current?.display_id === row.display_id ? null : current)),
              () => {},
            );
        }}
        pending={transitionStatusMutation.isPending}
      />
      <FeedbackVerifyPassConfirmDialog
        target={verifyPassTarget}
        open={!!verifyPassTarget}
        onOpenChange={(open) => {
          if (!open) setVerifyPassTarget(null);
        }}
        onConfirm={() => {
          if (!verifyPassTarget) return;
          const row = verifyPassTarget;
          setVerifyPassTarget(null);
          transitionStatusMutation.mutate({ row, choice: { to_status: "closed", action: "verify_pass" } });
        }}
        pending={transitionStatusMutation.isPending}
      />
    </div>
  );
}
