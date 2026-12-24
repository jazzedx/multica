"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { toast } from "sonner";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { CSS } from "@dnd-kit/utilities";
import { Folder, FolderKanban, FolderMinus, FolderOpen, Plus } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { IconButton } from "@multica/ui/components/common/icon-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { projectMoveMayHandOff, resolveProjectWorkflow, useIssueWorkflows } from "@multica/core/issue-workflows";
import { useMoveProjectIssue, useUpdateIssue } from "@multica/core/issues/mutations";
import { issueKeys, issueTableFacetsOptions, sidebarIssuesOptions } from "@multica/core/issues/queries";
import { filterDependencyState, statusCatalogSource } from "@multica/core/issues/surface/filter-dependency";
import {
  NO_PROJECT_FACET_KEY,
  NO_PROJECT_ORDER_ID,
  NO_PROJECT_SIDEBAR_SOURCE,
  SIDEBAR_FIRST_PAGE,
  noProjectCountRequest,
  noProjectSidebarRequest,
  projectSidebarRequest,
  projectSidebarSource,
  type SidebarIssuesRequest,
} from "@multica/core/issues/sidebar-list";
import { useSidebarProjectPrefs, useUpdateSidebarProjectPrefs } from "@multica/core/issues/sidebar-project-prefs";
import { openCreateIssueWithPreference } from "@multica/core/issues/stores/create-mode-store";
import { useSidebarKeptStore } from "@multica/core/issues/stores/sidebar-kept-store";
import { useSidebarTreeStore, type SidebarIssueSettings, type SidebarLocateRequest } from "@multica/core/issues/stores/sidebar-tree-store";
import { useModalStore } from "@multica/core/modals";
import { useWorkspacePaths } from "@multica/core/paths";
import {
  projectFolderTreeKey,
  sidebarProjectRowIds,
  sidebarProjectRows,
  type SidebarFolderChild,
  type SidebarFolderRow,
  type SidebarProjectRow,
} from "@multica/core/projects/folder-tree";
import type { Issue, ListIssuesResponse, Project } from "@multica/core/types";
import { useT } from "../../i18n";
import {
  PANEL_ROW_CLASS,
  PanelCount,
  PanelDisclosure,
  PanelLink,
  PanelList,
  PanelSection,
  isPathWithin,
  panelRowStateClass,
} from "../panel-nav";
import { ProjectIcon } from "../../projects/components/project-icon";
import { ProjectMenu } from "../../projects/components/project-row-actions";
import { getProjectFoldersExtension, useProjectFolders, type ProjectFolders } from "../../extensions";
import { shouldOpenRowMenu, useRowMenu } from "../../common/point-menu";
import { CollectionRowContext } from "../collection-list/row-context";
import { useDragClickGuard } from "../use-drag-click-guard";
import { ProjectsSectionSettings, SECTION_SETTINGS_REVEAL_CLASS } from "./sidebar-settings";
import { PrivateProjectLock, SidebarIssueList, TreeRow, TreeToggleRow } from "./sidebar-tree";
import { WorkflowHandoffConfirmDialog } from "../../workflows/handoff-confirm-dialog";
import { IssueMoveConfirmDialog } from "../../projects/components/issue-move-confirm-dialog";
import { IssueDragOverlay } from "./issue-drag-overlay";
import { isIssueDragId, issueIdFromDragId } from "./issue-drag";

const DRAG_MODIFIERS = [restrictToVerticalAxis, restrictToFirstScrollableAncestor];

function useExpanded(key: string) {
  const expanded = useSidebarTreeStore((s) => s.expanded.includes(key));
  const setExpanded = useSidebarTreeStore((s) => s.setExpanded);
  return [expanded, (next: boolean) => setExpanded(key, next)] as const;
}

function usePrefetch(wsId: string, source: string, request: SidebarIssuesRequest | null | undefined) {
  const qc = useQueryClient();
  return () => {
    if (request) void qc.prefetchQuery(sidebarIssuesOptions(wsId, source, request, SIDEBAR_FIRST_PAGE));
  };
}

export interface IssueInTree {
  /** `null` when no expanded row lists the issue. */
  issueId: string | null;
  /** The sidebar sources of the expanded rows that list or keep it. */
  sources: readonly string[];
}

const NOT_IN_TREE: IssueInTree = { issueId: null, sources: [] };

function hasPrefix(key: readonly unknown[], prefix: readonly unknown[]): boolean {
  return prefix.every((part, i) => key[i] === part);
}

/**
 * Whether a cache entry can change `useIssueInTree`'s answer: a sidebar list,
 * or the detail of an issue a list keeps.
 */
function readsIntoTree(wsId: string, key: readonly unknown[]): boolean {
  if (hasPrefix(key, issueKeys.sidebarAll(wsId))) return true;
  const detail = issueKeys.detail(wsId, "");
  if (key.length !== detail.length || !hasPrefix(key, detail.slice(0, -1))) return false;
  const id = key[detail.length - 1];
  return Object.values(useSidebarKeptStore.getState().held).some((held) => held.id === id);
}

