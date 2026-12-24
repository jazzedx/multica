"use client";

import { Fragment, useId, useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Filter, FilterX, X } from "@multica/ui/icons";
import { Input } from "@multica/ui/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import type { CompanyUsageWorkspace } from "@multica/core/company-usage";
import { cn } from "@multica/ui/lib/utils";
import { useLocale } from "../i18n";
import { formatTokenCount } from "../common/format-token-count";
import { formatUsd } from "../runtimes/utils";
import { useCompanyUsageT } from "./i18n";
import { groupWorkspacesByCompany } from "./company-usage-model";
import {
  CountValue,
  RateValue,
  Unavailable,
  WorkspaceName,
  successDenominator,
  workspaceModelSummary,
} from "./company-usage-shared";

type SortDirection = "asc" | "desc";
type SortValue = number | string | null;

interface ColumnDef {
  key: string;
  label: string;
  align: "left" | "right";
  kind: "text" | "number";
  value: (row: CompanyUsageWorkspace) => SortValue;
  render: (row: CompanyUsageWorkspace, locale: string) => ReactNode;
  /** Extra data attribute for one cell (kept for tests reading model cells). */
  dataCol?: string;
}

function rate(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null || denominator <= 0) return null;
  return Math.round((numerator / denominator) * 100);
}

/** The default order: most members first, ties by workspace name. */
const DEFAULT_SORT = { key: "members", direction: "desc" as SortDirection };

function compareValues(a: SortValue, b: SortValue, direction: SortDirection): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const order = typeof a === "number" && typeof b === "number"
    ? a - b
    : String(a).localeCompare(String(b));
  return direction === "asc" ? order : -order;
}

/**
 * The merged per-workspace detail table. Every column header sorts (another
 * click reverses the order) and carries a filter popover; rows stay grouped by
 * company and start sorted by member count, largest first.
 */
