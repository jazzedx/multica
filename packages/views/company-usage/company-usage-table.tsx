"use client";

import { Fragment, useId, useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, Filter, FilterX, X } from "@multica/ui/icons";
import { Input } from "@multica/ui/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import type { CompanyUsageWorkspace } from "@multica/core/company-usage";
import { cn } from "@multica/ui/lib/utils";
import { useLocale } from "../i18n";
import { formatTokenCount } from "../common/format-token-count";
import { formatUsd } from "../runtimes/utils";
import { useCompanyUsageT } from "./i18n";
import {
  groupWorkspacesByCompany,
  modelTotalTokens,
  type CompanyWorkspaceGroup,
} from "./company-usage-model";
import {
  CountValue,
  RateValue,
  Unavailable,
  WorkspaceName,
  modelCost,
  successDenominator,
  useCompanyLabel,
  workspaceModelSummary,
  type WorkspaceModelSummary,
} from "./company-usage-shared";

type SortDirection = "asc" | "desc";
type SortValue = number | string | null;

interface RatePair {
  numerator: number | null;
  denominator: number | null;
}

/** Every number one row of the table shows, for a workspace or a company rollup. */
interface MetricValues {
  members: number | null;
  active_members: number | null;
  agents_total: number | null;
  agents_runs: number | null;
  agents_success: RatePair;
  tasks_created: number | null;
  tasks_done: number | null;
  tasks_completion: RatePair;
  models: WorkspaceModelSummary | null;
  code_repositories: number | null;
  code_additions: number | null;
  code_deletions: number | null;
}

interface TableRow {
  kind: "workspace" | "group";
  key: string;
  name: string;
  slug: string;
  workspace: CompanyUsageWorkspace | null;
  metrics: MetricValues;
}

interface ColumnDef {
  key: string;
  label: string;
  align: "left" | "right";
  kind: "text" | "number";
  value: (row: TableRow) => SortValue;
  render: (row: TableRow, locale: string) => ReactNode;
  /** Extra data attribute for one cell (kept for tests reading model cells). */
  dataCol?: string;
}

function rate(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null || denominator <= 0) return null;
  return Math.round((numerator / denominator) * 100);
}

/** The default order: most members first, ties by workspace name. */
const DEFAULT_SORT = { key: "members", direction: "desc" as SortDirection };

/** Workspaces a company group shows before its "load more" control appears. */
const GROUP_INITIAL_VISIBLE = 10;
/** Workspaces each "load more" click adds to the group. */
const GROUP_LOAD_MORE_STEP = 10;

function compareValues(a: SortValue, b: SortValue, direction: SortDirection): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const order = typeof a === "number" && typeof b === "number"
    ? a - b
    : String(a).localeCompare(String(b));
  return direction === "asc" ? order : -order;
}

function workspaceTableRow(row: CompanyUsageWorkspace): TableRow {
  return {
    kind: "workspace",
    key: row.id,
    name: row.name || row.slug,
    slug: row.slug,
    workspace: row,
    metrics: {
      members: row.members,
      active_members: row.active_members,
      agents_total: row.agents.total,
      agents_runs: row.agents.runs,
      agents_success: {
        numerator: row.agents.runs_succeeded,
        denominator: successDenominator(row.agents.runs_succeeded, row.agents.runs_failed),
      },
      tasks_created: row.tasks.created,
      tasks_done: row.tasks.done,
      tasks_completion: { numerator: row.tasks.done, denominator: row.tasks.created },
      models: workspaceModelSummary(row.models),
      code_repositories: row.code.repositories,
      code_additions: row.code.additions,
      code_deletions: row.code.deletions,
    },
  };
}

function sumNullable(values: (number | null)[]): number | null {
  let total = 0;
  for (const value of values) {
    if (value === null) return null;
    total += value;
  }
  return total;
}

function sumRate(pairs: RatePair[]): RatePair {
  return {
    numerator: sumNullable(pairs.map((pair) => pair.numerator)),
    denominator: sumNullable(pairs.map((pair) => pair.denominator)),
  };
}

/** A company's models counted once across its workspaces; null if any read failed. */
function aggregateModels(workspaces: readonly CompanyUsageWorkspace[]): WorkspaceModelSummary | null {
  const keys = new Set<string>();
  let tokens = 0;
  let cost = 0;
  for (const workspace of workspaces) {
    if (workspace.models === null) return null;
    for (const model of workspace.models) {
      keys.add(`${model.provider}\u0000${model.model}`);
      tokens += modelTotalTokens(model);
      cost += modelCost(model);
    }
  }
  return { count: keys.size, tokens, cost };
}

