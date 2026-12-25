"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { RefreshCw, Users } from "@multica/ui/icons";
import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { Button } from "@multica/ui/components/ui/button";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@multica/ui/components/ui/chart";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import {
  MEMBER_ACTIVITY_MEASURES,
  MEMBER_ACTIVITY_PERIODS,
  memberActivityOptions,
  type MemberActivity,
  type MemberActivityPeriod,
  type MemberActivityPerson,
} from "@multica/core/dashboard";
import { resolvePublicFileUrl } from "@multica/core/workspace/avatar-url";
import { useLocale } from "../../i18n";
import { CollectionPageState } from "../../layout/collection-page";
import {
  CollectionDataTable,
  type CollectionDataTableColumn,
} from "../../layout/collection-list/collection-data-table";
import { formatActivityChartDay } from "../../resources/activity-time";
import { KpiCard } from "../../runtimes/components/shared";
import { Segmented } from "../components/dashboard-shared";
import { useMemberActivityT } from "./i18n";
import {
  nextMemberActivitySort,
  sortMemberActivity,
  type MemberActivitySort,
  type MemberActivitySortKey,
} from "./member-activity-model";

/**
 * How many of the workspace's people use chat and issues, and how much
 * (VERT-FEAT-15). It counts recorded actions, so it says so: page views leave
 * no record. Every figure carries its definition, and one the server could not
 * read is named as unavailable instead of shown as zero.
 */
export function MemberActivityTab({ wsId, timezone }: { wsId: string; timezone: string }) {
  const { t } = useMemberActivityT();
  const [days, setDays] = useState<MemberActivityPeriod>(30);
  const query = useQuery(memberActivityOptions(wsId, days, timezone));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-body">{t(($) => $.note)}</p>
          <p className="text-caption text-muted-foreground">{t(($) => $.scope)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Segmented
            label={t(($) => $.period_label)}
            value={days}
            onChange={setDays}
            options={MEMBER_ACTIVITY_PERIODS.map((value) => ({
              value,
              label: t(($) => $.period, { days: value }),
            }))}
          />
          <IconButton
            label={t(($) => $.refresh)}
            tooltipSide="bottom"
            className="text-muted-foreground"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
          >
            <RefreshCw className={query.isFetching ? "animate-spin motion-reduce:animate-none" : undefined} />
          </IconButton>
        </div>
      </div>
      {query.data ? (
        <MemberActivityReport data={query.data} timezone={timezone} />
      ) : query.isError ? (
        <CollectionPageState
          role="alert"
          icon={Users}
          title={t(($) => $.error_title)}
          actions={
            <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
              {t(($) => $.retry)}
            </Button>
          }
        />
      ) : (
        <>
          <Skeleton className="h-56 rounded-lg" />
          <Skeleton className="h-56 rounded-lg" />
          <Skeleton className="h-48 rounded-lg" />
        </>
      )}
    </div>
  );
}

const KPIS = ["active_members", ...MEMBER_ACTIVITY_MEASURES, "group_channel_messages"] as const;

function MemberActivityReport({ data, timezone }: { data: MemberActivity; timezone: string }) {
  const { t } = useMemberActivityT();
  const locale = useLocale();
  const { totals } = data;
  return (
    <>
      <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2 lg:grid-cols-3">
        {KPIS.map((key) => {
          const definition = t(($) => $.measures[key].definition);
          return (
            <div key={key} data-measure={key} className="bg-card">
              <KpiCard
                label={t(($) => $.measures[key].name)}
                value={totals[key] === null ? <Unavailable /> : totals[key].toLocaleString(locale)}
                hint={
                  key === "active_members" && totals.members !== null
                    ? `${t(($) => $.of_members, { count: totals.members })} ${definition}`
                    : definition
                }
              />
            </div>
          );
        })}
      </div>
      <Panel
        title={t(($) => $.trend.title)}
        description={t(($) => $.trend.definition, { timezone })}
      >
        <div className="p-4">
          {data.daily.some((day) => day.active_members === null) ? (
            <div className="flex h-40 items-center justify-center">
              <Unavailable />
            </div>
          ) : (
            <ActiveMembersChart daily={data.daily} />
          )}
        </div>
      </Panel>
      <Panel title={t(($) => $.table.title)}>
        <MemberActivityTable members={data.members} activeKnown={totals.active_members !== null} />
      </Panel>
    </>
  );
}