/**
 * Where the expanded rows list or keep the issue under `ref` — its UUID, or
 * an identifier like `MUL-123` matched case-insensitively as the server does.
 */
export function useIssueInTree(wsId: string, ref: string | null): IssueInTree {
  const qc = useQueryClient();
  const cache = qc.getQueryCache();
  const subscribe = useCallback(
    (onChange: () => void) => {
      // Only events on the entries the answer reads. Opening an issue mounts
      // hundreds of observers elsewhere in the cache, and rescanning the
      // whole cache for each of them blocked the main thread for seconds,
      // more the longer the session had filled the cache (MUL-9375).
      const unsubscribeCache = cache.subscribe((event) => {
        if (readsIntoTree(wsId, event.query.queryKey)) onChange();
      });
      const unsubscribeKept = useSidebarKeptStore.subscribe(onChange);
      return () => {
        unsubscribeCache();
        unsubscribeKept();
      };
    },
    [cache, wsId],
  );
  // The snapshot is a string so an unchanged answer compares equal.
  const snapshot = useSyncExternalStore(subscribe, () => {
    if (!ref) return "";
    const identifier = ref.toUpperCase();
    const matches = (issue: Issue) => issue.id === ref || issue.identifier.toUpperCase() === identifier;
    const sourceAt = issueKeys.sidebarAll(wsId).length;
    const shown = (queryKey: readonly unknown[]) =>
      cache.findAll({ queryKey }).filter((query) => query.getObserversCount() > 0);
    let issueId: string | null = null;
    const sources = new Set<string>();
    for (const query of shown(issueKeys.sidebarAll(wsId))) {
      const issue = (query.state.data as ListIssuesResponse | undefined)?.issues?.find(matches);
      if (!issue) continue;
      issueId = issue.id;
      sources.add(String(query.queryKey[sourceAt]));
    }
    // A shown list keeps the open issue its query dropped (`useKeptActiveItem`).
    for (const [list, held] of Object.entries(useSidebarKeptStore.getState().held)) {
      const issue = qc.getQueryData<Issue>(issueKeys.detail(wsId, held.id));
      if (!issue || !matches(issue) || shown([...issueKeys.sidebarAll(wsId), list]).length === 0) continue;
      issueId = issue.id;
      sources.add(list);
    }
    return issueId ? [issueId, ...sources].join("\n") : "";
  });
  return useMemo(() => {
    if (!snapshot) return NOT_IN_TREE;
    const [issueId, ...sources] = snapshot.split("\n");
    return { issueId: issueId!, sources };
  }, [snapshot]);
}

/**
 * The issue the sidebar currently lists under `issueId`, or undefined once a
 * refresh dropped it: a drag that started before the row went away writes
 * nothing.
 */
function findListedIssue(qc: QueryClient, wsId: string, issueId: string): Issue | undefined {
  for (const [, data] of qc.getQueriesData<ListIssuesResponse>({ queryKey: issueKeys.sidebarAll(wsId) })) {
    const issue = data?.issues?.find((row) => row.id === issueId);
    if (issue) return issue;
  }
  return undefined;
}

interface PendingMove {
  issue: Issue;
  /** The target project; null when the move clears the project. */
  project: Project | null;
  /** The target project's workflow may hand the issue off, so that dialog confirms. */
  handoff: boolean;
}

interface ProjectsSectionProps {
  wsId: string;
  userId: string | undefined;
  pathname: string;
  /** Already filtered and ordered by the section's settings. */
  projects: readonly Project[];
  totalProjects: number;
  plainRowsLit: boolean;
  activeIssueId: string | null;
  /** The issue the panel keeps listed when its list's first page omits it. */
  openIssueId: string | null;
  /** The one list that lights the open issue. */
  litSource: string | null;
  /** The row, a project's or "No project", that marks the open issue no list shows. */
  locatedSource: string | null;
  /** What "Show in sidebar" last found on this page: marked in its list, not lit. */
  located?: SidebarLocateRequest | null;
}