function groupTableRow(group: CompanyWorkspaceGroup<CompanyUsageWorkspace>, label: string): TableRow {
  const rows = group.workspaces.map(workspaceTableRow);
  const metrics = rows.map((row) => row.metrics);
  return {
    kind: "group",
    key: group.domain || "unknown",
    name: label,
    slug: "",
    workspace: null,
    metrics: {
      members: sumNullable(metrics.map((item) => item.members)),
      active_members: sumNullable(metrics.map((item) => item.active_members)),
      agents_total: sumNullable(metrics.map((item) => item.agents_total)),
      agents_runs: sumNullable(metrics.map((item) => item.agents_runs)),
      agents_success: sumRate(metrics.map((item) => item.agents_success)),
      tasks_created: sumNullable(metrics.map((item) => item.tasks_created)),
      tasks_done: sumNullable(metrics.map((item) => item.tasks_done)),
      tasks_completion: sumRate(metrics.map((item) => item.tasks_completion)),
      models: aggregateModels(group.workspaces),
      code_repositories: sumNullable(metrics.map((item) => item.code_repositories)),
      code_additions: sumNullable(metrics.map((item) => item.code_additions)),
      code_deletions: sumNullable(metrics.map((item) => item.code_deletions)),
    },
  };
}

/**
 * The merged per-workspace detail table. Each column header sorts (another
 * click reverses the order) and carries a filter popover; every row belongs to
 * a company group whose summary line collapses and expands to show or hide its
 * workspaces. Clicking a workspace opens its in-page detail.
 */
