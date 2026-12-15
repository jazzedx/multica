"use client";

import { useMemo, useState } from "react";
import type { IssueWorkflow, Project } from "@multica/core/types";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@multica/ui/components/ui/collapsible";
import { ChevronDown } from "@multica/ui/icons";
import type { CollaborationIndex } from "../boards-model";
import { useWorkspaceId } from "@multica/core/hooks";
import { useStatusLabel } from "../../issues/utils/status-label";
import { useBoardsT } from "../i18n";
import { filteredTaskRows, type IssueProjectLookup, type WorkflowScope } from "./task-board-scope";
import { formatWaitSpan, waitMsSince } from "./task-board-format";
import { formatTaskRelay } from "./task-relay-text";
import { TablePager } from "../../common/table-pager";

const STALE_MS = 48 * 60 * 60 * 1000;
const STALE_PAGE_SIZES = [10, 20, 50] as const;

export function TaskStaleSection({
  index,
  scope,
  workflows,
  projects,
  projectIdOf,
  nowIso,
  onOpenIssue,
}: {
  index: CollaborationIndex;
  scope: WorkflowScope;
  workflows: readonly IssueWorkflow[] | undefined;
  projects: readonly Pick<Project, "id" | "workflow_id">[] | undefined;
  projectIdOf?: IssueProjectLookup;
  nowIso: string;
  onOpenIssue: (issueId: string) => void;
}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId() ?? "";
  const statusLabel = useStatusLabel(wsId);
  const [page, setPage] = useState(0);
  const [perPage, setPerPage] = useState<(typeof STALE_PAGE_SIZES)[number]>(10);

  const rows = useMemo(() => {
    const scoped = filteredTaskRows(index, scope, workflows, projects, projectIdOf);
    return scoped
      .filter((row) => {
        if (row.issue.status_category === "done" || row.standing === "done") return false;
        if (!row.lastActivity) return false;
        return waitMsSince(row.lastActivity, nowIso) >= STALE_MS;
      })
      .map((row) => ({
        row,
        staleMs: waitMsSince(row.lastActivity, nowIso),
      }))
      .sort((a, b) => b.staleMs - a.staleMs);
  }, [index, nowIso, projectIdOf, projects, scope, workflows]);

  const pageCount = Math.max(1, Math.ceil(rows.length / perPage));
  const safePage = Math.min(page, pageCount - 1);
  const pageRows = rows.slice(safePage * perPage, safePage * perPage + perPage);

  return (
    <Collapsible className="overflow-hidden rounded-xl border bg-card" defaultOpen={false}>
      <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left hover:bg-surface-hover">
        <span>
          <span className="text-label font-semibold">{t(($) => $.task.stale.title)}</span>
          <span className="ml-2 text-caption font-normal text-muted-foreground">{t(($) => $.task.stale.cap)}</span>
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t px-4 py-3">
        {rows.length === 0 ? (
          <p className="py-6 text-center text-caption text-muted-foreground">{t(($) => $.task.stale.empty)}</p>
        ) : (
          <>
          <ul className="m-0 list-none space-y-0 p-0">
            {pageRows.map(({ row, staleMs }) => {
              const relay = formatTaskRelay(t, row, row.standing, nowIso);
              return (
                <li key={row.id} className="border-b border-border last:border-b-0">
                  <button
                    type="button"
                    className="flex w-full min-h-12 flex-wrap items-center gap-x-2 gap-y-1 py-2.5 text-left hover:bg-surface-hover"
                    onClick={() => onOpenIssue(row.id)}
                  >
                    <span className="font-mono text-caption font-semibold tabular-nums text-foreground">
                      {row.issue.identifier}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">
                      {row.issue.title}
                    </span>
                    <span className="text-caption text-muted-foreground">{statusLabel(row.issue.status)}</span>
                    <span className="font-mono text-caption font-semibold tabular-nums text-warning">
                      {formatWaitSpan(staleMs)}
                    </span>
                    <span className="w-full truncate text-caption text-muted-foreground">{relay}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <TablePager
            className="mt-3 border-t border-border pt-3"
            page={safePage + 1}
            pageSize={perPage}
            total={rows.length}
            pageSizeOptions={STALE_PAGE_SIZES}
            onPageChange={(next) => setPage(next - 1)}
            onPageSizeChange={(size) => {
              setPerPage(size as (typeof STALE_PAGE_SIZES)[number]);
              setPage(0);
            }}
            ariaLabel={t(($) => $.task.stale.pager_label)}
          />
          </>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}