function Unavailable() {
  const { t } = useMemberActivityT();
  return <span className="text-body font-normal text-muted-foreground">{t(($) => $.unavailable)}</span>;
}

function Panel({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <div className="space-y-1 border-b px-4 py-3">
        <h2 className="text-body font-medium">{title}</h2>
        {description ? <p className="text-caption text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </div>
  );
}

function ActiveMembersChart({ daily }: { daily: MemberActivity["daily"] }) {
  const { t } = useMemberActivityT();
  const locale = useLocale();
  const config = {
    active_members: { label: t(($) => $.measures.active_members.name), color: "var(--chart-1)" },
  } satisfies ChartConfig;
  const data = useMemo(
    () => daily.map((day) => ({ ...day, label: formatActivityChartDay(day.date, locale) })),
    [daily, locale],
  );
  return (
    <ChartContainer config={config} className="aspect-[4/1] min-h-40 w-full">
      <BarChart data={data} margin={{ left: 0, right: 0, top: 4, bottom: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" />
        <YAxis tickLine={false} axisLine={false} tickMargin={8} allowDecimals={false} width="auto" />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Bar dataKey="active_members" fill="var(--color-active_members)" radius={[3, 3, 0, 0]} />
      </BarChart>
    </ChartContainer>
  );
}

function MemberActivityTable({
  members,
  activeKnown,
}: {
  members: readonly MemberActivityPerson[];
  /** False when active days could not be worked out; a missing day then says nothing. */
  activeKnown: boolean;
}) {
  const { t } = useMemberActivityT();
  const locale = useLocale();
  // By name, not by volume: this shows who uses what, not a ranking of people.
  const [sort, setSort] = useState<MemberActivitySort>({ key: "name", direction: "asc" });
  const rows = useMemo(() => sortMemberActivity(members, sort, locale), [members, sort, locale]);

  const columns: CollectionDataTableColumn<MemberActivityPerson>[] = [
    {
      key: "name",
      sortKey: "name",
      header: t(($) => $.table.name),
      width: "w-[24%]",
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-2">
          <ActorAvatar
            name={row.name}
            initials={row.name.slice(0, 2).toUpperCase()}
            avatarUrl={resolvePublicFileUrl(row.avatar_url)}
            size="sm"
          />
          <span className="truncate" title={row.name}>{row.name}</span>
        </span>
      ),
    },
    {
      key: "last_active_on",
      sortKey: "last_active_on",
      header: t(($) => $.table.last_active),
      width: "w-[20%]",
      cell: (row) =>
        !activeKnown ? (
          <Unavailable />
        ) : (
          (row.last_active_on ?? <span className="text-muted-foreground">{t(($) => $.table.never)}</span>)
        ),
    },
    ...MEMBER_ACTIVITY_MEASURES.map((key): CollectionDataTableColumn<MemberActivityPerson> => ({
      key,
      sortKey: key,
      header: t(($) => $.measures[key].name),
      width: "w-[14%]",
      align: "right",
      cellClassName: "tabular-nums",
      cell: (row) => (row[key] === null ? <Unavailable /> : row[key].toLocaleString(locale)),
    })),
  ];

  return (
    <CollectionDataTable
      label={t(($) => $.table.title)}
      columns={columns}
      rows={rows}
      getRowId={(row) => row.user_id}
      tableClassName="min-w-192"
      empty={<p className="text-body text-muted-foreground">{t(($) => $.table.empty)}</p>}
      sort={{
        field: sort.key,
        direction: sort.direction,
        onToggle: (field) =>
          setSort((current) => nextMemberActivitySort(current, field as MemberActivitySortKey)),
      }}
    />
  );
}