export function CompanyWorkspaceTable({
  rows,
  adminWorkspaceID,
  onOpenWorkspace,
}: {
  rows: readonly CompanyUsageWorkspace[];
  adminWorkspaceID: string;
  onOpenWorkspace?: (row: CompanyUsageWorkspace) => void;
}) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const companyLabel = useCompanyLabel();
  const [sort, setSort] = useState<{ key: string; direction: SortDirection }>(DEFAULT_SORT);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  // Workspaces revealed per company group; absent means the first ten.
  const [visibleCounts, setVisibleCounts] = useState<Record<string, number>>({});

  const columns = useMemo<ColumnDef[]>(() => {
    const numberCol = (
      key: string,
      label: string,
      pick: (metrics: MetricValues) => number | null,
      dataCol?: string,
    ): ColumnDef => ({
      key,
      label,
      align: "right",
      kind: "number",
      dataCol,
      value: (row) => pick(row.metrics),
      render: (row, loc) => <CountValue value={pick(row.metrics)} locale={loc} />,
    });
    const rateCol = (
      key: string,
      label: string,
      pick: (metrics: MetricValues) => RatePair,
    ): ColumnDef => ({
      key,
      label,
      align: "right",
      kind: "number",
      value: (row) => {
        const pair = pick(row.metrics);
        return rate(pair.numerator, pair.denominator);
      },
      render: (row) => {
        const pair = pick(row.metrics);
        return <RateValue numerator={pair.numerator} denominator={pair.denominator} />;
      },
    });
    return [
      {
        key: "workspace",
        label: t(($) => $.table.workspace),
        align: "left",
        kind: "text",
        value: (row) => row.name || row.slug,
        render: (row) => {
          if (!row.workspace) return null;
          const workspace = row.workspace;
          return (
            <WorkspaceName
              row={workspace}
              isAdminWorkspace={workspace.id === adminWorkspaceID}
              onOpen={onOpenWorkspace ? () => onOpenWorkspace(workspace) : undefined}
            />
          );
        },
      },
      numberCol("members", t(($) => $.table.members), (m) => m.members),
      numberCol("active_members", t(($) => $.table.active_members), (m) => m.active_members),
      numberCol("agents_total", t(($) => $.agents.table.agents), (m) => m.agents_total),
      numberCol("agents_runs", t(($) => $.agents.table.runs), (m) => m.agents_runs),
      rateCol("agents_success_rate", t(($) => $.agents.table.success_rate), (m) => m.agents_success),
      numberCol("tasks_created", t(($) => $.tasks.table.created), (m) => m.tasks_created),
      numberCol("tasks_done", t(($) => $.tasks.table.done), (m) => m.tasks_done),
      rateCol("tasks_completion_rate", t(($) => $.tasks.table.completion_rate), (m) => m.tasks_completion),
      numberCol("models_count", t(($) => $.models.table.count), (m) => m.models?.count ?? null, "models_count"),
      {
        key: "models_tokens",
        label: t(($) => $.models.table.tokens),
        align: "right",
        kind: "number",
        dataCol: "models_tokens",
        value: (row) => row.metrics.models?.tokens ?? null,
        render: (row) => {
          const summary = row.metrics.models;
          return summary === null ? <Unavailable /> : formatTokenCount(summary.tokens);
        },
      },
      {
        key: "models_cost",
        label: t(($) => $.models.table.cost),
        align: "right",
        kind: "number",
        dataCol: "models_cost",
        value: (row) => row.metrics.models?.cost ?? null,
        render: (row) => {
          const summary = row.metrics.models;
          return summary === null ? <Unavailable /> : formatUsd(summary.cost);
        },
      },
      numberCol("code_repositories", t(($) => $.code.table.repositories), (m) => m.code_repositories),
      numberCol("code_additions", t(($) => $.code.table.additions), (m) => m.code_additions),
      numberCol("code_deletions", t(($) => $.code.table.deletions), (m) => m.code_deletions),
    ];
  }, [t, adminWorkspaceID, onOpenWorkspace]);

  const activeFilters = Object.entries(filters).filter(([, value]) => value.trim() !== "");
  const filteredGroups = useMemo(() => {
    const groups = groupWorkspacesByCompany(rows);
    const active = Object.entries(filters).filter(([, value]) => value.trim() !== "");
    return groups
      .map((group) => {
        const matching = group.workspaces.filter((workspace) => {
          const row = workspaceTableRow(workspace);
          return active.every(([key, raw]) => {
            const column = columns.find((item) => item.key === key);
            if (!column) return true;
            const query = raw.trim().toLowerCase();
            const value = column.value(row);
            const text = value === null ? "" : String(value).toLowerCase();
            return text.includes(query);
          });
        });
        const sortColumn = columns.find((item) => item.key === sort.key);
        const sorted = [...matching].sort((a, b) => {
          if (!sortColumn) return 0;
          return (
            compareValues(sortColumn.value(workspaceTableRow(a)), sortColumn.value(workspaceTableRow(b)), sort.direction) ||
            (a.name || a.slug).localeCompare(b.name || b.slug)
          );
        });
        return { ...group, workspaces: sorted };
      })
      .filter((group) => group.workspaces.length > 0);
  }, [rows, columns, filters, sort]);

  const toggleSort = (key: string, kind: ColumnDef["kind"]) => {
    setSort((current) =>
      current.key === key
        ? { key, direction: current.direction === "asc" ? "desc" : "asc" }
        : { key, direction: kind === "text" ? "asc" : "desc" },
    );
  };
  const setFilter = (key: string, value: string) => {
    setFilters((current) => ({ ...current, [key]: value }));
  };
  const clearFilter = (key: string) => {
    setFilters((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  };
  const toggleGroup = (key: string) => {
    const willCollapse = !collapsed[key];
    setCollapsed((current) => ({ ...current, [key]: !current[key] }));
    // Re-expanding a group starts from its first ten workspaces again.
    if (willCollapse) {
      setVisibleCounts((current) => {
        if (!(key in current)) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  };
  const loadMore = (key: string) => {
    setVisibleCounts((current) => ({
      ...current,
      [key]: (current[key] ?? GROUP_INITIAL_VISIBLE) + GROUP_LOAD_MORE_STEP,
    }));
  };

  const headerLine = "shadow-[inset_0_-1px_0_var(--surface-border)]";
  const stickyHead = `sticky left-0 top-0 z-40 border-r border-surface-border bg-surface px-4 py-2 text-left align-bottom text-caption font-medium text-muted-foreground ${headerLine}`;
  const otherHead = `sticky top-0 z-30 bg-surface px-2 py-2 align-bottom text-caption font-medium text-muted-foreground ${headerLine}`;
  const stickyCell = "sticky left-0 z-10 border-r border-surface-border bg-surface px-3 py-2";
  const stickyGroupCell = "sticky left-0 z-10 border-r border-surface-border bg-muted px-3 py-2";
  const cell = "whitespace-nowrap px-2 py-2 text-right tabular-nums";
  const groupCell = "whitespace-nowrap px-2 py-2 text-right font-medium tabular-nums";

  const renderSortButton = (column: ColumnDef) => {
    const active = sort.key === column.key;
    const Icon = !active ? ArrowUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown;
    return (
      <button
        type="button"
        onClick={() => toggleSort(column.key, column.kind)}
        className={cn(
          "inline-flex min-w-0 items-center gap-1 rounded-md text-caption font-medium outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
          active ? "text-foreground" : "text-muted-foreground",
          column.align === "right" ? "text-right" : "text-left",
        )}
        aria-label={t(($) => $.table.sort_column, { column: column.label })}
      >
        <span>{column.label}</span>
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      </button>
    );
  };

  const renderHeaderCell = (column: ColumnDef) => {
    const active = sort.key === column.key;
    const hasFilter = (filters[column.key] ?? "").trim() !== "";
    const filter = (
      <ColumnFilter
        column={column}
        value={filters[column.key] ?? ""}
        active={hasFilter}
        onChange={(value) => setFilter(column.key, value)}
        onClear={() => clearFilter(column.key)}
      />
    );
    return (
      <th
        key={column.key}
        scope="col"
        aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}
        className={cn(
          column.key === "workspace" ? stickyHead : otherHead,
          column.align === "right" ? "text-right" : "text-left",
        )}
      >
        <span
          className={cn(
            "flex w-full flex-wrap items-center gap-x-1 gap-y-0.5",
            column.align === "right" ? "justify-end" : "justify-start",
          )}
        >
          {/* Right-aligned columns keep the filter on the left of the label. */}
          {column.align === "right" ? filter : null}
          {renderSortButton(column)}
          {column.align === "right" ? null : filter}
        </span>
      </th>
    );
  };

  return (
    <div data-table-container="detail">
      {activeFilters.length > 0 ? (
        <div data-row="active-filters" className="flex flex-wrap items-center gap-1.5 border-b border-surface-border px-4 py-2.5">
          <span className="inline-flex items-center gap-1.5 text-caption text-muted-foreground">
            <Filter aria-hidden="true" className="size-3.5" />
            {t(($) => $.table.filters_active, { count: activeFilters.length })}
          </span>
          {activeFilters.map(([key, raw]) => {
            const column = columns.find((item) => item.key === key);
            if (!column) return null;
            return (
              <span
                key={key}
                data-filter-chip={key}
                className="inline-flex items-center gap-1 rounded-md border border-surface-border bg-muted/60 py-0.5 ps-2.5 pe-1 text-caption"
              >
                <span className="text-muted-foreground">{column.label}</span>
                <span className="max-w-40 truncate font-medium">{raw.trim()}</span>
                <button
                  type="button"
                  aria-label={t(($) => $.table.remove_filter, { column: column.label })}
                  onClick={() => clearFilter(key)}
                  className="rounded-md p-0.5 text-muted-foreground outline-none transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              </span>
            );
          })}
          <button
            type="button"
            onClick={() => setFilters({})}
            className="ms-auto rounded-md px-2 py-1 text-caption text-muted-foreground outline-none transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          >
            {t(($) => $.table.clear_filters)}
          </button>
        </div>
      ) : null}
      <div
        data-table-scroll="detail"
        role="region"
        aria-label={t(($) => $.table.title)}
        tabIndex={0}
        className="max-h-[min(620px,62vh)] overflow-auto overscroll-contain"
      >
        <table data-table="detail" className="w-full min-w-[960px] table-fixed border-collapse text-body">
          <colgroup>
            <col className="w-[16%]" />
            {columns.slice(1).map((column) => (
              <col key={column.key} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {columns.map(renderHeaderCell)}
            </tr>
          </thead>
          <tbody>
            {filteredGroups.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-4 py-8 text-center text-body text-muted-foreground">
                  {t(($) => $.table.filtered_empty)}
                </td>
              </tr>
            ) : filteredGroups.map((group) => {
              const groupKey = group.domain || "unknown";
              const expanded = !collapsed[groupKey];
              const summary = groupTableRow(group, companyLabel(group));
              // A filter is an explicit lookup, so it shows every match; the
              // plain expanded group starts with its first ten workspaces.
              const visibleCount = activeFilters.length > 0
                ? group.workspaces.length
                : visibleCounts[groupKey] ?? GROUP_INITIAL_VISIBLE;
              const visibleWorkspaces = group.workspaces.slice(0, visibleCount);
              const remaining = group.workspaces.length - visibleWorkspaces.length;
              return (
                <Fragment key={groupKey}>
                  <tr data-company-group={groupKey} data-expanded={expanded ? "true" : "false"} className="border-b border-surface-border bg-muted">
                    {columns.map((column, index) => index === 0 ? (
                      <td key={column.key} className={stickyGroupCell}>
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => toggleGroup(groupKey)}
                          className="inline-flex items-center gap-1.5 rounded-md text-left text-body outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                        >
                          <ChevronRight
                            aria-hidden="true"
                            className={cn(
                              "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                              expanded && "rotate-90",
                            )}
                          />
                          <span className="font-medium">{summary.name}</span>
                          <span className="text-caption font-normal text-muted-foreground">
                            {t(($) => $.company_workspaces, { count: group.workspaces.length })}
                          </span>
                        </button>
                      </td>
                    ) : (
                      <td
                        key={column.key}
                        data-col={column.dataCol}
                        data-summary-col={column.key}
                        className={cn(groupCell, column.align === "left" ? "text-left" : undefined)}
                      >
                        {column.render(summary, locale)}
                      </td>
                    ))}
                  </tr>
                  {expanded ? visibleWorkspaces.map((workspace) => {
                    const row = workspaceTableRow(workspace);
                    return (
                      <tr key={workspace.id} data-workspace={workspace.slug} className="border-b border-surface-border last:border-b-0">
                        {columns.map((column) => (
                          <td
                            key={column.key}
                            data-col={column.dataCol}
                            className={cn(
                              column.key === "workspace" ? stickyCell : cell,
                              column.align === "left" && column.key !== "workspace" ? "text-left" : undefined,
                            )}
                          >
                            {column.render(row, locale)}
                          </td>
                        ))}
                      </tr>
                    );
                  }) : null}
                  {expanded && remaining > 0 ? (
                    <tr data-load-more-row={groupKey} className="border-b border-surface-border last:border-b-0">
                      <td colSpan={columns.length} className="px-4 py-2.5 text-center">
                        <button
                          type="button"
                          data-load-more={groupKey}
                          onClick={() => loadMore(groupKey)}
                          className="inline-flex h-7 items-center rounded-md border border-surface-border bg-surface px-3 text-label text-foreground outline-none transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                        >
                          {t(($) => $.table.load_more)}
                        </button>
                        <span className="ms-2 text-caption text-muted-foreground">
                          {t(($) => $.table.load_more_progress, {
                            shown: visibleWorkspaces.length,
                            total: group.workspaces.length,
                          })}
                        </span>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ColumnFilter({
  column,
  value,
  active,
  onChange,
  onClear,
}: {
  column: ColumnDef;
  value: string;
  active: boolean;
  onChange: (value: string) => void;
  onClear: () => void;
}) {
  const { t } = useCompanyUsageT();
  const inputId = useId();
  const label = t(($) => $.table.filter_column, { column: column.label });
  return (
    <Popover>
      <PopoverTrigger
        aria-label={label}
        title={label}
        aria-pressed={active}
        className={cn(
          "inline-flex size-6 shrink-0 items-center justify-center rounded-md outline-none transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
          active ? "bg-brand/10 text-brand" : "text-muted-foreground/70",
        )}
      >
        {active ? <FilterX aria-hidden="true" className="size-3.5" /> : <Filter aria-hidden="true" className="size-3.5" />}
      </PopoverTrigger>
      <PopoverContent align={column.align === "right" ? "end" : "start"} className="w-60 gap-2 p-3">
        <label htmlFor={inputId} className="text-caption font-medium text-muted-foreground">
          {column.label}
        </label>
        <Input
          id={inputId}
          autoFocus
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={t(($) => $.table.filter_placeholder)}
          aria-label={label}
          className="h-8 text-body"
        />
        {active ? (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={onClear}
              className="rounded-md px-2 py-1 text-caption text-muted-foreground outline-none transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
            >
              {t(($) => $.table.clear_filter)}
            </button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
