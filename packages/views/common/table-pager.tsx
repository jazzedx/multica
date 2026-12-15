"use client";

import { Button } from "@multica/ui/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { ChevronLeft, ChevronRight } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../boards/i18n";
import { tablePagerSequence } from "./table-pager-sequence";

const DEFAULT_PAGE_SIZES = [10, 20, 50] as const;

export type TablePagerProps = {
  /** 1-based current page index. */
  page: number;
  pageSize: number;
  /** When set, enables page count and the numeric page strip. */
  total?: number;
  /** Cursor-style next page when `total` is unknown. */
  hasMore?: boolean;
  /**
   * Per-page choices (defaults to 10 / 20 / 50 when `onPageSizeChange` is set).
   * Omit `onPageSizeChange` when the API does not accept a page-size parameter.
   */
  pageSizeOptions?: readonly number[];
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  ariaLabel?: string;
  className?: string;
};

export function TablePager({
  page,
  pageSize,
  total,
  hasMore = false,
  pageSizeOptions,
  onPageChange,
  onPageSizeChange,
  ariaLabel,
  className,
}: TablePagerProps) {
  const { t } = useBoardsT();

  const pageCountKnown = total != null && total >= 0;
  const pageCount = pageCountKnown ? Math.max(1, Math.ceil(total / pageSize)) : Math.max(page, hasMore ? page + 1 : page);
  const safePage = pageCountKnown ? Math.min(Math.max(1, page), pageCount) : Math.max(1, page);

  const sizes = pageSizeOptions ?? (onPageSizeChange ? DEFAULT_PAGE_SIZES : undefined);
  const showSize = sizes && sizes.length > 0 && onPageSizeChange;
  const showNav = pageCountKnown ? pageCount > 1 : safePage > 1 || hasMore;
  const showTotal = total != null;

  if (!showTotal && !showNav && !showSize) return null;
  if (pageCountKnown && pageCount <= 1 && !showSize) return null;

  const sequence = pageCountKnown ? tablePagerSequence(safePage, pageCount) : null;
  const navLabel = ariaLabel ?? t(($) => $.pager.nav_label);

  return (
    <footer
      className={cn(
        "relative z-[1] flex min-h-12 flex-wrap items-center gap-x-2 gap-y-2 border-t bg-card px-4 py-2 text-caption text-muted-foreground",
        className,
      )}
    >
      {showTotal ? (
        <p className="mr-auto tabular-nums">
          {t(($) => $.pager.total, { total })}
        </p>
      ) : null}

      <div className={cn("flex flex-wrap items-center gap-2", showTotal ? "" : "ml-auto")}>
        {showSize ? (
          <label className="flex items-center gap-1.5 whitespace-nowrap">
            <span>{t(($) => $.pager.per_page)}</span>
            <Select
              value={String(pageSize)}
              onValueChange={(value) => {
                if (!value) return;
                onPageSizeChange?.(Number(value));
                onPageChange(1);
              }}
              items={sizes.map((n) => ({ value: String(n), label: String(n) }))}
            >
              <SelectTrigger size="sm" className="h-[26px] min-w-[62px] font-mono tabular-nums">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end" side="top">
                {sizes.map((n) => (
                  <SelectItem key={n} value={String(n)} className="font-mono tabular-nums">
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        ) : null}

        {showNav ? (
          <nav className="inline-flex items-center gap-0.5" aria-label={navLabel}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground"
              disabled={safePage <= 1}
              aria-label={t(($) => $.pager.prev)}
              onClick={() => onPageChange(safePage - 1)}
            >
              <ChevronLeft />
            </Button>

            {sequence ? (
              sequence.map((item, index) =>
                item === "ellipsis" ? (
                  <span key={`ellipsis-${index}`} className="min-w-5 text-center text-faint-foreground">
                    …
                  </span>
                ) : (
                  <Button
                    key={item}
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className={cn(
                      "min-w-[26px] font-mono tabular-nums",
                      item === safePage &&
                        "bg-foreground text-background hover:bg-foreground hover:text-background",
                    )}
                    aria-current={item === safePage ? "page" : undefined}
                    onClick={() => onPageChange(item)}
                  >
                    {item}
                  </Button>
                ),
              )
            ) : (
              <span
                className="inline-grid min-h-[26px] min-w-[26px] place-items-center rounded-md bg-foreground px-1.5 font-mono text-caption font-semibold tabular-nums text-background"
                aria-current="page"
              >
                {safePage}
              </span>
            )}

            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground"
              disabled={pageCountKnown ? safePage >= pageCount : !hasMore}
              aria-label={t(($) => $.pager.next)}
              onClick={() => onPageChange(safePage + 1)}
            >
              <ChevronRight />
            </Button>
          </nav>
        ) : null}
      </div>
    </footer>
  );
}