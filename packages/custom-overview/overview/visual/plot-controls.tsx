"use client";
import { isImeComposing } from "@multica/core/utils";
import { useT } from "@multica/views/i18n";
import { ChevronLeft, ChevronRight, Search, X } from "@multica/ui/icons";
import { Input } from "@multica/ui/components/ui/input";
import { PlotButton } from "@multica/views/common/plot-frame";
import { cn } from "@multica/ui/lib/utils";

export function PlotSearch({
  query,
  onChange,
  label,
  className,
}: {
  query: string;
  onChange: (next: string) => void;
  label: string;
  className?: string;
}) {
  const { t } = useT("overview");
  return (
    <div
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1 rounded-input border border-input bg-transparent pr-0.5 pl-2.5 focus-within:border-brand focus-within:ring-2 focus-within:ring-ring/50 dark:bg-input/30",
        className,
      )}
    >
      <Search className="pointer-events-none size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <Input
        type="text"
        value={query}
        placeholder={label}
        aria-label={label}
        className="h-8 flex-1 border-0 bg-transparent px-0 text-label shadow-none focus-visible:ring-0 dark:bg-transparent"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event)) {
            event.stopPropagation();
            return;
          }
          if (event.key === "Escape" && query) {
            event.preventDefault();
            event.stopPropagation();
            onChange("");
          }
        }}
      />
      {query && (
        <PlotButton title={t(($) => $.viz_close)} size="icon-sm" onClick={() => onChange("")}>
          <X />
        </PlotButton>
      )}
    </div>
  );
}

export function PlotPager({
  page,
  total,
  onPage,
}: {
  page: number;
  total: number;
  onPage: (index: number) => void;
}) {
  const { t } = useT("overview");
  if (total <= 1) return null;
  return (
    <div className="viz-pager viz-note">
      <PlotButton title={t(($) => $.viz_previous)} size="icon-sm" onClick={() => onPage(page - 1)} disabled={page === 0}>
        <ChevronLeft />
      </PlotButton>
      <span>
        {page + 1} / {total}
      </span>
      <PlotButton title={t(($) => $.viz_next)} size="icon-sm" onClick={() => onPage(page + 1)} disabled={page === total - 1}>
        <ChevronRight />
      </PlotButton>
    </div>
  );
}
