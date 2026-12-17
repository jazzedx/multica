"use client";

import { type ReactNode } from "react";
import { cn } from "@multica/ui/lib/utils";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { BoardTableScroll } from "../../boards/board-table-scroll";

const HEADER_CELL =
  "px-3.5 py-2.5 text-left text-caption font-semibold text-muted-foreground";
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
  cell: (row: T) => ReactNode;
};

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
}: {
  children: ReactNode;
  align?: "left" | "right";
  className?: string;
}) {
  return (
    <th
      scope="col"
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

/** Centers empty / no-match content below a visible header row. */
export function CollectionDataTableEmptyRow({
  colSpan,
  children,
  minHeightClassName = "min-h-[280px]",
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
  tableClassName = "min-w-[64rem]",
  className,
  onRowClick,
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
      {columns.map((col) => (
        <CollectionDataTableHeaderCell
          key={col.key}
          align={col.align}
          className={col.hideBelow ? HIDE_CELL_BELOW[col.hideBelow] : undefined}
        >
          {col.header}
        </CollectionDataTableHeaderCell>
      ))}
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
          "transition-colors hover:bg-surface-hover",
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