export function ProjectsSection({
  wsId,
  userId,
  pathname,
  projects,
  totalProjects,
  plainRowsLit,
  activeIssueId,
  openIssueId,
  litSource,
  locatedSource,
  located = null,
}: ProjectsSectionProps) {
  const { t } = useT("layout");
  const p = useWorkspacePaths();
  const qc = useQueryClient();
  const collapsed = useSidebarTreeStore((s) => s.projectsCollapsed);
  const setCollapsed = useSidebarTreeStore((s) => s.setProjectsCollapsed);
  const setExpanded = useSidebarTreeStore((s) => s.setExpanded);
  const locate = useSidebarTreeStore((s) => s.locate);
  const { projectSettings, issueSettings, projectOrder } = useSidebarProjectPrefs(wsId);
  const updatePrefs = useUpdateSidebarProjectPrefs(wsId);
  const folders = useProjectFolders(wsId);
  const foldersExtension = getProjectFoldersExtension();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const { arm: armClickGuard, release: releaseClickGuard } = useDragClickGuard();
  const { workflows } = useIssueWorkflows(wsId);
  const { mutateAsync: updateIssue } = useUpdateIssue();
  const { mutateAsync: moveProjectIssue } = useMoveProjectIssue();
  const [draggedIssue, setDraggedIssue] = useState<Issue | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [pendingMove, setPendingMove] = useState<PendingMove | null>(null);
  const rows = useMemo(
    () => sidebarProjectRows(projects, folders.folders, folders.folderOf, projectSettings, projectOrder),
    [projects, folders.folders, folders.folderOf, projectSettings, projectOrder],
  );
  const topIds = useMemo(() => rows.map((row) => row.id), [rows]);
  const placement = useMemo(() => projectRowPlacement(rows), [rows]);
  const collisionDetection = useMemo<CollisionDetection>(() => {
    const projectsCollision = projectCollisionDetection(placement, folders.canFile);
    return (args) => {
      if (!isIssueDragId(String(args.active.id))) return projectsCollision(args);
      // An issue lands on a project row (or "No project") to change project,
      // or on an unpinned issue row of its own project to take its place.
      // Anywhere else the overlay shows it cannot be dropped here.
      const dragged = args.active.data.current?.issue as Issue | undefined;
      const draggedProjectId = dragged?.project_id ?? null;
      return pointerWithin({
        ...args,
        droppableContainers: args.droppableContainers.filter((container) => {
          const id = String(container.id);
          if (id === NO_PROJECT_ORDER_ID || placement.get(id)?.kind === "project") return true;
          if (!draggedProjectId || id === String(args.active.id) || !isIssueDragId(id)) return false;
          if (container.disabled) return false;
          return container.data.current?.projectId === draggedProjectId;
        }),
      });
    };
  }, [placement, folders.canFile]);
  const activeProjectId = plainRowsLit
    ? (projects.find((project) => isPathWithin(pathname, p.projectDetail(project.id)))?.id ?? null)
    : null;

  // "Show in sidebar" on an issue opens the folders its project sits in.
  useEffect(() => {
    if (!locate) return;
    const path = folderPathTo(rows, (project) => projectSidebarSource(project.id) === locate.source);
    for (const folderId of path) setExpanded(projectFolderTreeKey(folderId), true);
  }, [locate, rows, setExpanded]);

  const { canFile, moveProject } = folders;

  const dropIssue = useCallback(
    (issueId: string, overId: string | null) => {
      if (!overId) return;
      const project = overId === NO_PROJECT_ORDER_ID ? null : (projects.find((row) => row.id === overId) ?? undefined);
      if (project === undefined) return;
      // Read the issue as the sidebar lists it now: a refresh that dropped or
      // moved the row mid-drag leaves nothing to move.
      const issue = findListedIssue(qc, wsId, issueId);
      if (!issue) return;
      if ((issue.project_id ?? null) === (project?.id ?? null)) return;
      const handoff = !!project && projectMoveMayHandOff(resolveProjectWorkflow(workflows, project), issue.status);
      setPendingMove({ issue, project, handoff });
    },
    [projects, workflows, qc, wsId],
  );

  const finishIssueDrag = useCallback(() => {
    setDraggedIssue(null);
    setDragOverId(null);
  }, []);

  const onDragStart = useCallback(
    (event: DragStartEvent) => {
      armClickGuard();
      const issue = event.active.data.current?.issue as Issue | undefined;
      if (isIssueDragId(String(event.active.id)) && issue) setDraggedIssue(issue);
    },
    [armClickGuard],
  );

  const onDragOver = useCallback((event: DragOverEvent) => {
    setDragOverId(event.over ? String(event.over.id) : null);
  }, []);

  const onDragCancel = useCallback(() => {
    releaseClickGuard();
    setDraggedIssue(null);
    setDragOverId(null);
  }, [releaseClickGuard]);

  const applyMove = useCallback(
    (move: PendingMove, stopPreviousRuns = false) => {
      setPendingMove(null);
      const updates = move.project
        ? {
            project_id: move.project.id,
            ...(move.handoff
              ? {
                  enter_workflow_step: true,
                  ...(stopPreviousRuns ? { stop_previous_assignee_runs: true } : {}),
                }
              : {}),
          }
        : { project_id: null };
      // The dialog closes before the request settles, so the toast follows the promise.
      void updateIssue({ id: move.issue.id, ...updates }).then(
        () => {},
        () => toast.error(t(($) => $.panels.work.issue_move_failed)),
      );
    },
    [updateIssue, t],
  );

  const dragTargetLabel = useMemo(() => {
    if (!draggedIssue || dragOverId === null) return null;
    if (dragOverId === NO_PROJECT_ORDER_ID) return t(($) => $.panels.work.issue_move_confirm_no_project);
    if (isIssueDragId(dragOverId)) return t(($) => $.panels.work.issue_reorder);
    const project = projects.find((row) => row.id === dragOverId);
    return project ? t(($) => $.panels.work.issue_move_confirm, { project: project.title }) : null;
  }, [draggedIssue, dragOverId, projects, t]);

  // Drops one project issue onto another: the moved issue takes the target's
  // place, either above or below it. The list is updated first and rolled
  // back if the server refuses (409 when the order changed meanwhile).
  const reorderProjectIssue = useCallback(
    (issueId: string, overIssueId: string) => {
      const issue = findListedIssue(qc, wsId, issueId);
      const overIssue = findListedIssue(qc, wsId, overIssueId);
      if (!issue || !overIssue || issue.id === overIssue.id) return;
      const projectId = issue.project_id;
      if (!projectId || overIssue.project_id !== projectId) return;
      // The order of pinned issues follows from when they were pinned, and
      // nothing drops onto them.
      if (issue.pinned_rank != null || overIssue.pinned_rank != null) return;
      const listKey = [...issueKeys.sidebarAll(wsId), projectSidebarSource(projectId)] as const;
      let current: string[] = [];
      for (const [, data] of qc.getQueriesData<ListIssuesResponse>({ queryKey: listKey })) {
        const ids = data?.issues?.map((row) => row.id) ?? [];
        if (ids.includes(issueId) && ids.includes(overIssueId)) {
          current = ids;
          break;
        }
      }
      const from = current.indexOf(issueId);
      const to = current.indexOf(overIssueId);
      if (from < 0 || to < 0) return;
      // Dragging down lands below the target, dragging up lands above it.
      const anchor = from < to ? { after_issue_id: overIssueId } : { before_issue_id: overIssueId };
      const snapshot = qc.getQueriesData<ListIssuesResponse>({ queryKey: listKey });
      qc.setQueriesData<ListIssuesResponse>({ queryKey: listKey }, (data) => {
        const ids = data?.issues?.map((row) => row.id) ?? [];
        if (!ids.includes(issueId) || !ids.includes(overIssueId)) return data;
        const byId = new Map(data!.issues.map((row) => [row.id, row]));
        return { ...data!, issues: arrayMove(ids, from, to).map((id) => byId.get(id)!) };
      });
      void moveProjectIssue({ projectId, issueId, ...anchor }).catch(() => {
        for (const [key, data] of snapshot) qc.setQueryData(key, data);
        toast.error(t(($) => $.panels.work.issue_order_failed));
      });
    },
    [qc, wsId, moveProjectIssue, t],
  );

  const onDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      releaseClickGuard();
      const activeId = String(active.id);
      if (isIssueDragId(activeId)) {
        const issue = active.data.current?.issue as Issue | undefined;
        const overId = over ? String(over.id) : null;
        finishIssueDrag();
        if (overId && isIssueDragId(overId)) {
          reorderProjectIssue(issue?.id ?? issueIdFromDragId(activeId), issueIdFromDragId(overId));
          return;
        }
        dropIssue(issue?.id ?? issueIdFromDragId(activeId), overId);
        return;
      }
      setDraggedIssue(null);
      setDragOverId(null);
      if (!over) return;
      const overId = String(over.id);
      const from = placement.get(activeId);
      if (!from) return;
      if (overId.startsWith(FOLDER_DROP_PREFIX)) {
        const folderId = overId.slice(FOLDER_DROP_PREFIX.length);
        if (canFile && from.kind === "project" && from.container !== folderId) moveProject(activeId, folderId);
        return;
      }
      if (activeId === overId) return;
      const to = placement.get(overId);
      if (!to) return;
      let order: string[];
      if (from.container === to.container) {
        order = reorderedRowIds(rows, from.container, activeId, overId);
      } else {
        if (from.kind !== "project" || (!canFile && to.container !== TOP_CONTAINER)) return;
        moveProject(activeId, to.container === TOP_CONTAINER ? null : to.container);
        order = sidebarProjectRowIds(rows).filter((id) => id !== activeId);
        order.splice(order.indexOf(overId), 0, activeId);
      }
      updatePrefs({
        // Rows the settings hide keep their relative place after the shown ones.
        projectOrder: [...order, ...projectOrder.filter((id) => !order.includes(id))],
        projectSettings: { ordering: "manual" },
      });
    },
    [rows, placement, projectOrder, releaseClickGuard, updatePrefs, canFile, moveProject, finishIssueDrag, dropIssue, reorderProjectIssue],
  );

  const isOpenProject = (project: Project) =>
    project.id === activeProjectId ||
    locatedSource === projectSidebarSource(project.id) ||
    located?.source === projectSidebarSource(project.id);

  const renderProject = (project: Project) => {
    const source = projectSidebarSource(project.id);
    return (
    <ProjectTreeItem
      key={project.id}
      wsId={wsId}
      userId={userId}
      project={project}
      active={activeProjectId === project.id}
      showCount={projectSettings.showCount}
      minimalIcon={projectSettings.minimalIcons}
      issueSettings={issueSettings}
      activeIssueId={litSource === source ? activeIssueId : null}
      openIssueId={openIssueId}
      locatedIssueId={located?.source === source ? located.issueId : null}
      located={locatedSource === source}
      dropTarget={draggedIssue !== null && dragOverId === project.id}
    />
    );
  };

  return (
    <>
    <PanelSection
      label={t(($) => $.nav.projects)}
      collapsed={collapsed}
      onCollapsedChange={setCollapsed}
      action={
        <>
          <ProjectsSectionSettings wsId={wsId} className={SECTION_SETTINGS_REVEAL_CLASS} />
          {foldersExtension ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <IconButton
                    label={t(($) => $.panels.work.new_project)}
                    size="icon-xs"
                    className="text-muted-foreground"
                  >
                    <Plus />
                  </IconButton>
                }
              />
              <DropdownMenuContent align="end" className="w-auto min-w-44">
                <DropdownMenuItem onClick={() => useModalStore.getState().open("create-project")}>
                  <FolderKanban className="size-3.5" />
                  {t(($) => $.panels.work.new_project)}
                </DropdownMenuItem>
                <foldersExtension.AddMenuItems />
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <IconButton
              label={t(($) => $.panels.work.new_project)}
              size="icon-xs"
              className="text-muted-foreground"
              onClick={() => useModalStore.getState().open("create-project")}
            >
              <Plus />
            </IconButton>
          )}
        </>
      }
    >
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        modifiers={DRAG_MODIFIERS}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <SortableContext items={topIds} strategy={verticalListSortingStrategy}>
          <PanelList>
            {rows.map((row) =>
              row.kind === "no_project" ? (
                <NoProjectTreeItem
                  key={row.id}
                  wsId={wsId}
                  userId={userId}
                  showCount={projectSettings.showCount}
                  issueSettings={issueSettings}
                  activeIssueId={litSource === NO_PROJECT_SIDEBAR_SOURCE ? activeIssueId : null}
                  openIssueId={openIssueId}
                  locatedIssueId={located?.source === NO_PROJECT_SIDEBAR_SOURCE ? located.issueId : null}
                  located={locatedSource === NO_PROJECT_SIDEBAR_SOURCE}
                  dropTarget={draggedIssue !== null && dragOverId === NO_PROJECT_ORDER_ID}
                />
              ) : row.kind === "folder" ? (
                <ProjectFolderTreeItem
                  key={row.id}
                  row={row}
                  folders={folders}
                  isOpenProject={isOpenProject}
                  renderProject={renderProject}
                />
              ) : (
                renderProject(row.project)
              ),
            )}
          </PanelList>
        </SortableContext>
        <DragOverlay dropAnimation={null}>
          {draggedIssue ? <IssueDragOverlay issue={draggedIssue} targetLabel={dragTargetLabel} /> : null}
        </DragOverlay>
      </DndContext>
      <PanelList className="mt-px">
        {totalProjects === 0 ? (
          <li>
            <button
              type="button"
              className={cn(
                PANEL_ROW_CLASS,
                panelRowStateClass(false),
                "w-full text-caption text-muted-foreground [&_svg]:size-4 [&_svg]:shrink-0",
              )}
              onClick={() => useModalStore.getState().open("create-project")}
            >
              <Plus aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-left">
                {t(($) => $.panels.work.new_project)}
              </span>
            </button>
          </li>
        ) : (
          <PanelLink
            href={p.projects()}
            icon={<span className="size-4" aria-hidden />}
            label={t(($) => $.panels.work.all_projects, { count: totalProjects })}
            active={pathname === p.projects()}
            className="text-caption"
          />
        )}
      </PanelList>
    </PanelSection>
    <IssueMoveConfirmDialog
      issue={pendingMove && !pendingMove.handoff ? { identifier: pendingMove.issue.identifier, title: pendingMove.issue.title } : null}
      fromProject={pendingMove?.issue.project_id ? (() => {
        const from = projects.find((row) => row.id === pendingMove.issue.project_id);
        return from ? { title: from.title } : null;
      })() : null}
      toProject={pendingMove && !pendingMove.handoff && pendingMove.project ? { title: pendingMove.project.title } : null}
      onCancel={() => setPendingMove(null)}
      onConfirm={() => pendingMove && applyMove(pendingMove)}
    />
    <WorkflowHandoffConfirmDialog
      issue={pendingMove?.handoff && pendingMove.project ? { id: pendingMove.issue.id, identifier: pendingMove.issue.identifier } : null}
      toStatus=""
      toProject={pendingMove?.handoff ? pendingMove.project : null}
      onCancel={() => setPendingMove(null)}
      onConfirm={({ stopPreviousRuns }) => pendingMove && applyMove(pendingMove, stopPreviousRuns)}
    />
    </>
  );
}