export function CompanyWorkspaceTable({
  rows,
  adminWorkspaceID,
}: {
  rows: readonly CompanyUsageWorkspace[];
  adminWorkspaceID: string;
}) {
  const { t } = useCompanyUsageT();
  const locale = useLocale();
  const [sort, setSort] = useState<{ key: string; direction: SortDirection }>(DEFAULT_SORT);
  const [filters, setFilters] = useState<Record<string, string>>({});

  const columns = useMemo<ColumnDef[]>(() => {
    const numberCol = (
      key: string,
      label: string,
      pick: (row: CompanyUsageWorkspace) => number | null,
      dataCol?: string,
    ): ColumnDef => ({
      key,
      label,
      align: "right",
      kind: "number",
      dataCol,
      value: (row) => pick(row),
      render: (row, loc) => <CountValue value={pick(row)} locale={loc} />,
    });
    const textCol = (
      key: string,
      label: string,
      pick: (row: CompanyUsageWorkspace) => string | null,
    ): ColumnDef => ({
      key,
      label,
      align: "left",
      kind: "text",
      value: (row) => pick(row),
      render: (row) => pick(row) ?? t(($) => $.table.none),
    });
    const rateCol = (
      key: string,
      label: string,
      numerator: (row: CompanyUsageWorkspace) => number | null,
      denominator: (row: CompanyUsageWorkspace) => number | null,
    ): ColumnDef => ({
      key,
      label,
      align: "right",
      kind: "number",
      value: (row) => rate(numerator(row), denominator(row)),
      render: (row) => <RateValue numerator={numerator(row)} denominator={denominator(row)} />,
    });
    const modelSummary = (row: CompanyUsageWorkspace) => workspaceModelSummary(row.models);
    return [
      {
        key: "workspace",
        label: t(($) => $.table.workspace),
        align: "left",
        kind: "text",
        value: (row) => row.name || row.slug,
        render: (row) => (
          <WorkspaceName row={row} isAdminWorkspace={row.id === adminWorkspaceID} />
        ),
      },
      numberCol("members", t(($) => $.table.members), (row) => row.members),
      numberCol("active_members", t(($) => $.table.active_members), (row) => row.active_members),
      numberCol("chats_started", t(($) => $.table.chats_started), (row) => row.chats_started),
      numberCol("messages_sent", t(($) => $.table.messages_sent), (row) => row.messages_sent),
      numberCol("issues_created", t(($) => $.table.issues_created), (row) => row.issues_created),
      numberCol("comments", t(($) => $.table.comments), (row) => row.comments),
      textCol("last_active_on", t(($) => $.table.last_active), (row) => row.last_active_on),
      numberCol("agents_total", t(($) => $.agents.table.agents), (row) => row.agents.total),
      numberCol("agents_runs", t(($) => $.agents.table.runs), (row) => row.agents.runs),
      numberCol("agents_succeeded", t(($) => $.agents.table.succeeded), (row) => row.agents.runs_succeeded),
      numberCol("agents_failed", t(($) => $.agents.table.failed), (row) => row.agents.runs_failed),
      numberCol("agents_cancelled", t(($) => $.agents.table.cancelled), (row) => row.agents.runs_cancelled),
      rateCol(
        "agents_success_rate",
        t(($) => $.agents.table.success_rate),
        (row) => row.agents.runs_succeeded,
        (row) => successDenominator(row.agents.runs_succeeded, row.agents.runs_failed),
      ),
      numberCol("tasks_created", t(($) => $.tasks.table.created), (row) => row.tasks.created),
      numberCol("tasks_done", t(($) => $.tasks.table.done), (row) => row.tasks.done),
      numberCol("tasks_closed", t(($) => $.tasks.table.closed), (row) => row.tasks.closed),
      numberCol("tasks_completed", t(($) => $.tasks.table.completed), (row) => row.tasks.completed),
      rateCol(
        "tasks_completion_rate",
        t(($) => $.tasks.table.completion_rate),
        (row) => row.tasks.done,
        (row) => row.tasks.created,
      ),
      {
        key: "models_count",
        label: t(($) => $.models.table.count),
        align: "right",
        kind: "number",
        dataCol: "models_count",
        value: (row) => modelSummary(row)?.count ?? null,
        render: (row, loc) => {
          const summary = modelSummary(row);
          return summary === null ? <Unavailable /> : summary.count.toLocaleString(loc);
        },
      },
      {
        key: "models_tokens",
        label: t(($) => $.models.table.tokens),
        align: "right",
        kind: "number",
        dataCol: "models_tokens",
        value: (row) => modelSummary(row)?.tokens ?? null,
        render: (row) => {
          const summary = modelSummary(row);
          return summary === null ? <Unavailable /> : formatTokenCount(summary.tokens);
        },
      },
      {
        key: "models_cost",
        label: t(($) => $.models.table.cost),
        align: "right",
        kind: "number",
        dataCol: "models_cost",
        value: (row) => modelSummary(row)?.cost ?? null,
        render: (row) => {
          const summary = modelSummary(row);
          return summary === null ? <Unavailable /> : formatUsd(summary.cost);
        },
      },
      numberCol("code_repositories", t(($) => $.code.table.repositories), (row) => row.code.repositories),
      numberCol("code_commits", t(($) => $.code.table.commits), (row) => row.code.commits),
      numberCol("code_additions", t(($) => $.code.table.additions), (row) => row.code.additions),
      numberCol("code_deletions", t(($) => $.code.table.deletions), (row) => row.code.deletions),
    ];
  }, [t, adminWorkspaceID]);

  const activeFilters = Object.entries(filters).filter(([, value]) => value.trim() !== "");
  const filteredGroups = useMemo(() => {
    const groups = groupWorkspacesByCompany(rows);
    const active = Object.entries(filters).filter(([, value]) => value.trim() !== "");
    return groups
      .map((group) => {
        const matching = group.workspaces.filter((row) =>
          active.every(([key, raw]) => {
            const column = columns.find((item) => item.key === key);
            if (!column) return true;
            const query = raw.trim().toLowerCase();
            const value = column.value(row);
            const text = value === null ? "" : String(value).toLowerCase();
            return text.includes(query);
          }),
        );
        const sortColumn = columns.find((item) => item.key === sort.key);
        const sorted = [...matching].sort((a, b) => {
          if (!sortColumn) return 0;
          return (
            compareValues(sortColumn.value(a), sortColumn.value(b), sort.direction) ||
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

  const groupHead = "border-l border-surface-border px-3 py-2 text-center text-caption font-medium text-muted-foreground";
  const stickyHead = "sticky left-0 z-20 border-r border-surface-border bg-surface px-4 py-2 text-left align-bottom text-caption font-medium text-muted-foreground";
  const stickyCell = "sticky left-0 z-10 border-r border-surface-border bg-surface px-4 py-2";
  const cell = "whitespace-nowrap px-3 py-2 text-right tabular-nums";

  const renderSortButton = (column: ColumnDef) => {
    const active = sort.key === column.key;
    const Icon = !active ? ArrowUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown;
    return (
      <button
        type="button"
        onClick={() => toggleSort(column.key, column.kind)}
        className={cn(
          "inline-flex items-center gap-1 rounded-md text-caption font-medium outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
          active ? "text-foreground" : "text-muted-foreground",
        )}
        aria-label={t(($) => $.table.sort_column, { column: column.label })}
      >
        <span>{column.label}</span>
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      </button>
    );
  };

  const renderHeaderCell = (column: ColumnDef, sticky = false) => {
    const active = sort.key === column.key;
    const hasFilter = (filters[column.key] ?? "").trim() !== "";
    return (
      <th
        key={column.key}
        scope="col"
        aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}
        className={cn(
          "whitespace-nowrap px-3 py-2",
          sticky ? stickyHead : column.align === "right" ? "text-right" : "text-left",
        )}
      >
        <span
          className={cn(
            "inline-flex items-center gap-0.5",
            column.align === "right" && !sticky ? "flex-row-reverse" : undefined,
          )}
        >
          {renderSortButton(column)}
          <ColumnFilter
            column={column}
            value={filters[column.key] ?? ""}
            active={hasFilter}
            onChange={(value) => setFilter(column.key, value)}
            onClear={() => clearFilter(column.key)}
          />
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
      <div className="overflow-x-auto">
      <table data-table="detail" className="w-full min-w-max border-collapse text-body">
        <thead>
          <tr className="border-b border-surface-border">
            <th
              rowSpan={2}
              scope="col"
              aria-sort={sort.key === "workspace" ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}
              className={stickyHead}
            >
              <span className="inline-flex items-center gap-0.5">
                {renderSortButton(columns[0]!)}
                <ColumnFilter
                  column={columns[0]!}
                  value={filters[columns[0]!.key] ?? ""}
                  active={(filters[columns[0]!.key] ?? "").trim() !== ""}
                  onChange={(value) => setFilter(columns[0]!.key, value)}
                  onClear={() => clearFilter(columns[0]!.key)}
                />
              </span>
            </th>
            <th colSpan={7} scope="colgroup" className={groupHead}>{t(($) => $.table.groups.activity)}</th>
            <th colSpan={6} scope="colgroup" className={groupHead}>{t(($) => $.table.groups.agents)}</th>
            <th colSpan={5} scope="colgroup" className={groupHead}>{t(($) => $.table.groups.tasks)}</th>
            <th colSpan={3} scope="colgroup" className={groupHead}>{t(($) => $.table.groups.models)}</th>
            <th colSpan={4} scope="colgroup" className={groupHead}>{t(($) => $.table.groups.code)}</th>
          </tr>
          <tr className="border-b border-surface-border">
            {columns.slice(1).map((column) => renderHeaderCell(column))}
          </tr>
        </thead>
        <tbody>
          {filteredGroups.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="px-4 py-8 text-center text-body text-muted-foreground">
                {t(($) => $.table.filtered_empty)}
              </td>
            </tr>
          ) : filteredGroups.map((group) => (
            <Fragment key={group.domain || "unknown"}>
              <tr data-company-group={group.domain || "unknown"} className="border-b bg-muted/60">
                <th colSpan={columns.length} scope="colgroup" className="sticky left-0 px-4 py-1.5 text-left text-caption font-medium text-muted-foreground">
                  {group.company === "hustcad"
                    ? t(($) => $.companies.hustcad)
                    : group.company === "poissonsoft"
                      ? t(($) => $.companies.poissonsoft)
                      : group.domain || t(($) => $.companies.unknown)}
                  <span className="ms-2 font-normal">{t(($) => $.company_workspaces, { count: group.workspaces.length })}</span>
                </th>
              </tr>
              {group.workspaces.map((row) => (
                <tr key={row.id} data-workspace={row.slug} className="border-b last:border-b-0">
                  {columns.map((column, index) => (
                    <td
                      key={column.key}
                      data-col={column.dataCol}
                      className={cn(
                        index === 0 ? stickyCell : cell,
                        column.align === "left" && index !== 0 ? "text-left" : undefined,
                        column.key === "last_active_on" ? "text-muted-foreground" : undefined,
                      )}
                    >
                      {column.render(row, locale)}
                    </td>
                  ))}
                </tr>
              ))}
            </Fragment>
          ))}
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
