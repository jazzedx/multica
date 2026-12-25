"use client";

import { type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { BoardTableScroll } from "../../boards/board-table-scroll";

const HEADER_CELL =
  "px-3.5 py-2.5 text-left text-caption font-medium text-muted-foreground";
const BODY_CELL = "px-3.5 py-3 align-middle border-b border-border text-body";

export type CollectionDataTableColumn<T> = {
  key: string;
  header: ReactNode;
  /** Col width for `table-fixed`, e.g. `w-[9%]` or `w-28`. */
  width: string;
  /**
   * Hide the whole column below a breakpoint. Written as full literal
   * classes so Tailwind sees them; the `<col>` needs `table-column` while
   * the cells need `table-cell`.
   */
  hideBelow?: "sm" | "md" | "lg" | "xl" | "2xl";
  align?: "left" | "right";
  /** Let a long header wrap onto a second line instead of truncating. */
  headerWrap?: boolean;
  /** Extra classes on every body cell of this column, e.g. `relative p-0`
   *  when the cell content itself fills the whole cell as a click target. */
  cellClassName?: string;
  /** Sort field this column's header toggles. */
  sortKey?: string;
  cell: (row: T) => ReactNode;
};

export type CollectionDataTableSortDirection = "asc" | "desc";

export interface CollectionDataTableSort {
  field: string;
  direction: CollectionDataTableSortDirection;
  /** Header click: flips direction on the active field, else switches field. */
  onToggle: (field: string) => void;
}

const HIDE_COL_BELOW = {
  sm: "hidden sm:table-column",
  md: "hidden md:table-column",
  lg: "hidden lg:table-column",
  xl: "hidden xl:table-column",
  "2xl": "hidden 2xl:table-column",
} as const;

const HIDE_CELL_BELOW = {
  sm: "hidden sm:table-cell",
  md: "hidden md:table-cell",
  lg: "hidden lg:table-cell",
  xl: "hidden xl:table-cell",
  "2xl": "hidden 2xl:table-cell",
} as const;

export function CollectionDataTableHeaderCell({
  children,
  align = "left",
  className,
  ariaSort,
}: {
  children: ReactNode;
  align?: "left" | "right";
  className?: string;
  ariaSort?: "ascending" | "descending" | "none";
}) {
  return (
    <th
      scope="col"
      aria-sort={ariaSort}
      className={cn(
        HEADER_CELL,
        align === "right" && "text-right",
        className,
      )}
    >
      {children}
    </th>
  );
}

function SortableHeaderLabel({
  label,
  direction,
  onToggle,
  wrap,
}: {
  label: ReactNode;
  direction: CollectionDataTableSortDirection | null;
  onToggle: () => void;
  wrap?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={cn(
        "-mx-1 inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm px-1 py-0.5 transition-colors hover:text-foreground",
        direction && "font-medium text-foreground",
      )}
    >
      <span className={cn(wrap ? "min-w-0 text-left whitespace-normal" : "truncate")}>{label}</span>
      {direction === "asc" ? (
        <ArrowUp className="size-3 shrink-0" aria-hidden />
      ) : direction === "desc" ? (
        <ArrowDown className="size-3 shrink-0" aria-hidden />
      ) : (
        <ChevronsUpDown className="size-3 shrink-0 opacity-60" aria-hidden />
      )}
    </button>
  );
}

/** Centers empty / no-match content below a visible header row. */
export function CollectionDataTableEmptyRow({
  colSpan,
  children,
  minHeightClassName = "min-h-70",
}: {
  colSpan: number;
  children: ReactNode;
  minHeightClassName?: string;
}) {
  return (
    <tr>
      <td colSpan={colSpan} className="border-b-0 p-0">
        <div className={cn("flex w-full items-center justify-center", minHeightClassName)}>
          {children}
        </div>
      </td>
    </tr>
  );
}

function LoadingRows({ colSpan }: { colSpan: number }) {
  return (
    <>
      {Array.from({ length: 5 }).map((_, i) => (
        <tr key={i}>
          <td colSpan={colSpan} className="px-3.5 py-2">
            <Skeleton className="h-8 w-full rounded-md" />
          </td>
        </tr>
      ))}
    </>
  );
}

export interface CollectionDataTableProps<T> {
  label: string;
  columns: readonly CollectionDataTableColumn<T>[];
  rows: readonly T[];
  getRowId: (row: T) => string;
  loading?: boolean;
  empty: ReactNode;
  footer?: ReactNode;
  tableClassName?: string;
  className?: string;
  onRowClick?: (row: T) => void;
  sort?: CollectionDataTableSort;
}

/**
 * Semantic table for collection pages: header row always visible (prototype
 * `table.data` / task board tables), body scrolls, empty state sits in tbody.
 */
export function CollectionDataTable<T>({
  label,
  columns,
  rows,
  getRowId,
  loading = false,
  empty,
  footer,
  tableClassName = "min-w-256",
  className,
  onRowClick,
  sort,
}: CollectionDataTableProps<T>) {
  const colSpan = columns.length;

  const colGroup = (
    <colgroup>
      {columns.map((col) => (
        <col
          key={col.key}
          className={cn(col.width, col.hideBelow && HIDE_COL_BELOW[col.hideBelow])}
        />
      ))}
    </colgroup>
  );

  const headerRow = (
    <>
      {columns.map((col) => {
        const sorted = sort && col.sortKey && sort.field === col.sortKey ? sort.direction : null;
        return (
          <CollectionDataTableHeaderCell
            key={col.key}
            align={col.align}
            className={col.hideBelow ? HIDE_CELL_BELOW[col.hideBelow] : undefined}
            ariaSort={
              col.sortKey && sort
                ? sorted === "asc"
                  ? "ascending"
                  : sorted === "desc"
                    ? "descending"
                    : "none"
                : undefined
            }
          >
            {col.sortKey && sort ? (
              <SortableHeaderLabel
                label={col.header}
                direction={sorted}
                onToggle={() => sort.onToggle(col.sortKey!)}
                wrap={col.headerWrap}
              />
            ) : (
              col.header
            )}
          </CollectionDataTableHeaderCell>
        );
      })}
    </>
  );

  let body: ReactNode;
  if (loading) {
    body = <LoadingRows colSpan={colSpan} />;
  } else if (rows.length === 0) {
    body = <CollectionDataTableEmptyRow colSpan={colSpan}>{empty}</CollectionDataTableEmptyRow>;
  } else {
    body = rows.map((row) => (
      <tr
        key={getRowId(row)}
        className={cn(
          "group transition-colors hover:bg-surface-hover",
          onRowClick && "cursor-pointer",
        )}
        onClick={onRowClick ? () => onRowClick(row) : undefined}
      >
        {columns.map((col) => (
          <td
            key={col.key}
            className={cn(
              BODY_CELL,
              col.align === "right" && "text-right",
              col.cellClassName,
              col.hideBelow && HIDE_CELL_BELOW[col.hideBelow],
            )}
          >
            {col.cell(row)}
          </td>
        ))}
      </tr>
    ));
  }

  return (
    <section
      className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", className)}
      aria-label={label}
    >
      <BoardTableScroll
        size="fill"
        headerClassName="bg-surface"
        tableClassName={tableClassName}
        colGroup={colGroup}
        headerRow={headerRow}
      >
        {body}
      </BoardTableScroll>
      {footer ? (
        <div className="shrink-0 border-t border-border bg-surface px-4 py-2">{footer}</div>
      ) : null}
    </section>
  );
}
