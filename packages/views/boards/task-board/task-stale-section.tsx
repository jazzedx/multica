"use client";

import { useMemo, useState } from "react";
import type { TaskRow } from "../boards-model";
import { BoardAccordionSection } from "../board-accordion-section";
import { useWorkspaceId } from "@multica/core/hooks";
import { useStatusLabel } from "../../issues/utils/status-label";
import { useBoardsT } from "../i18n";
import { isStaleTask } from "./task-flow-stats";
import { formatWaitSpan, waitMsSince } from "./task-board-format";
import { formatTaskRelay } from "./task-relay-text";
import { TablePager } from "../../common/table-pager";

const STALE_PAGE_SIZES = [10, 20, 50] as const;

export function TaskStaleSection({
  scoped,
  nowIso,
  onOpenIssue,
}: {
  scoped: TaskRow[];
  nowIso: string;
  onOpenIssue: (issueId: string) => void;
}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId() ?? "";
  const statusLabel = useStatusLabel(wsId);
  const [page, setPage] = useState(0);
  const [perPage, setPerPage] = useState<(typeof STALE_PAGE_SIZES)[number]>(10);

  const rows = useMemo(() => {
    return scoped
      .filter((row) => isStaleTask(row, nowIso))
      .map((row) => ({
        row,
        staleMs: waitMsSince(row.lastActivity, nowIso),
      }))
      .sort((a, b) => b.staleMs - a.staleMs);
  }, [scoped, nowIso]);

  const pageCount = Math.max(1, Math.ceil(rows.length / perPage));
  const safePage = Math.min(page, pageCount - 1);
  const pageRows = rows.slice(safePage * perPage, safePage * perPage + perPage);

  return (
    <BoardAccordionSection
      title={t(($) => $.task.stale.title)}
      highlight={t(($) => $.task.stale.cap)}
      testId="stale"
      contentClassName="px-4 py-3"
    >
      {rows.length === 0 ? (
        <p className="py-6 text-center text-caption text-muted-foreground">
          {t(($) => $.task.stale.empty)}
        </p>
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
                    <span className="font-mono text-caption font-medium tabular-nums text-foreground">
                      {row.issue.identifier}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">
                      {row.issue.title}
                    </span>
                    <span className="text-caption text-muted-foreground">
                      {statusLabel(row.issue.status)}
                    </span>
                    <span className="font-mono text-caption font-medium tabular-nums text-warning">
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
    </BoardAccordionSection>
  );
}
