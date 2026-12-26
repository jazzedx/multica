"use client";

import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import type { Repository, RepositoryActivity } from "@multica/core/resources";
import { humanMembers } from "@multica/core/workspace/members";
import { memberListOptions } from "@multica/core/workspace/queries";
import { useWorkspaceAdmin } from "../explain";
import { toast } from "sonner";
import { useWorkspacePaths } from "@multica/core/paths";
import { useLocale } from "../i18n/use-locale";
import { BoardSelect } from "../common/board-select";
import { useViewingTimezone } from "../common/use-viewing-timezone";
import {
  calendarDateInTz,
  formatActivityClock,
  formatActivityDayHeading,
  localCalendarDayRange,
  shiftCalendarDay,
  todayInTz,
} from "./activity-time";
import { Input } from "@multica/ui/components/ui/input";
import { GitBranch, GitMerge } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { ActivityMetrics } from "./activity-summary";
import { AppLink, useNavigation } from "../navigation";
import {
  Delta,
  panel,
  QueryState,
  rowClass,
  Section,
  useResourceText,
  withParams,
  patchedParams,
} from "./shared";

export type RepoData = { repository: Repository; data: RepositoryActivity };

const presetDays = new Set([1, 3, 7, 30]);

function parseCalendarDate(dateStr: string | null) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split("-").map(Number);
  const date = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  return Number.isNaN(date.getTime()) ? null : dateStr;
}

function defaultCustomRange(tz: string) {
  const untilDate = todayInTz(tz);
  const sinceDate = shiftCalendarDay(untilDate, -6);
  const range = localCalendarDayRange(sinceDate, untilDate);
  return {
    sinceDate,
    untilDate,
    dayCount: 7,
    range,
  };
}

export function useFilters() {
  const viewTZ = useViewingTimezone();
  const nav = useNavigation();
  const params = nav.searchParams;
  const daysParam = params.get("days");
  const filter = params.get("type");
  const kind = filter === "commit" || filter === "merge" ? filter : "all";
  const update = (patch: Record<string, string | null>) =>
    nav.replaceSearch?.(
      patchedParams(params, {
        page: null,
        ...(nav.pathname.endsWith("/repositories") ? { listPage: null } : {}),
        focus: null,
        ...patch,
      }),
    );

  if (daysParam === "custom") {
    const sinceDate = parseCalendarDate(params.get("since"));
    const untilDate = parseCalendarDate(params.get("until"));
    if (sinceDate && untilDate && sinceDate <= untilDate) {
      const range = localCalendarDayRange(sinceDate, untilDate);
      const [sy, sm, sd] = sinceDate.split("-").map(Number);
      const [ey, em, ed] = untilDate.split("-").map(Number);
      const dayCount =
        Math.floor(
          (Date.UTC(ey ?? 1970, (em ?? 1) - 1, ed ?? 1) -
            Date.UTC(sy ?? 1970, (sm ?? 1) - 1, sd ?? 1)) /
            86_400_000,
        ) + 1;
      return {
        period: "custom" as const,
        dayCount,
        kind,
        range,
        sinceDate,
        untilDate,
        update,
      };
    }
    const fallback = defaultCustomRange(viewTZ);
    return {
      period: "custom" as const,
      dayCount: fallback.dayCount,
      kind,
      range: fallback.range,
      sinceDate: fallback.sinceDate,
      untilDate: fallback.untilDate,
      update,
    };
  }

  const parsed = Number(daysParam);
  const dayCount = presetDays.has(parsed) ? parsed : 7;
  const untilDate = todayInTz(viewTZ);
  const sinceDate = shiftCalendarDay(untilDate, -(dayCount - 1));
  const range = localCalendarDayRange(sinceDate, untilDate);
  return {
    period: String(dayCount),
    dayCount,
    kind,
    range,
    sinceDate,
    untilDate,
    update,
  };
}
export function RangePicker() {
  const text = useResourceText();
  const { period, sinceDate, untilDate, update } = useFilters();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <BoardSelect
        ariaLabel={text("period")}
        matchTriggerWidth={false}
        value={period}
        onChange={(value) => {
          if (value === "custom") {
            update({
              days: "custom",
              since: sinceDate,
              until: untilDate,
            });
            return;
          }
          update({ days: value, since: null, until: null });
        }}
        options={[
          { value: "7", label: text("week") },
          { value: "30", label: text("thirty_days") },
          { value: "3", label: text("three_days") },
          { value: "1", label: text("today") },
          { value: "custom", label: text("period_custom") },
        ]}
      />
      {period === "custom" && (
        <>
          <Input
            type="date"
            aria-label={text("range_start")}
            className="h-7 w-42 md:text-label"
            value={sinceDate}
            max={untilDate}
            onChange={(e) =>
              update({
                days: "custom",
                since: e.target.value || sinceDate,
                until: untilDate,
              })
            }
          />
          <span className="text-caption text-muted-foreground" aria-hidden>
            —
          </span>
          <Input
            type="date"
            aria-label={text("range_end")}
            className="h-7 w-42 md:text-label"
            value={untilDate}
            min={sinceDate}
            onChange={(e) =>
              update({
                days: "custom",
                since: sinceDate,
                until: e.target.value || untilDate,
              })
            }
          />
        </>
      )}
    </div>
  );
}
export function ActivitySummary({
  rows,
  repositoryCount,
}: {
  rows: RepoData[];
  repositoryCount?: number;
}) {
  const { dayCount, range } = useFilters();
  return (
    <ActivityMetrics
      rows={rows}
      days={dayCount}
      since={range.since}
      repositoryCount={repositoryCount}
    />
  );
}
type Contributor =
  | RepositoryActivity["contributors"][number]
  | NonNullable<RepositoryActivity["authors"]>[number];
