"use client";

import { useMemo } from "react";
import { useLocale } from "../../i18n/use-locale";
import { calendarDateInTz, formatActivityClock } from "../../resources/activity-time";
import { TablePager } from "../../common/table-pager";
import { displayOrigin, pipelinePage } from "./pipeline-board-model";
import { PipelineLineDelta } from "./pipeline-line-delta";
import { PipelineOriginChip, PipelineOriginFilterChip } from "./pipeline-origin-chip";
import { ORIGIN_FILTERS, originFilterCounts, type OriginFilter } from "./pipeline-origin";
import { PipelineRepositoryCell } from "./pipeline-repository-cell";
import { PipelineTaskLink } from "./pipeline-task-link";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { useWorkspacePaths } from "@multica/core/paths";
import { AppLink } from "../../navigation";
import { EllipsisText } from "../ellipsis-text";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@multica/ui/components/ui/select";
import type { OriginTotals } from "@multica/core/resources";
import type { CollaborationIndex } from "../boards-model";
import { useBoardsT } from "../i18n";
import type { PipelineCommitRow } from "./pipeline-board-model";

const ALL_MEMBERS = "__all__";

type Props = {
  rows: PipelineCommitRow[];
  /** Window totals behind the filter chips; null when the backend did not report them. */
  origin: OriginTotals | null;
  authors: string[];
  originFilter: OriginFilter;
  onOriginFilterChange: (filter: OriginFilter) => void;
  memberFilter: string | null;
  onMemberFilterChange: (author: string | null) => void;
  page: number;
  perPage: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  tz: string;
  showRepository?: boolean;
  ambiguousNames: ReadonlySet<string>;
  collaborationIndex: CollaborationIndex | null;
  /** Repositories are still loading, so no rows does not mean no commits. */
  loading?: boolean;
};

