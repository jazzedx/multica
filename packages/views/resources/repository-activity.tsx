"use client";

import { useEffect } from "react";
import type { Repository, RepositoryActivity } from "@multica/core/resources";
import { useWorkspacePaths } from "@multica/core/paths";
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
  selectClass,
  useResourceText,
  withParams,
  patchedParams,
} from "./shared";

export type RepoData = { repository: Repository; data: RepositoryActivity };

const presetDays = new Set([1, 3, 7, 30]);

function utcDateString(date: Date) {
  return date.toISOString().slice(0, 10);
}

function utcDayStart(dateStr: string) {
  return new Date(`${dateStr}T00:00:00.000Z`);
}

function utcDayEnd(dateStr: string) {
  return new Date(`${dateStr}T23:59:59.999Z`);
}

function parseUtcDate(dateStr: string | null) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const date = utcDayStart(dateStr);
  return Number.isNaN(date.getTime()) ? null : date;
}

function defaultCustomRange(until = new Date()) {
  const end = new Date(until);
  end.setUTCHours(23, 59, 59, 999);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 6);
  start.setUTCHours(0, 0, 0, 0);
  return {
    since: utcDateString(start),
    until: utcDateString(end),
    dayCount: 7,
    range: { since: start.toISOString(), until: end.toISOString() },
  };
}

export function useFilters() {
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
    const sinceDate = params.get("since");
    const untilDate = params.get("until");
    const since = parseUtcDate(sinceDate);
    const until = parseUtcDate(untilDate);
    if (since && until && since.getTime() <= until.getTime()) {
      const start = utcDayStart(utcDateString(since));
      const end = utcDayEnd(utcDateString(until));
      const dayCount =
        Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1;
      return {
        period: "custom" as const,
        dayCount,
        kind,
        range: { since: start.toISOString(), until: end.toISOString() },
        sinceDate: utcDateString(start),
        untilDate: utcDateString(end),
        update,
      };
    }
    const fallback = defaultCustomRange();
    return {
      period: "custom" as const,
      dayCount: fallback.dayCount,
      kind,
      range: fallback.range,
      sinceDate: fallback.since,
      untilDate: fallback.until,
      update,
    };
  }

  const parsed = Number(daysParam);
  const dayCount = presetDays.has(parsed) ? parsed : 7;
  const until = new Date();
  until.setUTCHours(23, 59, 59, 999);
  const since = new Date(until);
  since.setUTCDate(since.getUTCDate() - dayCount + 1);
  since.setUTCHours(0, 0, 0, 0);
  return {
    period: String(dayCount),
    dayCount,
    kind,
    range: { since: since.toISOString(), until: until.toISOString() },
    sinceDate: utcDateString(since),
    untilDate: utcDateString(until),
    update,
  };
}
export function RangePicker() {
  const text = useResourceText();
  const { period, sinceDate, untilDate, update } = useFilters();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        className={selectClass}
        aria-label={text("period")}
        value={period}
        onChange={(e) => {
          const value = e.target.value;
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
      >
        <option value="7">{text("week")}</option>
        <option value="30">{text("thirty_days")}</option>
        <option value="3">{text("three_days")}</option>
        <option value="1">{text("today")}</option>
        <option value="custom">{text("period_custom")}</option>
      </select>
      {period === "custom" && (
        <>
          <Input
            type="date"
            aria-label={text("range_start")}
            className="h-9 w-[10.5rem]"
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
            className="h-9 w-[10.5rem]"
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
type Contributor = RepositoryActivity["contributors"][number];
function sumLines(a: number | null, b: number | null) {
  return a === null || b === null ? null : a + b;
}
export function Contributors({
  rows,
  loading = false,
}: {
  rows: RepoData[];
  loading?: boolean;
}) {
  const t = useResourceText();
  const byAuthor = new Map<string, Contributor>();
  for (const { data } of rows) {
    for (const c of data.contributors) {
      const key = JSON.stringify([c.kind, c.agent_id || c.name]);
      const prev = byAuthor.get(key);
      if (!prev) {
        byAuthor.set(key, { ...c });
        continue;
      }
      prev.commits += c.commits;
      prev.merges += c.merges;
      for (const metric of [
        "additions",
        "deletions",
        "merge_additions",
        "merge_deletions",
      ] as const)
        prev[metric] = sumLines(prev[metric], c[metric]);
    }
  }
  const contributors = Array.from(byAuthor.values()).sort(
    (a, b) =>
      b.commits + b.merges - (a.commits + a.merges) ||
      a.name.localeCompare(b.name),
  );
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
              {(["author", "commits", "merges"] as const).map((k) => (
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
                  {c.name && (
                    <small className="text-muted-foreground">{t(c.kind)}</small>
                  )}
                </td>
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
        attribution: c.attribution,
        agent: c.agent_name,
        additions: c.additions,
        deletions: c.deletions,
        repository,
      })),
      ...data.merges.map((m) => ({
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
      })),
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
        <select
          className={selectClass}
          aria-label={t("event_type")}
          value={kind}
          onChange={(e) => update({ type: e.target.value })}
        >
          <option value="all">{t("all_events")}</option>
          <option value="commit">{t("commits")}</option>
          <option value="merge">{t("merges")}</option>
        </select>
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
            const date = new Date(e.time);
            const day = date.toLocaleDateString(undefined, { timeZone: "UTC" });
            const first =
              idx === 0 ||
              new Date(events[idx - 1]!.time).toLocaleDateString(undefined, {
                timeZone: "UTC",
              }) !== day;
            const id = `activity-${e.repository.id}-${e.type}-${e.id}`;
            const Icon = e.type === "merge" ? GitMerge : GitBranch;
            const body = (
              <>
                <time
                  className="text-caption tabular-nums text-muted-foreground"
                  dateTime={e.time}
                >
                  {date.toLocaleTimeString(undefined, {
                    timeZone: "UTC",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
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
                    {`${day} (UTC)`}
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