function sumLines(a: number | null, b: number | null) {
  return a === null || b === null ? null : a + b;
}
type PlatformUserCandidate = { user_id: string; name: string; email: string };

function PlatformUserBadge({ contributor: c }: { contributor: Contributor }) {
  const t = useResourceText();
  const name = c.platform_user_name || c.platform_user_id;
  if (!name)
    return <span className="text-muted-foreground">{t("platform_user_unmatched")}</span>;
  return (
    <span className="block">
      <span className="block break-words font-medium">{name}</span>
      <small className="text-muted-foreground">
        {t(c.platform_match === "manual" ? "platform_user_manual" : "platform_user_auto")}
      </small>
    </span>
  );
}

function PlatformUserCell({
  contributor: c,
  isAdmin,
  members,
}: {
  contributor: Contributor;
  isAdmin: boolean;
  members: PlatformUserCandidate[];
}) {
  const t = useResourceText();
  const wsId = useWorkspaceId();
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (nextUserId: string) => {
      const path = `/api/workspaces/${wsId}/repository-activity/author-bindings`;
      if (nextUserId)
        return api.request(path, {
          method: "PUT",
          body: JSON.stringify({ author: c.name, user_id: nextUserId }),
        });
      return api.request(`${path}?author=${encodeURIComponent(c.name)}`, {
        method: "DELETE",
      });
    },
    onSuccess: () => {
      toast.success(t("platform_user_saved"));
      void client.invalidateQueries({ queryKey: ["repository-activity", wsId] });
      void client.invalidateQueries({ queryKey: ["dashboard", wsId, "workload"] });
      void client.invalidateQueries({ queryKey: ["platform-board", wsId] });
    },
    onError: () => toast.error(t("platform_user_save_failed")),
  });

  if (c.kind !== "author") {
    return <span className="text-muted-foreground">—</span>;
  }
  if (!isAdmin) return <PlatformUserBadge contributor={c} />;

  const manual = c.platform_match === "manual";
  const autoLabel = c.platform_user_name
    ? `${t("platform_user_auto")} · ${c.platform_user_name}`
    : t("platform_user_unmatched");
  const options = [
    { value: "", label: c.platform_user_id && !manual ? autoLabel : t("platform_user_auto") },
    ...members.map((m) => ({ value: m.user_id, label: m.name || m.email })),
  ];
  if (c.platform_user_id && !options.some((o) => o.value === c.platform_user_id)) {
    options.push({
      value: c.platform_user_id,
      label: c.platform_user_name || c.platform_user_id,
    });
  }
  return (
    <BoardSelect
      ariaLabel={t("platform_user")}
      matchTriggerWidth={false}
      value={manual ? c.platform_user_id ?? "" : ""}
      options={options}
      onChange={(next) => {
        if (next === c.platform_user_id && !manual) return;
        save.mutate(next);
      }}
    />
  );
}