/** The sortable list a row sits in: the top level, or a folder's id. */
const TOP_CONTAINER = "top";
/** A folder row's drop target for filing a project in it, apart from its sortable id. */
const FOLDER_DROP_PREFIX = "folder-drop:";

interface ProjectRowPlace {
  kind: SidebarProjectRow<Project>["kind"];
  container: string;
}

function projectRowPlacement(rows: readonly SidebarProjectRow<Project>[]): Map<string, ProjectRowPlace> {
  const placement = new Map<string, ProjectRowPlace>();
  const place = (list: readonly SidebarProjectRow<Project>[], container: string) => {
    for (const row of list) {
      placement.set(row.id, { kind: row.kind, container });
      if (row.kind === "folder") place(row.children, row.id);
    }
  };
  place(rows, TOP_CONTAINER);
  return placement;
}

/** The manual order to save after moving `activeId` to `overId`'s place among `container`'s rows. */
function reorderedRowIds(
  rows: readonly SidebarProjectRow<Project>[],
  container: string,
  activeId: string,
  overId: string,
): string[] {
  const walk = (list: readonly SidebarProjectRow<Project>[], id: string): string[] => {
    let ordered = list;
    if (id === container) {
      const ids = list.map((row) => row.id);
      ordered = arrayMove([...list], ids.indexOf(activeId), ids.indexOf(overId));
    }
    return ordered.flatMap((row) => (row.kind === "folder" ? [row.id, ...walk(row.children, row.id)] : [row.id]));
  };
  return walk(rows, TOP_CONTAINER);
}

