"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { issueStatusListOptions } from "@multica/core/issue-statuses/queries";
import { Check, Filter, Search } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@multica/ui/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { cn } from "@multica/ui/lib/utils";
import { toggleFilterValue, type ExperienceFeedbackFilter } from "@multica/core/experience-feedback/filters";
import { useT } from "../i18n";
import { matchesPinyin } from "../editor/extensions/pinyin-match";
import { useFeedbackFilterOptions } from "./feedback-filter-options";
import type { FeedbackT } from "./feedback-labels";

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
  options: fixedOptions,
  label,
  selected,
  onChange,
  ariaLabel,
  searchPlaceholder,
}: {
  wsId: string;
  /** Member-backed choices, or the workspace's issue statuses for 关联任务号. */
  kind?: "submitter" | "assignee" | "linked-status";
  /** Fixed choices, e.g. the workspace's issue statuses for 关联任务号. */
  options?: readonly FeedbackFilterOption[];
  label: string;
  selected: readonly string[];
  onChange: (next: string[]) => void;
  ariaLabel: string;
  searchPlaceholder?: string;
}) {
  const { t } = useT("issues");
  const [open, setOpen] = useState(false);
  const active = selected.length > 0;
  const memberBacked = kind === "submitter" || kind === "assignee";
  const { submitterOptions, assigneeOptions } = useFeedbackFilterOptions(
    wsId,
    open && !fixedOptions && memberBacked,
  );
  const statusesQuery = useQuery({
    ...issueStatusListOptions(wsId),
    enabled: open && !fixedOptions && kind === "linked-status" && !!wsId,
  });
  const options =
    fixedOptions ??
    (kind === "linked-status"
      ? (statusesQuery.data ?? []).map((status) => ({ value: status.key, label: status.name || status.key }))
      : kind === "submitter"
        ? submitterOptions
        : assigneeOptions);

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
          {fixedOptions || kind === "linked-status" ? (
            <OptionList
              options={options}
              selected={selected}
              onToggle={(value) => onChange(toggleFilterValue(selected, value))}
            />
          ) : (
            <SearchableOptionList
              options={options}
              selected={selected}
              onToggle={(value) => onChange(toggleFilterValue(selected, value))}
              searchPlaceholder={searchPlaceholder ?? t(($) => $.feedback_ui.filter.search_members)}
            />
          )}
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
 * The advanced filter popover: every filter field in one floating panel
 * anchored under the toolbar's 筛选 button, applied as a whole when the reader
 * confirms so a half-edited combination never queries.
 */
export function FeedbackAdvancedFilterPopover({
  wsId,
  filter,
  total,
  statusOptions,
  typeOptions,
  activeFilterCount = 0,
  sourceOptions = [],
  onApply,
  onReset,
}: {
  wsId: string;
  filter: ExperienceFeedbackFilter;
  total: number;
  statusOptions: readonly FeedbackFilterOption[];
  typeOptions: readonly FeedbackFilterOption[];
  activeFilterCount?: number;
  /** Submitting workspaces; empty for viewers who cannot filter by source. */
  sourceOptions?: readonly FeedbackFilterOption[];
  onApply: (next: ExperienceFeedbackFilter) => void;
  onReset: () => void;
}) {
  const { t } = useT("issues");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ExperienceFeedbackFilter>(filter);
  const { submitterOptions, assigneeOptions } = useFeedbackFilterOptions(wsId, open);
  const statusesQuery = useQuery({
    ...issueStatusListOptions(wsId),
    enabled: open && !!wsId,
  });
  const linkedStatusOptions: FeedbackFilterOption[] = useMemo(
    () => (statusesQuery.data ?? []).map((status) => ({ value: status.key, label: status.name || status.key })),
    [statusesQuery.data],
  );

  // Reset the draft each time the popover opens so a cancelled edit is not
  // carried into the next open.
  const handleOpenChange = (next: boolean) => {
    if (next) setDraft(filter);
    setOpen(next);
  };

  const update = <K extends keyof ExperienceFeedbackFilter>(
    key: K,
    value: ExperienceFeedbackFilter[K],
  ) => setDraft((prev) => ({ ...prev, [key]: value }));

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={
              activeFilterCount > 0
                ? t(($) => $.feedback_ui.filter.advanced_count, { n: activeFilterCount })
                : t(($) => $.feedback_ui.filter.advanced)
            }
            aria-expanded={open}
          />
        }
      >
        <Filter className="size-3.5" aria-hidden />
        {t(($) => $.filters.tooltip)}
        {activeFilterCount > 0 ? (
          <span className="ml-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
            {activeFilterCount}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={6}
        className="w-[26rem] max-w-[calc(100vw-1rem)] gap-0 p-0"
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <span className="text-body font-semibold text-foreground">
            {t(($) => $.filters.advanced_title)}
          </span>
        </div>
        <div className="grid max-h-[min(70vh,32rem)] grid-cols-2 gap-x-4 gap-y-3 overflow-y-auto px-4 py-3">
          <section className="flex min-w-0 flex-col gap-1.5">
            <span className="text-label font-semibold text-muted-foreground">
              {t(($) => $.feedback_board.reporter)}
            </span>
            <SearchableOptionList
              options={submitterOptions}
              selected={draft.submitterIds}
              onToggle={(value) => update("submitterIds", toggleFilterValue(draft.submitterIds, value))}
              searchPlaceholder={t(($) => $.feedback_board.search_reporter)}
            />
          </section>
          <section className="flex min-w-0 flex-col gap-1.5">
            <span className="text-label font-semibold text-muted-foreground">
              {t(($) => $.feedback_board.handler)}
            </span>
            <SearchableOptionList
              options={assigneeOptions}
              selected={draft.assigneeIds}
              onToggle={(value) => update("assigneeIds", toggleFilterValue(draft.assigneeIds, value))}
              searchPlaceholder={t(($) => $.feedback_board.search_handler)}
            />
          </section>
          <section className="flex min-w-0 flex-col gap-1.5">
            <span className="text-label font-semibold text-muted-foreground">
              {t(($) => $.feedback_board.status)}
            </span>
            <OptionList
              options={statusOptions}
              selected={draft.statuses}
              onToggle={(value) => update("statuses", toggleFilterValue(draft.statuses, value))}
            />
          </section>
          {linkedStatusOptions.length > 0 ? (
            <section className="flex min-w-0 flex-col gap-1.5">
              <span className="text-label font-semibold text-muted-foreground">
                {t(($) => $.feedback_board.linked_issue)}
              </span>
              <OptionList
                options={linkedStatusOptions}
                selected={draft.linkedIssueStatuses}
                onToggle={(value) =>
                  update("linkedIssueStatuses", toggleFilterValue(draft.linkedIssueStatuses, value))
                }
              />
            </section>
          ) : null}
          <section className="flex min-w-0 flex-col gap-1.5">
            <span className="text-label font-semibold text-muted-foreground">
              {t(($) => $.feedback_board.type)}
            </span>
            <OptionList
              options={typeOptions}
              selected={draft.types}
              onToggle={(value) => update("types", toggleFilterValue(draft.types, value))}
            />
          </section>
          {sourceOptions.length > 0 ? (
            <section className="col-span-2 flex flex-col gap-1.5">
              <span className="text-label font-semibold text-muted-foreground">{t(($) => $.feedback_board.source)}</span>
              <OptionList
                options={sourceOptions}
                selected={draft.sourceWorkspaceId ? [draft.sourceWorkspaceId] : []}
                onToggle={(value) =>
                  update("sourceWorkspaceId", draft.sourceWorkspaceId === value ? "" : value)
                }
              />
            </section>
          ) : null}
          <section className="col-span-2 flex flex-col gap-1.5">
            <span className="text-label font-semibold text-muted-foreground">
              {t(($) => $.filters.date_field_created)}
            </span>
            <div className="flex items-center gap-2">
              <input
                type="date"
                aria-label={t(($) => $.feedback_ui.filter.created_from)}
                value={draft.createdFrom}
                onChange={(event) => update("createdFrom", event.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-body"
              />
              <span className="text-muted-foreground">{t(($) => $.feedback_board.date_to)}</span>
              <input
                type="date"
                aria-label={t(($) => $.feedback_ui.filter.created_to)}
                value={draft.createdTo}
                onChange={(event) => update("createdTo", event.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-body"
              />
            </div>
          </section>
        </div>
        <div className="flex items-center justify-between border-t border-border px-4 py-2.5">
          <span className="text-caption text-muted-foreground">
            {t(($) => $.feedback_board.total, { total })}
          </span>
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
                  sourceWorkspaceId: "",
                  linkedIssueStatuses: [],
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
                setOpen(false);
              }}
            >
              {t(($) => $.filters.date_apply)}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function FeedbackFilterChips({
  filter,
  memberName,
  sourceOptions = [],
  onChange,
  onClearAll,
}: {
  filter: ExperienceFeedbackFilter;
  memberName: (id: string) => string;
  sourceOptions?: readonly FeedbackFilterOption[];
  onChange: (next: ExperienceFeedbackFilter) => void;
  onClearAll: () => void;
}) {
  const { t } = useT("issues");
  const names = (ids: readonly string[]) => summarizeNames(t, ids, memberName);
  const chips: { key: string; label: string; onRemove: () => void }[] = [];
  if (filter.keyword.trim()) {
    chips.push({
      key: "keyword",
      label: t(($) => $.feedback_ui.filter.chip_keyword, { value: filter.keyword.trim() }),
      onRemove: () => onChange({ ...filter, keyword: "" }),
    });
  }
  if (filter.submitterIds.length) {
    chips.push({
      key: "submitter",
      label: t(($) => $.feedback_ui.filter.chip_reporter, { value: names(filter.submitterIds) }),
      onRemove: () => onChange({ ...filter, submitterIds: [] }),
    });
  }
  if (filter.assigneeIds.length) {
    chips.push({
      key: "assignee",
      label: t(($) => $.feedback_ui.filter.chip_handler, { value: names(filter.assigneeIds) }),
      onRemove: () => onChange({ ...filter, assigneeIds: [] }),
    });
  }
  if (filter.statuses.length) {
    chips.push({
      key: "statuses",
      label: t(($) => $.feedback_ui.filter.chip_status, { n: filter.statuses.length }),
      onRemove: () => onChange({ ...filter, statuses: [] }),
    });
  }
  if (filter.types.length) {
    chips.push({
      key: "types",
      label: t(($) => $.feedback_ui.filter.chip_type, { n: filter.types.length }),
      onRemove: () => onChange({ ...filter, types: [] }),
    });
  }
  if (filter.linkedIssueStatuses.length) {
    chips.push({
      key: "linkedStatuses",
      label: t(($) => $.feedback_ui.filter.chip_linked, { n: filter.linkedIssueStatuses.length }),
      onRemove: () => onChange({ ...filter, linkedIssueStatuses: [] }),
    });
  }
  if (filter.sourceWorkspaceId) {
    const source = sourceOptions.find((option) => option.value === filter.sourceWorkspaceId);
    chips.push({
      key: "source",
      label: t(($) => $.feedback_board.source_label, { workspace: source?.label ?? filter.sourceWorkspaceId }),
      onRemove: () => onChange({ ...filter, sourceWorkspaceId: "" }),
    });
  }
  if (filter.createdFrom || filter.createdTo) {
    chips.push({
      key: "created",
      label: t(($) => $.feedback_ui.filter.chip_created, {
        from: filter.createdFrom || t(($) => $.feedback_ui.filter.unbounded),
        to: filter.createdTo || t(($) => $.feedback_ui.filter.unbounded),
      }),
      onRemove: () => onChange({ ...filter, createdFrom: "", createdTo: "" }),
    });
  }
  if (chips.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label={t(($) => $.feedback_ui.filter.chips_label)}>
      {chips.map((chip) => (
        <button
          key={chip.key}
          type="button"
          onClick={chip.onRemove}
          className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-surface px-2.5 py-0.5 text-caption text-foreground transition-colors hover:bg-surface-hover"
          aria-label={t(($) => $.feedback_ui.filter.remove_chip, { label: chip.label })}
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

function summarizeNames(t: FeedbackT, ids: readonly string[], memberName: (id: string) => string): string {
  const names = ids.map((id) => {
    if (id === "me") return t(($) => $.feedback_ui.filter.me);
    if (id === "unassigned") return t(($) => $.feedback_ui.filter.unassigned);
    return memberName(id);
  });
  if (names.length <= 2) return names.join(t(($) => $.feedback_ui.create.list_separator));
  return t(($) => $.feedback_ui.filter.names_more, { first: names[0], n: names.length });
}
