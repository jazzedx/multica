"use client";

import { useMemo, useState, useRef, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { TablePager } from "@multica/views/common/table-pager";
import { BoardTableScroll } from "@multica/views/boards/board-table-scroll";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { useT } from "@multica/views/i18n";
import { useWelinkLogT } from "./i18n";
import { loadPage } from "./queries";
import { Bot, Download, RefreshCw } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import type {
  WelinkNotifyDelivery,
  WelinkNotifyDeliveryEvent,
  WelinkRecipientGroup,
} from "@multica/core/welink-notify";
import { WELINK_NOTIFY_DELIVERY_EVENTS } from "@multica/core/welink-notify";
import { useWelinkNotifyT, EventIcon, RecipientChips, StatusDot } from "@multica/views/welink-notify";

type LogStatus = "queued" | "sent" | "failed" | "expired";

const STATUS_TONE: Record<LogStatus, "success" | "warning" | "destructive" | "muted"> = {
  sent: "success",
  queued: "warning",
  failed: "destructive",
  expired: "muted",
};

function statusKey(status: string): LogStatus {
  if (status === "sent") return "sent";
  if (status === "failed") return "failed";
  if (status === "expired") return "expired";
  return "queued";
}

/** The displayed status uses the mode persisted on the delivery, never the
 * server's current configuration; rows written before it was recorded show
 * "mode unknown". */
function displayStatusKey(delivery: WelinkNotifyDelivery): LogStatus | "simulated" | "accepted" | "sent_unknown" {
  if (delivery.status !== "sent") return statusKey(delivery.status);
  if (delivery.upstream_mode === "mock") return "simulated";
  if (delivery.upstream_mode === "real") return "accepted";
  return "sent_unknown";
}

function agentNameOf(delivery: WelinkNotifyDelivery): string {
  return delivery.agent_name?.trim() || "";
}

/** The notification content (queue payload); legacy rows only carry message. */
function primaryContent(delivery: WelinkNotifyDelivery): string {
  if (delivery.content?.trim()) return delivery.content;
  return delivery.message?.trim() ?? "";
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function localDateKey(value: Date): string {
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

function formatTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${formatTime(value)}`;
}

function csvCell(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

export function WelinkLogTab({
  workspaceId,
  groups,
  simulated = false,
}: {
  workspaceId: string;
  groups: WelinkRecipientGroup[];
  simulated?: boolean;
}) {
  const { t } = useWelinkNotifyT();
  const eventLabel = (event: string) =>
    t(($) => $.events[event as WelinkNotifyDeliveryEvent]?.label ?? event);
  const today = localDateKey(new Date());
  const [eventFilter, setEventFilter] = useState("all");
  const [groupFilter, setGroupFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  // No date selected by default: the log shows the recent deliveries instead
  // of hiding them behind a "today" filter the user never chose.
  const [dateFilter, setDateFilter] = useState("");

  const groupIdsByMember = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const group of groups) {
      // A group robot is addressed by the group id itself.
      if (group.webhook_url) {
        map.set(group.id, [group.id]);
      }
      for (const memberId of group.member_ids) {
        const names = map.get(memberId) ?? [];
        names.push(group.id);
        map.set(memberId, names);
      }
    }
    return map;
  }, [groups]);

  const groupName = useMemo(() => {
    const map = new Map(groups.map((group) => [group.id, group.name]));
    return (id: string) => map.get(id) ?? id;
  }, [groups]);

  // Only recipient groups are shown; individual recipients are never listed
  // in the delivery log.
  const groupsFor = (delivery: WelinkNotifyDelivery): string[] =>
    (groupIdsByMember.get(delivery.recipient_id) ?? []).map(groupName);

  const { t: labels } = useWelinkLogT();
  const { t: common } = useT("common");
  const bodyRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(20);
  // Preserve visited pages when newer deliveries arrive.
  const [snapshot, setSnapshot] = useState(() => Date.now());
  const [cursors, setCursors] = useState([""]);
  const cursor = cursors.at(-1) ?? "";
  const filter = { workspaceId, event: eventFilter, group: groupFilter, status: statusFilter, date: dateFilter, today };
  const query = useQuery({
    queryKey: ["welink-log", workspaceId, snapshot, filter, size, cursor],
    queryFn: () => loadPage(filter, size, cursor),
    staleTime: Infinity,
  });
  const filtered = query.data?.items ?? [];
  const kpis = query.data?.today;
  const hasFilter = eventFilter !== "all" || groupFilter !== "all" || statusFilter !== "all" || !!dateFilter;
  function reset() {
    setSnapshot(Date.now());
    setCursors([""]);
  }
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [cursors, size]);

  async function exportCsv() {
    const header = [
      t(($) => $.log.columns.time),
      t(($) => $.log.columns.event),
      t(($) => $.log.columns.groups),
      t(($) => $.log.columns.content),
      t(($) => $.log.columns.status),
    ];
    const lines = [header.map(csvCell).join(",")];
    let after = "";
    do {
      const page = await loadPage(filter, 100, after, true);
      lines.push(...page.items.map((delivery) =>
        [
          formatDateTime(delivery.delivered_at ?? delivery.created_at),
          delivery.source === "agent"
            ? `${eventLabel(delivery.event)} · ${agentNameOf(delivery) || t(($) => $.log.agent_source)}`
            : eventLabel(delivery.event),
          groupsFor(delivery).join("、"),
          primaryContent(delivery),
          t(($) => $.log.status[displayStatusKey(delivery)]),
        ]
          .map(csvCell)
          .join(","),
      ));
      after = page.next;
    } while (after);
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
    const blob = new Blob(["﻿", lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `welink-deliveries-${dateFilter || today}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const download = useMutation({
    mutationFn: exportCsv,
    onError: () => { toast.error(labels(($) => $.export_failed)); },
  });
  const kpiCards: { key: string; value: number | undefined; label: string; tone?: string }[] = [
    { key: "sent", value: kpis?.sent, label: t(($) => $.log.kpi.sent) },
    { key: "failed", value: kpis?.failed, label: t(($) => $.log.kpi.failed), tone: "text-destructive" },
    { key: "queued", value: kpis?.queued, label: t(($) => $.log.kpi.queued) },
    { key: "expired", value: kpis?.expired, label: t(($) => $.log.kpi.expired) },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4" data-fill-settings="" data-testid="welink-log-tab">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpiCards.map((card) => (
          <div
            key={card.key}
            className="rounded-lg border border-border bg-card px-4 py-3"
            data-testid={`welink-log-kpi-${card.key}`}
          >
            <p
              className={`text-title font-medium tabular-nums ${card.tone ?? "text-foreground"}`}
            >
              {card.value ?? "—"}
            </p>
            <p className="text-caption text-muted-foreground">{card.label}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select
          items={[
            { value: "all", label: t(($) => $.log.filters.all_events) },
            ...WELINK_NOTIFY_DELIVERY_EVENTS.map((event) => ({
              value: event,
              label: t(($) => $.events[event].label),
            })),
          ]}
          value={eventFilter}
          onValueChange={(value) => { if (value) { reset(); setEventFilter(value); } }}
        >
          <SelectTrigger className="h-8 w-32 rounded-lg" data-testid="welink-log-filter-event">
            <SelectValue>
              {() =>
                eventFilter === "all"
                  ? t(($) => $.log.filters.all_events)
                  : t(($) => $.events[eventFilter as WelinkNotifyDeliveryEvent].label)
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t(($) => $.log.filters.all_events)}</SelectItem>
            {WELINK_NOTIFY_DELIVERY_EVENTS.map((event) => (
              <SelectItem key={event} value={event}>
                {t(($) => $.events[event].label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          items={[
            { value: "all", label: t(($) => $.log.filters.all_groups) },
            ...groups.map((group) => ({ value: group.id, label: group.name })),
          ]}
          value={groupFilter}
          onValueChange={(value) => { if (value) { reset(); setGroupFilter(value); } }}
        >
          <SelectTrigger className="h-8 w-32 rounded-lg" data-testid="welink-log-filter-group">
            <SelectValue>
              {() =>
                groupFilter === "all"
                  ? t(($) => $.log.filters.all_groups)
                  : groupName(groupFilter)
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t(($) => $.log.filters.all_groups)}</SelectItem>
            {groups.map((group) => (
              <SelectItem key={group.id} value={group.id}>
                {group.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          items={[
            { value: "all", label: t(($) => $.log.filters.all_status) },
            { value: "queued", label: t(($) => $.log.status.queued) },
            { value: "sent", label: t(($) => $.log.status.sent) },
            { value: "failed", label: t(($) => $.log.status.failed) },
            { value: "expired", label: t(($) => $.log.status.expired) },
          ]}
          value={statusFilter}
          onValueChange={(value) => { if (value) { reset(); setStatusFilter(value); } }}
        >
          <SelectTrigger className="h-8 w-32 rounded-lg" data-testid="welink-log-filter-status">
            <SelectValue>
              {() =>
                statusFilter === "all"
                  ? t(($) => $.log.filters.all_status)
                  : t(($) => $.log.status[statusFilter as LogStatus])
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t(($) => $.log.filters.all_status)}</SelectItem>
            <SelectItem value="queued">{t(($) => $.log.status.queued)}</SelectItem>
            <SelectItem value="sent">{t(($) => $.log.status.sent)}</SelectItem>
            <SelectItem value="failed">{t(($) => $.log.status.failed)}</SelectItem>
            <SelectItem value="expired">{t(($) => $.log.status.expired)}</SelectItem>
          </SelectContent>
        </Select>

        <Input
          type="date"
          value={dateFilter}
          onChange={(event) => { reset(); setDateFilter(event.target.value); }}
          className="h-8 w-40 rounded-lg"
          aria-label={t(($) => $.log.filters.date)}
          data-testid="welink-log-filter-date"
        />

        <Button
          variant="outline"
          size="sm"
          className="ml-auto h-8"
          aria-label={labels(($) => $.refresh)}
          disabled={query.isFetching}
          onClick={reset}
        >
          <RefreshCw className="size-4" />
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-8"
          disabled={!query.data || download.isPending}
          onClick={() => download.mutate()}
          data-testid="welink-log-export"
        >
          <Download aria-hidden="true" className="size-4" />
          {t(($) => $.log.export_csv)}
        </Button>
      </div>

      {simulated ? (
        <p
          className="text-caption text-muted-foreground"
          data-testid="welink-log-simulated-notice"
        >
          {t(($) => $.mock_sender_notice)}
        </p>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card" data-testid="welink-log-table">
        <BoardTableScroll
          size="fill"
          bodyRef={bodyRef}
          tableClassName="min-w-[48rem] text-left"
          colGroup={
            <colgroup>
              <col className="w-[10%]" />
              <col className="w-[19%]" />
              <col className="w-[16%]" />
              <col className="w-[24%]" />
              <col className="w-[31%]" />
            </colgroup>
          }
          headerRow={
            <>
              <th className="px-4 py-2 text-label font-medium">{t(($) => $.log.columns.time)}</th>
              <th className="px-4 py-2 text-label font-medium">{t(($) => $.log.columns.event)}</th>
              <th className="px-4 py-2 text-label font-medium">{t(($) => $.log.columns.groups)}</th>
              <th className="px-4 py-2 text-label font-medium">{t(($) => $.log.columns.content)}</th>
              <th className="px-4 py-2 text-label font-medium">{t(($) => $.log.columns.status)}</th>
            </>
          }
        >
          {query.isError || query.isPending ? (
            <tr><td colSpan={5} className="px-4 py-10 text-center text-label text-muted-foreground">
              {query.isError ? labels(($) => $.failed) : common(($) => $.loading)}
            </td></tr>
          ) : filtered.length === 0 ? (
            <tr>
              <td
                colSpan={5}
                className="px-4 py-10 text-center text-label text-muted-foreground"
                data-testid="welink-log-empty"
              >
                {!hasFilter ? t(($) => $.log.empty) : t(($) => $.log.empty_filtered)}
              </td>
            </tr>
          ) : (
            filtered.map((delivery) => {
              const status = statusKey(delivery.status);
              const timestamp = delivery.delivered_at ?? delivery.created_at;
              return (
                <tr
                  key={delivery.id}
                  className="border-b border-border align-top last:border-b-0"
                  data-testid={`welink-log-row-${delivery.id}`}
                  data-status={status}
                >
                  <td className="px-4 py-3 text-label tabular-nums text-foreground">
                    {formatTime(delivery.created_at)}
                  </td>
                  <td className="px-4 py-3">
                    {delivery.source === "agent" ? (
                      <span className="flex min-w-0 items-center gap-2 text-label text-foreground">
                        <Bot
                          aria-hidden="true"
                          className="size-4 shrink-0 text-info"
                        />
                        <span className="min-w-0">
                          <span className="block truncate font-medium">
                            {agentNameOf(delivery) || t(($) => $.log.agent_source)}
                          </span>
                          <span className="block truncate text-caption text-muted-foreground">
                            {eventLabel(delivery.event)}
                          </span>
                        </span>
                      </span>
                    ) : (
                      <span className="flex items-center gap-2 text-label text-foreground">
                        <EventIcon event={delivery.event} />
                        <span className="truncate">{eventLabel(delivery.event)}</span>
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <RecipientChips
                      names={groupsFor(delivery)}
                      empty="—"
                      testId={`welink-log-groups-${delivery.id}`}
                    />
                  </td>
                  <td className="px-4 py-3 text-label text-foreground">
                    <TruncatedTooltip focusable content={<span className="whitespace-pre-wrap wrap-anywhere">{primaryContent(delivery)}</span>}>
                      <span className="block min-w-0 truncate">{primaryContent(delivery) || "—"}</span>
                    </TruncatedTooltip>
                  </td>
                  <td className="px-4 py-3">
                    <div className="space-y-0.5">
                      <span
                        className="flex items-center gap-1.5 text-label font-medium text-foreground"
                        data-testid={`welink-log-status-${delivery.id}`}
                      >
                        <StatusDot tone={STATUS_TONE[status]} />
                        {displayStatusKey(delivery) === "accepted" ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <span
                                  tabIndex={0}
                                  className="rounded-xs outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                                  data-testid={`welink-log-accepted-hint-${delivery.id}`}
                                />
                              }
                            >
                              {t(($) => $.log.status.accepted)}
                            </TooltipTrigger>
                            <TooltipContent side="top">{t(($) => $.delivery_status.accepted_hint)}</TooltipContent>
                          </Tooltip>
                        ) : (
                          t(($) => $.log.status[displayStatusKey(delivery)])
                        )}
                      </span>
                      <p className="text-caption text-muted-foreground">
                        {status === "queued"
                          ? `${t(($) => $.log.waiting)} · ${formatDateTime(delivery.created_at)}`
                          : status === "expired"
                            ? `${t(($) => $.log.expired_hint)} · ${formatDateTime(delivery.created_at)}`
                            : [
                                t(($) => $.log.attempts, { count: Math.max(delivery.attempts, 1) }),
                                formatDateTime(timestamp),
                                delivery.code ? t(($) => $.log.code, { code: delivery.code }) : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                      </p>
                    </div>
                  </td>
                </tr>
              );
            })
          )}
        </BoardTableScroll>
        <div className="shrink-0">
          <TablePager
            page={cursors.length}
            pageSize={size}
            hasMore={!!query.data?.next}
            onPageSizeChange={(value) => { reset(); setSize(value); }}
            onPageChange={(page) => {
              if (page < cursors.length) setCursors(cursors.slice(0, page));
              else if (query.data?.next) setCursors([...cursors, query.data.next]);
            }}
          />
        </div>
      </div>
    </div>
  );
}
