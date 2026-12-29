"use client";

import { useMemo, useState } from "react";
import { Download } from "@multica/ui/icons";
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
  WelinkNotifyEvent,
  WelinkRecipientGroup,
} from "@multica/core/welink-notify";
import { WELINK_NOTIFY_EVENTS } from "@multica/core/welink-notify";
import { useWelinkNotifyT } from "../i18n";
import { EventIcon, RecipientChips, StatusDot } from "./shared";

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

/** The notification content (queue payload); legacy rows only carry message. */
function primaryContent(delivery: WelinkNotifyDelivery): string {
  const content = delivery.content?.trim();
  if (content) return content;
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
  deliveries,
  groups,
}: {
  deliveries: WelinkNotifyDelivery[];
  groups: WelinkRecipientGroup[];
}) {
  const { t } = useWelinkNotifyT();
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

  const todays = useMemo(
    () => deliveries.filter((delivery) => localDateKey(new Date(delivery.created_at)) === today),
    [deliveries, today],
  );
  const kpis = useMemo(
    () => ({
      sent: todays.filter((delivery) => statusKey(delivery.status) === "sent").length,
      failed: todays.filter((delivery) => statusKey(delivery.status) === "failed").length,
      queued: todays.filter((delivery) => statusKey(delivery.status) === "queued").length,
      expired: todays.filter((delivery) => statusKey(delivery.status) === "expired").length,
    }),
    [todays],
  );

  const filtered = useMemo(() => {
    return deliveries.filter((delivery) => {
      if (eventFilter !== "all" && delivery.event !== eventFilter) return false;
      if (statusFilter !== "all" && statusKey(delivery.status) !== statusFilter) return false;
      if (groupFilter !== "all") {
        const ids = groupIdsByMember.get(delivery.recipient_id) ?? [];
        if (!ids.includes(groupFilter)) return false;
      }
      if (dateFilter && localDateKey(new Date(delivery.created_at)) !== dateFilter) return false;
      return true;
    });
  }, [deliveries, eventFilter, statusFilter, groupFilter, dateFilter, groupIdsByMember]);

  const exportCsv = () => {
    const header = [
      t(($) => $.log.columns.time),
      t(($) => $.log.columns.event),
      t(($) => $.log.columns.groups),
      t(($) => $.log.columns.content),
      t(($) => $.log.columns.status),
    ];
    const lines = [
      header.map(csvCell).join(","),
      ...filtered.map((delivery) =>
        [
          formatDateTime(delivery.delivered_at ?? delivery.created_at),
          t(($) => $.events[delivery.event as WelinkNotifyEvent]?.label ?? delivery.event),
          groupsFor(delivery).join("、"),
          delivery.message ?? "",
          t(($) => $.log.status[statusKey(delivery.status)]),
        ]
          .map(csvCell)
          .join(","),
      ),
    ];
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
    const blob = new Blob(["﻿", lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `welink-deliveries-${dateFilter || today}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const kpiCards: { key: string; value: number; label: string; tone?: string }[] = [
    { key: "sent", value: kpis.sent, label: t(($) => $.log.kpi.sent) },
    { key: "failed", value: kpis.failed, label: t(($) => $.log.kpi.failed), tone: "text-destructive" },
    { key: "queued", value: kpis.queued, label: t(($) => $.log.kpi.queued) },
    { key: "expired", value: kpis.expired, label: t(($) => $.log.kpi.expired) },
  ];

  return (
    <div className="space-y-4" data-testid="welink-log-tab">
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
              {card.value}
            </p>
            <p className="text-caption text-muted-foreground">{card.label}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select
          items={[
            { value: "all", label: t(($) => $.log.filters.all_events) },
            ...WELINK_NOTIFY_EVENTS.map((event) => ({
              value: event,
              label: t(($) => $.events[event].label),
            })),
          ]}
          value={eventFilter}
          onValueChange={(value) => value && setEventFilter(value)}
        >
          <SelectTrigger className="h-8 w-32 rounded-lg" data-testid="welink-log-filter-event">
            <SelectValue>
              {() =>
                eventFilter === "all"
                  ? t(($) => $.log.filters.all_events)
                  : t(($) => $.events[eventFilter as WelinkNotifyEvent].label)
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t(($) => $.log.filters.all_events)}</SelectItem>
            {WELINK_NOTIFY_EVENTS.map((event) => (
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
          onValueChange={(value) => value && setGroupFilter(value)}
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
          onValueChange={(value) => value && setStatusFilter(value)}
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
          onChange={(event) => setDateFilter(event.target.value)}
          className="h-8 w-40 rounded-lg"
          aria-label={t(($) => $.log.filters.date)}
          data-testid="welink-log-filter-date"
        />

        <Button
          variant="outline"
          size="sm"
          className="ml-auto h-8"
          onClick={exportCsv}
          data-testid="welink-log-export"
        >
          <Download aria-hidden="true" className="size-4" />
          {t(($) => $.log.export_csv)}
        </Button>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <table className="w-full table-fixed border-collapse text-left" data-testid="welink-log-table">
          <colgroup>
            <col className="w-[11%]" />
            <col className="w-[13%]" />
            <col className="w-[22%]" />
            <col className="w-[26%]" />
            <col className="w-[28%]" />
          </colgroup>
          <thead>
            <tr className="border-b border-border text-label text-muted-foreground">
              <th className="px-4 py-2 font-medium">{t(($) => $.log.columns.time)}</th>
              <th className="px-4 py-2 font-medium">{t(($) => $.log.columns.event)}</th>
              <th className="px-4 py-2 font-medium">{t(($) => $.log.columns.groups)}</th>
              <th className="px-4 py-2 font-medium">{t(($) => $.log.columns.content)}</th>
              <th className="px-4 py-2 font-medium">{t(($) => $.log.columns.status)}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td
                  colSpan={5}
                  className="px-4 py-10 text-center text-label text-muted-foreground"
                  data-testid="welink-log-empty"
                >
                  {deliveries.length === 0 ? t(($) => $.log.empty) : t(($) => $.log.empty_filtered)}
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
                      <span className="flex items-center gap-2 text-label text-foreground">
                        <EventIcon event={delivery.event} />
                        <span className="truncate">
                          {t(($) => $.events[delivery.event as WelinkNotifyEvent]?.label ?? delivery.event)}
                        </span>
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <RecipientChips
                        names={groupsFor(delivery)}
                        empty="—"
                        testId={`welink-log-groups-${delivery.id}`}
                      />
                    </td>
                    <td className="px-4 py-3 text-label text-foreground">
                      <span className="line-clamp-2">{primaryContent(delivery) || "—"}</span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="space-y-0.5">
                        <span
                          className="flex items-center gap-1.5 text-label font-medium text-foreground"
                          data-testid={`welink-log-status-${delivery.id}`}
                        >
                          <StatusDot tone={STATUS_TONE[status]} />
                          {t(($) => $.log.status[status])}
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
          </tbody>
        </table>
      </div>
    </div>
  );
}