export function Contributors({
  rows,
  loading = false,
}: {
  rows: RepoData[];
  loading?: boolean;
}) {
  const t = useResourceText();
  const wsId = useWorkspaceId();
  const isAdmin = useWorkspaceAdmin() === true;
  const { data: members = [] } = useQuery({
    ...memberListOptions(wsId),
    enabled: !!wsId && isAdmin,
  });
  const people: PlatformUserCandidate[] = humanMembers(members).map((m) => ({
    user_id: m.user_id,
    name: m.name,
    email: m.email,
  }));
  const byAuthor = new Map<string, Contributor>();
  for (const { data } of rows) {
    for (const c of data.authors ?? data.contributors) {
      const key = JSON.stringify([c.kind, c.agent_id || c.name]);
      const prev = byAuthor.get(key);
      if (!prev) {
        byAuthor.set(key, { ...c });
        continue;
      }
      prev.commits += c.commits;
      prev.upstream_commits = (prev.upstream_commits ?? 0) + (c.upstream_commits ?? 0);
      prev.merges += c.merges;
      if (!prev.platform_user_id && c.platform_user_id) {
        prev.platform_user_id = c.platform_user_id;
        prev.platform_user_name = c.platform_user_name;
        prev.platform_match = c.platform_match;
      }
      for (const metric of [
        "additions",
        "deletions",
        "merge_additions",
        "merge_deletions",
      ] as const)
        prev[metric] = sumLines(prev[metric], c[metric]);
    }
  }
  const teamCount = (c: Contributor) => c.commits - (c.upstream_commits ?? 0);
  const contributors = Array.from(byAuthor.values()).sort(
    (a, b) =>
      teamCount(b) - teamCount(a) ||
      b.merges - a.merges ||
      b.commits - a.commits ||
      a.name.localeCompare(b.name),
  );
  const upstreamTotal = contributors.reduce((n, c) => n + (c.upstream_commits ?? 0), 0);
  const teamTotal = contributors.reduce((n, c) => n + teamCount(c), 0);
  if (!contributors.length)
    return (
      <Section title={t("contributors")}>
        <QueryState
          loading={loading}
          empty={t(rows.length ? "no_contributors" : "activity_unavailable")}
        />
      </Section>
    );
  return (
    <Section title={t("contributors")}>
      <div className={cn(panel, "overflow-x-auto")}>
        <table className="w-full text-left text-body">
          <thead className="text-caption text-muted-foreground">
            <tr>
              <th className="p-3">{t("author")}</th>
              <th className="p-3">{t("platform_user")}</th>
              {upstreamTotal > 0 && (
                <>
                  <th className="whitespace-nowrap p-3">
                    {t("team_commits")} · {teamTotal.toLocaleString()}
                  </th>
                  <th className="whitespace-nowrap p-3">
                    {t("upstream_commits")} · {upstreamTotal.toLocaleString()}
                  </th>
                </>
              )}
              {(["commits", "merges"] as const).map((k) => (
                <th className="p-3" key={k}>
                  {t(k)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {contributors.map((c, i) => (
              <tr className="border-t" key={`${c.kind}-${c.name}-${i}`}>
                <td className="p-3">
                  <span className="block break-words font-medium">
                    {c.name || t(c.kind)}
                  </span>
                  {c.name && c.kind !== "author" && (
                    <small className="text-muted-foreground">{t(c.kind)}</small>
                  )}
                </td>
                <td className="p-3">
                  <PlatformUserCell contributor={c} isAdmin={isAdmin} members={people} />
                </td>
                {upstreamTotal > 0 && (
                  <>
                    <td className="p-3 tabular-nums">{teamCount(c)}</td>
                    <td className="p-3 tabular-nums">{c.upstream_commits ?? 0}</td>
                  </>
                )}
                <td className="p-3">
                  {c.commits}{" "}
                  <Delta added={c.additions} removed={c.deletions} />
                </td>
                <td className="p-3">
                  {c.merges}{" "}
                  <Delta
                    added={c.merge_additions}
                    removed={c.merge_deletions}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {isAdmin && (
          <p className="border-t px-3 py-2 text-caption text-muted-foreground">
            {t("platform_user_hint")}
          </p>
        )}
      </div>
    </Section>
  );
}
export function Timeline({
  rows,
  origin,
  loading = false,
}: {
  rows: RepoData[];
  origin: "list" | "repo";
  loading?: boolean;
}) {
  const t = useResourceText();
  const locale = useLocale();
  const viewTZ = useViewingTimezone();
  const paths = useWorkspacePaths();
  const { searchParams } = useNavigation();
  const { kind, update } = useFilters();
  const focus = searchParams.get("focus");
  const events = rows
    .flatMap(({ repository, data }) => [
      ...data.commits.map((c) => ({
        type: "commit" as const,
        id: c.sha,
        sha: c.sha,
        title: c.subject,
        time: c.committed_at,
        author: c.author,
        upstream: c.upstream,
        attribution: c.attribution,
        agent: c.agent_name,
        additions: c.additions,
        deletions: c.deletions,
        repository,
      })),
      ...data.merges.flatMap((m) => {
        if (!m.merged_at) return [];
        return [{
        type: "merge" as const,
        id: String(m.number),
        sha: m.sha,
        title: m.title,
        time: m.merged_at,
        author: m.author,
        attribution: m.attribution,
        agent: m.agent_name,
        additions: m.additions,
        deletions: m.deletions,
        repository,
      }];
      }),
    ])
    .filter((e) => kind === "all" || kind === e.type)
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const count = events.length;
  useEffect(() => {
    if (!focus || !count) return;
    const link = document.getElementById(focus);
    link?.focus({ preventScroll: true });
    link?.scrollIntoView?.({ block: "nearest" });
  }, [focus, count]);
  return (
    <Section
      title={t("timeline")}
      action={
        <BoardSelect
          ariaLabel={t("event_type")}
          matchTriggerWidth={false}
          value={kind}
          onChange={(type) => update({ type })}
          options={[
            { value: "all", label: t("all_events") },
            { value: "commit", label: t("commits") },
            { value: "merge", label: t("merges") },
          ]}
        />
      }
    >
      <p className="text-caption text-muted-foreground">
        {t("timeline_scope")}
      </p>
      {count === 0 ? (
        <QueryState
          loading={loading}
          empty={t(rows.length ? "no_page_events" : "activity_unavailable")}
        />
      ) : (
        <div className={cn(panel, "overflow-hidden divide-y")}>
          {events.map((e, idx) => {
            const dayKey = calendarDateInTz(e.time, viewTZ);
            const day = formatActivityDayHeading(e.time, locale, viewTZ);
            const first =
              idx === 0 ||
              calendarDateInTz(events[idx - 1]!.time, viewTZ) !== dayKey;
            const id = `activity-${e.repository.id}-${e.type}-${e.id}`;
            const Icon = e.type === "merge" ? GitMerge : GitBranch;
            const body = (
              <>
                <time
                  className="text-caption tabular-nums text-muted-foreground"
                  dateTime={e.time}
                >
                  {formatActivityClock(e.time, locale, viewTZ)}
                </time>
                <Icon
                  className={cn(
                    "size-4 shrink-0",
                    e.type === "merge" ? "text-chart-3" : "text-info",
                  )}
                />
                <div className="min-w-0 flex-1">
                  <strong className="block truncate text-body">
                    {e.title}
                  </strong>
                  <span className="block truncate text-caption text-muted-foreground">
                    {e.type === "commit" && e.upstream && <>{t("upstream_commits")} · </>}
                    {e.author} ·{" "}
                    {e.attribution === "agent" && e.agent
                      ? e.agent
                      : t(e.attribution)}{" "}
                    · {e.repository.name} ·{" "}
                    {e.type === "merge" ? `#${e.id}` : e.sha?.slice(0, 8)}
                  </span>
                </div>
                <Delta added={e.additions} removed={e.deletions} />
              </>
            );
            return (
              <div key={id}>
                {first && (
                  <h3 className="bg-muted/40 px-4 py-1.5 text-caption font-medium text-muted-foreground">
                    {day}
                  </h3>
                )}
                {e.sha ? (
                  <AppLink
                    id={id}
                    className={rowClass}
                    href={withParams(
                      paths.repositoryActivity(e.repository.id, e.sha),
                      searchParams,
                      { origin, focus: id, files: null, file: null },
                    )}
                  >
                    {body}
                  </AppLink>
                ) : (
                  <div className={rowClass}>{body}</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}
