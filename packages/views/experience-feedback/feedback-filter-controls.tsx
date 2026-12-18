"use client";

import { useMemo, useState } from "react";
import { Check, Filter, Search } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@multica/ui/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@multica/ui/components/ui/sheet";
import { cn } from "@multica/ui/lib/utils";
import { toggleFilterValue, type ExperienceFeedbackFilter } from "@multica/core/experience-feedback/filters";
import { useT } from "../i18n";
import { matchesPinyin } from "../editor/extensions/pinyin-match";
import { useFeedbackFilterOptions } from "./feedback-filter-options";

export interface FeedbackFilterOption {
  value: string;
  label: string;
  group?: string;
}

function OptionList({
  options,
  selected,
  onToggle,
}: {
  options: readonly FeedbackFilterOption[];
  selected: readonly string[];
  onToggle: (value: string) => void;
}) {
  const { t } = useT("issues");
  if (options.length === 0) {
    return <p className="px-2 py-3 text-caption text-muted-foreground">{t(($) => $.pickers.no_results)}</p>;
  }
  return (
    <div className="flex max-h-64 flex-col overflow-y-auto" role="group">
      {options.map((option, index) => {
        const checked = selected.includes(option.value);
        const showGroup =
          option.group && (index === 0 || options[index - 1]?.group !== option.group);
        return (
          <div key={option.value}>
            {showGroup ? (
              <div className="px-2 pt-2 pb-1 text-caption font-medium text-muted-foreground">
                {option.group}
              </div>
            ) : null}
            <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-body hover:bg-surface-hover">
              <Checkbox
                checked={checked}
                onCheckedChange={() => onToggle(option.value)}
                aria-label={option.label}
              />
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {checked ? <Check className="size-3.5 text-primary" aria-hidden /> : null}
            </label>
          </div>
        );
      })}
    </div>
  );
}

function SearchableOptionList({
  options,
  selected,
  onToggle,
  searchPlaceholder,
}: {
  options: readonly FeedbackFilterOption[];
  selected: readonly string[];
  onToggle: (value: string) => void;
  searchPlaceholder: string;
}) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((option) =>
      option.label.toLowerCase().includes(needle) || matchesPinyin(option.label, needle),
    );
  }, [options, query]);

  return (
    <div className="flex flex-col gap-2">
      <InputGroup className="h-7">
        <InputGroupAddon>
          <Search aria-hidden className="size-3.5 text-muted-foreground" />
        </InputGroupAddon>
        <InputGroupInput
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
          autoComplete="off"
        />
      </InputGroup>
      <OptionList options={filtered} selected={selected} onToggle={onToggle} />
    </div>
  );
}

/**
 * A column-header filter: the header label stays clickable for sorting, and a
 * small filter icon opens a searchable multi-select of members. The header
 * shows a dot when the column is narrowing the list.
 */
export function FeedbackColumnFilter({
  wsId,
  kind,
  label,
  selected,
  onChange,
  ariaLabel,
  searchPlaceholder = "搜索成员",
}: {
  wsId: string;
  kind: "submitter" | "assignee";
  label: string;
  selected: readonly string[];
  onChange: (next: string[]) => void;
  ariaLabel: string;
  searchPlaceholder?: string;
}) {
  const { t } = useT("issues");
  const [open, setOpen] = useState(false);
  const active = selected.length > 0;
  const { submitterOptions, assigneeOptions } = useFeedbackFilterOptions(wsId, open);
  const options = kind === "submitter" ? submitterOptions : assigneeOptions;

  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className="truncate">{label}</span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={ariaLabel}
              aria-pressed={active}
              onClick={(event) => event.stopPropagation()}
              className={cn(
                "relative inline-flex size-4 shrink-0 items-center justify-center rounded-sm transition-colors hover:bg-surface-hover hover:text-foreground",
                active ? "text-primary" : "text-muted-foreground opacity-70",
              )}
            />
          }
        >
          <Filter className="size-3" aria-hidden />
          {active ? <span className="absolute size-1.5 rounded-full bg-primary" aria-hidden /> : null}
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-2">
          <SearchableOptionList
            options={options}
            selected={selected}
            onToggle={(value) => onChange(toggleFilterValue(selected, value))}
            searchPlaceholder={searchPlaceholder}
          />
          {active ? (
            <div className="mt-2 flex justify-end border-t border-border pt-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => onChange([])}>
                {t(($) => $.filters.chip_clear)}
              </Button>
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
    </span>
  );
}

/**
 * The advanced filter drawer: every filter field in one place, applied as a
 * whole when the reader confirms so a half-edited combination never queries.
 */