export function PipelineCommitTable({
  rows,
  origin,
  authors,
  originFilter,
  onOriginFilterChange,
  memberFilter,
  onMemberFilterChange,
  page,
  perPage,
  onPageChange,
  onPageSizeChange,
  tz,
  showRepository,
  ambiguousNames,
  collaborationIndex,
  loading,
}: Props) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const paths = useWorkspacePaths();
  const counts = originFilterCounts(origin);
  // The "all" chip tracks the list's own-commit total so the chip and the
  // pager never disagree; the per-type chips come from the window totals.
  const chipCounts = { ...counts, all: rows.length };
  const filtered = useMemo(
    () =>
      rows.filter(
        (row) =>
          (originFilter === "all" || displayOrigin(row.origin) === originFilter) &&
          (memberFilter == null || row.author === memberFilter),
      ),
    [memberFilter, originFilter, rows],
  );
  const flat = pipelinePage(filtered, page, perPage);
  const memberItems = [
    { value: ALL_MEMBERS, label: t(($) => $.pipeline.member_filter_all) },
    ...authors.map((author) => ({ value: author, label: author })),
  ];

  const pager =
    rows.length === 0 ? null : (
      <TablePager
        page={flat.page}
        pageSize={perPage}
        total={filtered.length}
        pageSizeOptions={[10, 20, 50]}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
        ariaLabel={t(($) => $.pipeline.commits_pager_label)}
      />
    );

  const renderRow = (row: PipelineCommitRow) => {
    const day = calendarDateInTz(row.committedAt, tz);
    const clock = formatActivityClock(row.committedAt, locale, tz);
    const href = row.repositoryId
      ? paths.repositoryActivity(row.repositoryId, row.sha)
      : null;
    return (
      <tr key={row.key} className="border-b last:border-b-0 hover:bg-surface-hover">
        <td className="whitespace-nowrap px-4 py-2 text-muted-foreground tabular-nums">
          {day} {clock}
        </td>
        {showRepository ? (
          <td className="px-3 py-2 text-muted-foreground">
            <PipelineRepositoryCell
              name={row.repositoryName}
              provider={row.repositoryProvider}
              ambiguous={row.repositoryName != null && ambiguousNames.has(row.repositoryName)}
            />
          </td>
        ) : null}
        <td className="px-3 py-2">
          <TruncatedTooltip content={`${row.shortSha} ${row.subject}`}>
            {href ? (
              <AppLink
                href={href}
                className="block min-w-0 truncate hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="font-mono font-medium">{row.shortSha}</span>{" "}
                <span>{row.subject}</span>
              </AppLink>
            ) : (
              <span className="block min-w-0 truncate">
                <span className="font-mono font-medium">{row.shortSha}</span>{" "}
                <span>{row.subject}</span>
              </span>
            )}
          </TruncatedTooltip>
        </td>
        <td className="px-3 py-2">
          <EllipsisText content={row.author} />
        </td>
        <td className="px-3 py-2">
          <PipelineOriginChip origin={row.origin} />
        </td>
        <td className="px-3 py-2">
          <PipelineLineDelta added={row.additions} removed={row.deletions} />
        </td>
        <td className="whitespace-nowrap px-2 py-2">
          {row.taskId ? (
            <PipelineTaskLink taskId={row.taskId} collaborationIndex={collaborationIndex} />
          ) : (
            <span className="text-muted-foreground">{t(($) => $.pipeline.task_none)}</span>
          )}
        </td>
      </tr>
    );
  };

  // Fixed layout makes the column widths binding — under auto layout a long
  // commit subject widened the table instead of truncating. The subject column
  // is the one without a width and takes the space the sized columns leave;
  // `min-w-288` keeps at least 280px for it before the wrapper scrolls.
  const colGroup = (
    <colgroup>
      <col className="w-44" />
      {showRepository ? <col className="w-40" /> : null}
      <col />
      <col className="w-36" />
      <col className="w-36" />
      <col className="w-32" />
      <col className="w-30" />
    </colgroup>
  );

  return (
    <section id="pipeline-commit-section" className="overflow-hidden rounded-xl border bg-card scroll-mt-3">
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
        <h3 className="text-label font-medium">{t(($) => $.pipeline.commits_title, { count: rows.length })}</h3>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-2 pb-2">
        <div role="group" aria-label={t(($) => $.pipeline.col_origin)} className="flex flex-wrap items-center gap-1.5">
          {ORIGIN_FILTERS.map((filter) => (
            <PipelineOriginFilterChip
              key={filter}
              filter={filter}
              count={chipCounts[filter]}
              pressed={originFilter === filter}
              onClick={() => onOriginFilterChange(filter)}
            />
          ))}
        </div>
        <Select
          value={memberFilter ?? ALL_MEMBERS}
          onValueChange={(next) => {
            if (!next) return;
            onMemberFilterChange(next === ALL_MEMBERS ? null : next);
          }}
          items={memberItems}
        >
          <SelectTrigger size="sm" className="h-7 w-40 min-w-0" aria-label={t(($) => $.pipeline.col_member)}>
            <SelectValue>
              {(selected) => (
                <EllipsisText
                  content={memberItems.find((item) => item.value === (selected as string | null))?.label ?? memberFilter ?? ""}
                  className="flex-1 text-left"
                />
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="start" alignItemWithTrigger={false} side="bottom">
            {memberItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                <EllipsisText content={item.label} className="flex-1" />
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {loading && filtered.length === 0 ? (
        <p className="px-4 py-8 text-center text-caption text-muted-foreground">{t(($) => $.pipeline.activity_loading)}</p>
      ) : rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-caption text-muted-foreground">{t(($) => $.pipeline.commits_empty)}</p>
      ) : filtered.length === 0 ? (
        <p className="px-4 py-8 text-center text-caption text-muted-foreground">{t(($) => $.pipeline.commits_empty_filtered)}</p>
      ) : (
        <div className="overflow-x-auto">
          {/* Header and body are separate tables sharing one colgroup, so the
              column widths bind identically in both. The header sits above the
              scrolling body, keeping the vertical scrollbar on the rows only —
              it never runs past the header. Both reserve a scrollbar gutter so
              their content widths match whether or not the body shows a bar. */}
          <div className="overflow-y-auto [scrollbar-gutter:stable]">
            <table className="w-full min-w-288 table-fixed border-collapse text-caption">
              {colGroup}
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="px-4 py-2 font-medium">{t(($) => $.pipeline.col_time)}</th>
                  {showRepository ? (
                    <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_repo)}</th>
                  ) : null}
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_commit)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_member)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_origin)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_delta)}</th>
                  <th className="px-3 py-2 font-medium">{t(($) => $.pipeline.col_task)}</th>
                </tr>
              </thead>
            </table>
          </div>
          <div
            className={`overflow-y-auto [scrollbar-gutter:stable]${filtered.length > 12 ? " max-h-[min(70vh,520px)]" : ""}`}
          >
            <table className="w-full min-w-288 table-fixed border-collapse text-caption">
              {colGroup}
              <tbody>{flat.rows.map(renderRow)}</tbody>
            </table>
          </div>
        </div>
      )}
      {pager}
    </section>
  );
}