/** The folders, outermost first, down to the first project `match` accepts; empty when none does. */
function folderPathTo(rows: readonly SidebarProjectRow<Project>[], match: (project: Project) => boolean): string[] {
  for (const row of rows) {
    if (row.kind !== "folder") continue;
    if (row.children.some((child) => child.kind === "project" && match(child.project))) return [row.id];
    const inner = folderPathTo(row.children, match);
    if (inner.length > 0) return [row.id, ...inner];
  }
  return [];
}

function folderHolds(row: SidebarFolderRow<Project>, match: (project: Project) => boolean): boolean {
  return row.children.some((child) => (child.kind === "project" ? match(child.project) : folderHolds(child, match)));
}

/**
 * A project held over a folder row files into that folder, when filing is
 * allowed. Otherwise rows sort among their neighbours, and a project dropped
 * among another list's rows moves to that list. Folders and "No project"
 * stay among their siblings, and a project sorts within its own folder
 * without its folder row in the way.
 */
const projectCollisionDetection = (
  placement: ReadonlyMap<string, ProjectRowPlace>,
  canFile: boolean,
): CollisionDetection => (args) => {
  const from = placement.get(String(args.active.id));
  const isProject = from?.kind === "project";
  if (isProject && canFile) {
    const into = pointerWithin({
      ...args,
      droppableContainers: args.droppableContainers.filter(
        (container) =>
          String(container.id).startsWith(FOLDER_DROP_PREFIX) &&
          String(container.id) !== FOLDER_DROP_PREFIX + from.container,
      ),
    });
    if (into.length > 0) return into;
  }
  return closestCenter({
    ...args,
    droppableContainers: args.droppableContainers.filter((container) => {
      if (String(container.id).startsWith(FOLDER_DROP_PREFIX)) return false;
      if (!isProject) return placement.get(String(container.id))?.container === from?.container;
      return container.id !== from.container;
    }),
  });
};