export function FeedbackAdvancedFilterSheet({
  wsId,
  open,
  onOpenChange,
  filter,
  total,
  statusOptions,
  typeOptions,
  onApply,
  onReset,
}: {
  wsId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filter: ExperienceFeedbackFilter;
  total: number;
  statusOptions: readonly FeedbackFilterOption[];
  typeOptions: readonly FeedbackFilterOption[];
  onApply: (next: ExperienceFeedbackFilter) => void;
  onReset: () => void;
}) {
  const { t } = useT("issues");
  const [draft, setDraft] = useState<ExperienceFeedbackFilter>(filter);
  const [wasOpen, setWasOpen] = useState(false);
  const { submitterOptions, assigneeOptions } = useFeedbackFilterOptions(wsId, open);

  // Reset the draft each time the drawer opens so a cancelled edit is not
  // carried into the next open.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setDraft(filter);
  }

  const update = <K extends keyof ExperienceFeedbackFilter>(
    key: K,
    value: ExperienceFeedbackFilter[K],
  ) => setDraft((prev) => ({ ...prev, [key]: value }));

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t(($) => $.filters.advanced_title)}</SheetTitle>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
          <section className="flex flex-col gap-1.5">
            <span className="text-label font-semibold text-muted-foreground">{t(($) => $.feedback_board.reporter)}</span>
            <SearchableOptionList
              options={submitterOptions}
              selected={draft.submitterIds}
              onToggle={(value) => update("submitterIds", toggleFilterValue(draft.submitterIds, value))}
              searchPlaceholder={t(($) => $.feedback_board.search_reporter)}
            />
          </section>
          <section className="flex flex-col gap-1.5">
            <span className="text-label font-semibold text-muted-foreground">{t(($) => $.feedback_board.handler)}</span>
            <SearchableOptionList
              options={assigneeOptions}
              selected={draft.assigneeIds}
              onToggle={(value) => update("assigneeIds", toggleFilterValue(draft.assigneeIds, value))}
              searchPlaceholder={t(($) => $.feedback_board.search_handler)}
            />
          </section>
          <section className="flex flex-col gap-1.5">
            <span className="text-label font-semibold text-muted-foreground">{t(($) => $.feedback_board.status)}</span>
            <OptionList
              options={statusOptions}
              selected={draft.statuses}
              onToggle={(value) => update("statuses", toggleFilterValue(draft.statuses, value))}
            />
          </section>
          <section className="flex flex-col gap-1.5">
            <span className="text-label font-semibold text-muted-foreground">{t(($) => $.feedback_board.type)}</span>
            <OptionList
              options={typeOptions}
              selected={draft.types}
              onToggle={(value) => update("types", toggleFilterValue(draft.types, value))}
            />
          </section>
          <section className="flex flex-col gap-1.5">
            <span className="text-label font-semibold text-muted-foreground">{t(($) => $.filters.date_field_created)}</span>
            <div className="flex items-center gap-2">
              <input
                type="date"
                aria-label="创建时间起"
                value={draft.createdFrom}
                onChange={(event) => update("createdFrom", event.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-body"
              />
              <span className="text-muted-foreground">{t(($) => $.feedback_board.date_to)}</span>
              <input
                type="date"
                aria-label="创建时间止"
                value={draft.createdTo}
                onChange={(event) => update("createdTo", event.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-body"
              />
            </div>
          </section>
        </div>
        <SheetFooter className="flex-row items-center justify-between border-t border-border">
          <span className="text-caption text-muted-foreground">{t(($) => $.feedback_board.total, { total })}</span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setDraft((prev) => ({
                  ...prev,
                  submitterIds: [],
                  assigneeIds: [],
                  statuses: [],
                  types: [],
                  createdFrom: "",
                  createdTo: "",
                }));
                onReset();
              }}
            >
              {t(($) => $.feedback_board.reset)}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                onApply(draft);
                onOpenChange(false);
              }}
            >
              {t(($) => $.filters.date_apply)}
            </Button>
          </div>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

export function FeedbackFilterChips({
  filter,
  memberName,
  onChange,
  onClearAll,
}: {
  filter: ExperienceFeedbackFilter;
  memberName: (id: string) => string;
  onChange: (next: ExperienceFeedbackFilter) => void;
  onClearAll: () => void;
}) {
  const { t } = useT("issues");
  const chips: { key: string; label: string; onRemove: () => void }[] = [];
  if (filter.keyword.trim()) {
    chips.push({
      key: "keyword",
      label: `关键词：${filter.keyword.trim()}`,
      onRemove: () => onChange({ ...filter, keyword: "" }),
    });
  }
  if (filter.submitterIds.length) {
    chips.push({
      key: "submitter",
      label: `提交人：${summarizeNames(filter.submitterIds, memberName)}`,
      onRemove: () => onChange({ ...filter, submitterIds: [] }),
    });
  }
  if (filter.assigneeIds.length) {
    chips.push({
      key: "assignee",
      label: `处理人：${summarizeNames(filter.assigneeIds, memberName)}`,
      onRemove: () => onChange({ ...filter, assigneeIds: [] }),
    });
  }
  if (filter.statuses.length) {
    chips.push({
      key: "statuses",
      label: `状态：${filter.statuses.length} 项`,
      onRemove: () => onChange({ ...filter, statuses: [] }),
    });
  }
  if (filter.types.length) {
    chips.push({
      key: "types",
      label: `类型：${filter.types.length} 项`,
      onRemove: () => onChange({ ...filter, types: [] }),
    });
  }
  if (filter.createdFrom || filter.createdTo) {
    chips.push({
      key: "created",
      label: `创建时间：${filter.createdFrom || "不限"} 至 ${filter.createdTo || "不限"}`,
      onRemove: () => onChange({ ...filter, createdFrom: "", createdTo: "" }),
    });
  }
  if (chips.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="当前筛选条件">
      {chips.map((chip) => (
        <button
          key={chip.key}
          type="button"
          onClick={chip.onRemove}
          className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-surface px-2.5 py-0.5 text-caption text-foreground transition-colors hover:bg-surface-hover"
          aria-label={`移除筛选：${chip.label}`}
        >
          <span className="truncate">{chip.label}</span>
          <span aria-hidden className="text-muted-foreground">×</span>
        </button>
      ))}
      <button
        type="button"
        onClick={onClearAll}
        className="px-1 text-caption text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      >
        {t(($) => $.feedback_board.clear_all)}
      </button>
    </div>
  );
}

function summarizeNames(ids: readonly string[], memberName: (id: string) => string): string {
  const names = ids.map((id) => {
    if (id === "me") return "我";
    if (id === "unassigned") return "未分配";
    return memberName(id);
  });
  if (names.length <= 2) return names.join("、");
  return `${names[0]} 等 ${names.length} 人`;
}
