"use client";
import { isImeComposing } from "@multica/core/utils";
import { useT } from "@multica/views/i18n";
import { ChevronLeft, ChevronRight, Search, X } from "@multica/ui/icons";
import { PlotButton } from "@multica/views/common/plot-frame";

export function PlotSearch({
  query,
  onChange,
  label,
}: {
  query: string;
  onChange: (next: string) => void;
  label: string;
}) {
  const { t } = useT("overview");
  return (
    <div className="viz-search">
      <Search />
      <input
        type="text"
        value={query}
        placeholder={label}
        aria-label={label}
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
        <PlotButton title={t(($) => $.viz_close)} onClick={() => onChange("")}>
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
      <PlotButton title={t(($) => $.viz_previous)} onClick={() => onPage(page - 1)} disabled={page === 0}>
        <ChevronLeft />
      </PlotButton>
      <span>
        {page + 1} / {total}
      </span>
      <PlotButton title={t(($) => $.viz_next)} onClick={() => onPage(page + 1)} disabled={page === total - 1}>
        <ChevronRight />
      </PlotButton>
    </div>
  );
}