/**
 * A folder of projects and subfolders: it only expands, and what it holds
 * sits under it on the same connector line as an expanded project's issues.
 */
function ProjectFolderTreeItem({
  row,
  folders,
  isOpenProject,
  renderProject,
}: {
  row: SidebarFolderRow<Project>;
  folders: ProjectFolders;
  /** The open project, or the one whose row marks the open issue. */
  isOpenProject: (project: Project) => boolean;
  renderProject: (project: Project) => ReactNode;
}) {
  const { t } = useT("layout");
  const { folder, children } = row;
  const extension = getProjectFoldersExtension();
  const FolderMenu = extension?.FolderMenu;
  const AddMenuItems = extension?.AddMenuItems;
  const listId = useId();
  const rowRef = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useExpanded(projectFolderTreeKey(folder.id));
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: folder.id });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: FOLDER_DROP_PREFIX + folder.id });
  const setRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      setActivatorNodeRef(node);
      setDropRef(node);
    },
    [setActivatorNodeRef, setDropRef],
  );
  const rowMenu = useRowMenu();
  const rowMenuContext = useMemo(
    () => ({ menu: rowMenu.menu, setMenu: rowMenu.setMenu }),
    [rowMenu.menu, rowMenu.setMenu],
  );
  const childIds = useMemo(() => children.map((child) => child.id), [children]);

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && SORTABLE_ROW_DRAGGING_CLASS)}
    >
      <TreeToggleRow
        ref={rowRef}
        rowRef={setRowRef}
        {...listeners}
        label={folder.name}
        icon={expanded ? <FolderOpen className="size-4 shrink-0" /> : <Folder className="size-4 shrink-0" />}
        located={!expanded && folderHolds(row, isOpenProject)}
        expanded={expanded}
        onExpandedChange={setExpanded}
        listId={listId}
        className={cn(isOver && "bg-nav-item-hover text-nav-item-hover-foreground ring-1 ring-surface-border")}
        onContextMenu={(event: MouseEvent) => {
          if (shouldOpenRowMenu(event)) rowMenu.openAtPointer(event);
        }}
        trailing={
          folders.canFile && (
            <span className="relative flex h-5 min-w-5 items-center justify-end">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <IconButton
                      label={folders.labels.addTo(folder.name)}
                      size="icon-xs"
                      className="absolute -right-2 z-10 text-muted-foreground opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [@media(pointer:coarse)]:opacity-100"
                      onPointerDown={(event) => event.stopPropagation()}
                    >
                      <Plus />
                    </IconButton>
                  }
                />
                <DropdownMenuContent align="end" className="w-auto min-w-44">
                  <DropdownMenuItem
                    onClick={() => useModalStore.getState().open("create-project", { folderId: folder.id })}
                  >
                    <FolderKanban className="size-3.5" />
                    {t(($) => $.panels.work.new_project)}
                  </DropdownMenuItem>
                  {AddMenuItems && <AddMenuItems parent={folder} />}
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          )
        }
      />
      {rowMenu.menu.point && FolderMenu && (
        <CollectionRowContext.Provider value={rowMenuContext}>
          <FolderMenu folder={folder} />
        </CollectionRowContext.Provider>
      )}
      <PanelDisclosure open={expanded}>
        {/* Same connector as an expanded project's issues, so the projects'
            icons sit on the folder's label column: 1px border + 5px + the
            row's 12px reaches the folder row's 12px + 16px icon + 10px gap. */}
        <SortableContext items={childIds} strategy={verticalListSortingStrategy}>
          <ul id={listId} className="ml-5 space-y-px border-l border-surface-border pl-1">
            {children.length === 0 ? (
              <li className="flex h-7 items-center px-3 text-caption text-faint-foreground">
                {folders.labels.empty}
              </li>
            ) : (
              children.map((child: SidebarFolderChild<Project>) =>
                child.kind === "folder" ? (
                  <ProjectFolderTreeItem
                    key={child.id}
                    row={child}
                    folders={folders}
                    isOpenProject={isOpenProject}
                    renderProject={renderProject}
                  />
                ) : (
                  renderProject(child.project)
                ),
              )
            )}
          </ul>
        </SortableContext>
      </PanelDisclosure>
    </li>
  );
}

const SORTABLE_ROW_DRAGGING_CLASS =
  "relative z-20 rounded-lg bg-surface-raised shadow-menu ring-1 ring-surface-border";

/** A project row a dragged issue hovers: the row it lands in. */
const DROP_TARGET_CLASS = "bg-nav-item-hover text-nav-item-hover-foreground ring-1 ring-surface-border";

/**
 * Issues outside every project, listed like a project's. No page shows them,
 * so the row only expands.
 */
function NoProjectTreeItem({
  wsId,
  userId,
  showCount,
  issueSettings,
  activeIssueId,
  openIssueId,
  locatedIssueId,
  located,
  dropTarget,
}: {
  wsId: string;
  userId: string | undefined;
  showCount: boolean;
  issueSettings: SidebarIssueSettings;
  activeIssueId: string | null;
  openIssueId: string | null;
  /** The issue "Show in sidebar" found here: its row is marked, or this one while closed. */
  locatedIssueId: string | null;
  located: boolean;
  /** A dragged issue hovers this row: it is the drop target. */
  dropTarget: boolean;
}) {
  const { t } = useT("layout");
  const listId = useId();
  const rowRef = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useExpanded(NO_PROJECT_SIDEBAR_SOURCE);
  const statusCatalog = useIssueStatuses(wsId);
  const catalogDependency = filterDependencyState(true, [statusCatalogSource(statusCatalog)]);
  const params = catalogDependency.unresolved
    ? undefined
    : noProjectSidebarRequest(issueSettings, statusCatalog.statuses, userId);
  const prefetch = usePrefetch(wsId, NO_PROJECT_SIDEBAR_SOURCE, params);
  const { data: count = 0 } = useQuery({
    ...issueTableFacetsOptions(wsId, noProjectCountRequest(statusCatalog.statuses)),
    enabled: showCount && !catalogDependency.unresolved,
    select: (data) =>
      data.facets[0]?.values.find((value) => value.key === NO_PROJECT_FACET_KEY)?.count ?? 0,
  });
  const label = t(($) => $.panels.work.no_project);
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: NO_PROJECT_ORDER_ID,
  });

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && SORTABLE_ROW_DRAGGING_CLASS)}
    >
      <TreeToggleRow
        ref={rowRef}
        rowRef={setActivatorNodeRef}
        {...listeners}
        label={label}
        icon={<FolderMinus className="size-4 shrink-0" />}
        located={located || (!expanded && locatedIssueId !== null)}
        expanded={expanded}
        onExpandedChange={setExpanded}
        listId={listId}
        onPrefetch={prefetch}
        className={cn(dropTarget && DROP_TARGET_CLASS)}
        trailing={
          <span className="relative flex h-5 min-w-5 items-center justify-end">
            {showCount && (
              <PanelCount
                value={count}
                className="transition-opacity group-focus-within/row:opacity-0 group-hover/row:opacity-0 [@media(pointer:coarse)]:opacity-0"
              />
            )}
            <IconButton
              label={t(($) => $.panels.work.new_issue_no_project)}
              size="icon-xs"
              className="absolute -right-2 z-10 text-muted-foreground opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100"
              onPointerDown={(event) => event.stopPropagation()}
              // Explicit: an unfinished draft's project must not fill in.
              onClick={() => openCreateIssueWithPreference({ project_id: null })}
            >
              <Plus />
            </IconButton>
          </span>
        }
      />
      <PanelDisclosure open={expanded}>
        <SidebarIssueList
          id={listId}
          wsId={wsId}
          source={NO_PROJECT_SIDEBAR_SOURCE}
          params={params}
          paramsError={catalogDependency.error}
          onRetry={catalogDependency.retry}
          activeIssueId={activeIssueId}
          openIssueId={openIssueId}
          locatedIssueId={locatedIssueId}
          ownsOpen={(issue) => !issue.project_id}
          draggable
          onCollapse={() => {
            setExpanded(false);
            rowRef.current?.focus();
          }}
        />
      </PanelDisclosure>
    </li>
  );
}

function ProjectTreeItem({
  wsId,
  userId,
  project,
  active,
  showCount,
  minimalIcon,
  issueSettings,
  activeIssueId,
  openIssueId,
  locatedIssueId,
  located,
  dropTarget,
}: {
  wsId: string;
  userId: string | undefined;
  project: Project;
  active: boolean;
  showCount: boolean;
  minimalIcon: boolean;
  issueSettings: SidebarIssueSettings;
  activeIssueId: string | null;
  openIssueId: string | null;
  /** The issue "Show in sidebar" found here: its row is marked, or this one while closed. */
  locatedIssueId: string | null;
  located: boolean;
  /** A dragged issue hovers this row: it is the drop target. */
  dropTarget: boolean;
}) {
  const { t } = useT("layout");
  const p = useWorkspacePaths();
  const listId = useId();
  const linkRef = useRef<HTMLAnchorElement>(null);
  const source = projectSidebarSource(project.id);
  const [expanded, setExpanded] = useExpanded(source);
  const statusCatalog = useIssueStatuses(wsId);
  const catalogDependency = filterDependencyState(true, [statusCatalogSource(statusCatalog)]);
  const params = catalogDependency.unresolved
    ? undefined
    : projectSidebarRequest(project.id, issueSettings, statusCatalog.statuses, userId);
  const prefetch = usePrefetch(wsId, source, params);

  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: project.id });
  // Right-click opens the projects page's row menu at the cursor. It mounts on
  // the first right-click, so idle rows hold no menu or its queries.
  const rowMenu = useRowMenu();
  const rowMenuContext = useMemo(
    () => ({ menu: rowMenu.menu, setMenu: rowMenu.setMenu }),
    [rowMenu.menu, rowMenu.setMenu],
  );

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && SORTABLE_ROW_DRAGGING_CLASS)}
    >
      <TreeRow
        ref={linkRef}
        rowRef={setActivatorNodeRef}
        {...listeners}
        href={p.projectDetail(project.id)}
        label={project.title}
        icon={
          project.icon && !minimalIcon ? (
            <ProjectIcon project={project} size="md" />
          ) : (
            <FolderKanban className="size-4 shrink-0" />
          )
        }
        active={active}
        emphasizeActiveLabel
        located={located || (!expanded && locatedIssueId !== null)}
        expanded={expanded}
        onExpandedChange={setExpanded}
        listId={listId}
        toggleLabel={t(($) => $.panels.work.project_issues, { name: project.title })}
        onPrefetch={prefetch}
        className={cn(dropTarget && DROP_TARGET_CLASS)}
        labelSuffix={project.visibility === "private" && <PrivateProjectLock />}
        onContextMenu={(event: MouseEvent) => {
          if (shouldOpenRowMenu(event)) rowMenu.openAtPointer(event);
        }}
        trailing={
          // The button takes the count's place on hover, so the row never reflows.
          <span className="relative flex h-5 min-w-5 items-center justify-end">
            {showCount && (
              <PanelCount
                value={project.issue_count - project.done_count}
                className="transition-opacity group-focus-within/row:opacity-0 group-hover/row:opacity-0 [@media(pointer:coarse)]:opacity-0"
              />
            )}
            <IconButton
              label={t(($) => $.panels.work.new_issue_in_project, { name: project.title })}
              size="icon-xs"
              className="absolute -right-2 z-10 text-muted-foreground opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => openCreateIssueWithPreference({ project_id: project.id })}
            >
              <Plus />
            </IconButton>
          </span>
        }
      />
      {rowMenu.menu.point && (
        <CollectionRowContext.Provider value={rowMenuContext}>
          <ProjectMenu
            project={project}
            triggerHidden
            leading={
              <DropdownMenuItem onClick={() => openCreateIssueWithPreference({ project_id: project.id })}>
                <Plus />
                {t(($) => $.panels.work.new_issue_here)}
              </DropdownMenuItem>
            }
          />
        </CollectionRowContext.Provider>
      )}
      <PanelDisclosure open={expanded}>
        <SidebarIssueList
          id={listId}
          wsId={wsId}
          source={source}
          params={params}
          paramsError={catalogDependency.error}
          onRetry={catalogDependency.retry}
          activeIssueId={activeIssueId}
          openIssueId={openIssueId}
          locatedIssueId={locatedIssueId}
          ownsOpen={(issue) => issue.project_id === project.id}
          draggable
          reorderable
          onCollapse={() => {
            setExpanded(false);
            linkRef.current?.focus();
          }}
        />
      </PanelDisclosure>
    </li>
  );
}
