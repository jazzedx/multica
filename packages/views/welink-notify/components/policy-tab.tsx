"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Plus, Search } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { Switch } from "@multica/ui/components/ui/switch";
import { cn } from "@multica/ui/lib/utils";
import type {
  WelinkAlertLevel,
  WelinkEventDefinition,
  WelinkFrequencyWindow,
  WelinkNotifyDelivery,
  WelinkNotifyEvent,
  WelinkNotifyPolicy,
  WelinkRecipientGroup,
} from "@multica/core/welink-notify";
import { WELINK_NOTIFY_EVENTS } from "@multica/core/welink-notify";
import { useWelinkNotifyT } from "../i18n";
import {
  FREQUENCY_WINDOWS,
  OPS_TRIGGER_LEVELS,
  normalizeFrequencyWindow,
  opsTriggerLabelKey,
  policyToDraft,
  policyTriggerLevel,
} from "../lib";
import { EventIcon, RecipientChips, StatusDot } from "./shared";

const DELIVERY_TONE: Record<string, "success" | "warning" | "destructive" | "muted"> = {
  sent: "success",
  pending: "warning",
  retrying: "warning",
  queued: "warning",
  failed: "destructive",
  expired: "muted",
};

function formatClock(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function deliveryStatusKey(status: string): string {
  if (status === "sent" || status === "failed" || status === "expired") return status;
  return "pending";
}

export function WelinkPolicyTab({
  policies,
  groups,
  deliveries,
  events,
  canWrite,
  saving,
  onSave,
}: {
  policies: WelinkNotifyPolicy[];
  groups: WelinkRecipientGroup[];
  deliveries: WelinkNotifyDelivery[];
  events: WelinkEventDefinition[];
  canWrite: boolean;
  saving: boolean;
  onSave: (policies: WelinkNotifyPolicy[]) => void;
}) {
  const { t } = useWelinkNotifyT();
  const [rows, setRows] = useState<WelinkNotifyPolicy[]>(() => policies.map(policyToDraft));
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    setRows(policies.map(policyToDraft));
  }, [policies]);

  const groupName = useMemo(() => {
    const map = new Map(groups.map((group) => [group.id, group.name]));
    return (id: string) => map.get(id) ?? id;
  }, [groups]);

  const labelOf = (event: WelinkNotifyEvent) =>
    events.find((item) => item.event === event)?.label || t(($) => $.events[event].label);

  const rowKey = (row: WelinkNotifyPolicy, index: number) => row.id || `new-${index}`;

  const recipientNames = (row: WelinkNotifyPolicy): string[] =>
    row.recipient_group_ids.map(groupName);

  const triggerLabel = (row: WelinkNotifyPolicy): string =>
    row.event === "ops_alert"
      ? t(($) => $.triggers[opsTriggerLabelKey(policyTriggerLevel(row))])
      : t(($) => $.policies.enter_blocked);

  const lastDelivery = (event: WelinkNotifyEvent) =>
    deliveries.find((delivery) => delivery.event === event) ?? null;

  const filtered = rows
    .map((row, index) => ({ row, key: rowKey(row, index) }))
    .filter(({ row }) => {
      const needle = query.trim().toLowerCase();
      if (!needle) return true;
      const haystack = [
        labelOf(row.event),
        triggerLabel(row),
        ...recipientNames(row),
        t(($) => $.frequency[normi(row)]),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });

  const updateRow = (key: string, patch: Partial<WelinkNotifyPolicy>) => {
    setRows((current) =>
      current.map((row, index) => (rowKey(row, index) === key ? { ...row, ...patch } : row)),
    );
  };

  const startNew = () => {
    if (editingKey) return;
    const event: WelinkNotifyEvent = "ops_alert";
    const draft = policyToDraft({
      id: "",
      event,
      condition: { level: { op: ">=", val: "warning" } },
      frequency: { dedupe_window: "once" },
      recipient_group_ids: [],
      enabled: true,
      sort_order: rows.length,
      min_level: "warning",
      recipient_ids: [],
    });
    setRows((current) => [...current, draft]);
    setEditingKey(`new-${rows.length}`);
  };

  const cancelEdit = (key: string) => {
    if (key.startsWith("new-")) {
      setRows((current) => current.filter((row, index) => rowKey(row, index) !== key));
    } else {
      setRows(policies.map(policyToDraft));
    }
    setEditingKey(null);
  };

  const commitEdit = () => {
    onSave(rows);
    setEditingKey(null);
  };

  const renderEditor = (row: WelinkNotifyPolicy, key: string) => {
    const selectedGroups = row.recipient_group_ids;
    const window = normalizeFrequencyWindow(row.frequency?.dedupe_window);
    const trigger = policyTriggerLevel(row);

    return (
      <>
        <td className="px-3 py-2">
          <Select
            items={WELINK_NOTIFY_EVENTS.map((event) => ({
              value: event,
              label: labelOf(event),
            }))}
            value={row.event}
            onValueChange={(value) => {
              if (!value || value === row.event) return;
              const nextEvent = value as WelinkNotifyEvent;
              updateRow(key, {
                event: nextEvent,
                condition:
                  nextEvent === "ops_alert"
                    ? { level: { op: ">=", val: "warning" } }
                    : {},
                min_level: nextEvent === "ops_alert" ? "warning" : null,
                frequency: {
                  dedupe_window: nextEvent === "ops_alert" ? "2h" : "once",
                },
              });
            }}
          >
            <SelectTrigger className="h-8 w-full" data-testid="welink-policy-edit-event">
              <SelectValue>{() => labelOf(row.event)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {WELINK_NOTIFY_EVENTS.map((event) => (
                <SelectItem key={event} value={event}>
                  {labelOf(event)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </td>
        <td className="px-3 py-2">
          {row.event === "ops_alert" ? (
            <Select
              items={OPS_TRIGGER_LEVELS.map((item) => ({
                value: item.value,
                label: t(($) => $.triggers[item.labelKey]),
              }))}
              value={trigger}
              onValueChange={(value) => {
                if (!value) return;
                const level = value as WelinkAlertLevel;
                updateRow(key, {
                  condition: { level: { op: ">=", val: level } },
                  min_level: level,
                });
              }}
            >
              <SelectTrigger className="h-8 w-full" data-testid="welink-policy-edit-condition">
                <SelectValue>
                  {() => t(($) => $.triggers[opsTriggerLabelKey(trigger)])}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {OPS_TRIGGER_LEVELS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {t(($) => $.triggers[item.labelKey])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-label text-muted-foreground">{t(($) => $.policies.enter_blocked)}</span>
          )}
        </td>
        <td className="px-3 py-2">
          <Select
            items={FREQUENCY_WINDOWS.map((item) => ({
              value: item,
              label: t(($) => $.frequency[item]),
            }))}
            value={window}
            onValueChange={(value) => {
              if (!value) return;
              updateRow(key, {
                frequency: { dedupe_window: normalizeFrequencyWindow(value as WelinkFrequencyWindow) },
              });
            }}
          >
            <SelectTrigger className="h-8 w-full" data-testid="welink-policy-edit-frequency">
              <SelectValue>{() => t(($) => $.frequency[window])}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {FREQUENCY_WINDOWS.map((item) => (
                <SelectItem key={item} value={item}>
                  {t(($) => $.frequency[item])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </td>
        <td className="px-3 py-2">
          <Popover>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-testid="welink-policy-edit-groups"
                  className="flex h-8 w-full min-w-0 items-center justify-between gap-1.5 rounded-input border border-input bg-transparent py-2 pr-2 pl-2.5 text-left text-body whitespace-nowrap outline-none transition-[border-color,background-color] hover:bg-muted/50 focus-visible:border-brand focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <span className={cn("min-w-0 flex-1 truncate", selectedGroups.length === 0 && "text-muted-foreground")}>
                    {selectedGroups.length > 0
                      ? selectedGroups.map(groupName).join("、")
                      : t(($) => $.policies.select_groups)}
                  </span>
                  <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>
              }
            />
            <PopoverContent align="start" className="w-(--anchor-width) min-w-52 p-1">
              {groups.length === 0 ? (
                <p className="px-2 py-3 text-caption text-muted-foreground">
                  {t(($) => $.policies.no_groups_available)}
                </p>
              ) : (
                <ul className="max-h-64 overflow-y-auto">
                  {groups.map((group) => {
                    const selected = selectedGroups.includes(group.id);
                    return (
                      <li key={group.id}>
                        <button
                          type="button"
                          role="menuitemcheckbox"
                          aria-checked={selected}
                          data-testid={`welink-policy-group-option-${group.id}`}
                          onClick={() =>
                            updateRow(key, {
                              recipient_group_ids: selected
                                ? selectedGroups.filter((id) => id !== group.id)
                                : [...selectedGroups, group.id],
                            })
                          }
                          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-label text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                        >
                          <span className="flex size-4 shrink-0 items-center justify-center">
                            {selected ? <Check className="size-4 text-foreground" aria-hidden="true" /> : null}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{group.name}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </PopoverContent>
          </Popover>
        </td>
        <td className="px-3 py-2">
          <Switch
            checked={row.enabled}
            onCheckedChange={(checked) => updateRow(key, { enabled: checked })}
            aria-label={t(($) => $.policies.enabled)}
            data-testid="welink-policy-edit-enabled"
          />
        </td>
        <td className="px-3 py-2 text-label text-muted-foreground">
          {lastDelivery(row.event) ? formatClock(deliveryTimestamp(lastDelivery(row.event))) : "—"}
        </td>
        <td className="px-3 py-2">
          <div className="flex items-center gap-3 whitespace-nowrap">
            <button
              type="button"
              className="text-label text-info transition-colors hover:underline disabled:opacity-50"
              disabled={saving}
              onClick={commitEdit}
              data-testid="welink-policy-save"
            >
              {saving ? t(($) => $.saving) : t(($) => $.policies.save)}
            </button>
            <button
              type="button"
              className="text-label text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
              disabled={saving}
              onClick={() => cancelEdit(key)}
              data-testid="welink-policy-cancel"
            >
              {t(($) => $.policies.cancel)}
            </button>
          </div>
        </td>
      </>
    );
  };

  return (
    <div className="space-y-4" data-testid="welink-policy-tab">
      <div className="flex flex-wrap items-center gap-3">
        {canWrite ? (
          <Button onClick={startNew} data-testid="welink-policy-new" className="shrink-0">
            <Plus aria-hidden="true" className="size-4" />
            {t(($) => $.policies.new)}
          </Button>
        ) : null}
        <div className="relative w-full max-w-64">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t(($) => $.policies.search_placeholder)}
            aria-label={t(($) => $.policies.search_placeholder)}
            className="h-8 w-full rounded-lg border border-input bg-transparent pr-3 pl-8 text-label outline-none placeholder:text-muted-foreground transition-[border-color] duration-150 ease-ui-out focus-visible:border-ring motion-reduce:transition-none [&::-webkit-search-cancel-button]:hidden"
            data-testid="welink-policy-search"
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <table className="w-full table-fixed border-collapse text-left" data-testid="welink-policy-table">
          <colgroup>
            <col className="w-[14%]" />
            <col className="w-[14%]" />
            <col className="w-[18%]" />
            <col className="w-[26%]" />
            <col className="w-[8%]" />
            <col className="w-[9%]" />
            <col className="w-[11%]" />
          </colgroup>
          <thead>
            <tr className="border-b border-border text-label font-medium text-muted-foreground">
              <th className="px-3 py-2 font-medium whitespace-nowrap">{t(($) => $.policies.columns.event)}</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">{t(($) => $.policies.columns.condition)}</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">{t(($) => $.policies.columns.frequency)}</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">{t(($) => $.policies.columns.groups)}</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">{t(($) => $.policies.columns.status)}</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">{t(($) => $.policies.columns.last_delivery)}</th>
              <th className="px-3 py-2 font-medium whitespace-nowrap">{t(($) => $.policies.columns.actions)}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-10 text-center text-label text-muted-foreground" data-testid="welink-policy-empty">
                  {rows.length === 0 ? t(($) => $.policies.empty) : t(($) => $.policies.search_empty)}
                </td>
              </tr>
            ) : (
              filtered.map(({ row, key }) => {
                const editing = editingKey === key;
                const delivery = lastDelivery(row.event);
                const statusKey = delivery ? deliveryStatusKey(delivery.status) : "";
                return (
                  <tr
                    key={key}
                    className="border-b border-border last:border-b-0"
                    data-testid={`welink-policy-row-${key}`}
                    data-editing={editing || undefined}
                  >
                    {editing ? (
                      renderEditor(row, key)
                    ) : (
                      <>
                        <td className="px-3 py-2">
                          <span className="flex min-w-0 items-center gap-2">
                            <EventIcon event={row.event} />
                            <span className="truncate text-label text-foreground">
                              {labelOf(row.event)}
                            </span>
                          </span>
                        </td>
                        <td className="px-3 py-2 text-label whitespace-nowrap text-foreground">
                          {triggerLabel(row)}
                        </td>
                        <td className="px-3 py-2 text-label whitespace-nowrap text-foreground">
                          {t(($) => $.frequency[normalizeFrequencyWindow(row.frequency?.dedupe_window)])}
                        </td>
                        <td className="px-3 py-2">
                          <RecipientChips
                            names={recipientNames(row)}
                            empty={t(($) => $.policies.no_groups)}
                            testId={`welink-policy-groups-${key}`}
                          />
                        </td>
                        <td className="px-3 py-2">
                          <span className="flex items-center gap-1.5 text-label whitespace-nowrap text-foreground">
                            <StatusDot tone={row.enabled ? "success" : "muted"} />
                            {row.enabled ? t(($) => $.policies.enabled) : t(($) => $.policies.disabled)}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          {delivery ? (
                            <span className="flex items-center gap-1.5 text-label whitespace-nowrap text-foreground">
                              <StatusDot tone={DELIVERY_TONE[statusKey] ?? "muted"} />
                              {formatClock(deliveryTimestamp(delivery))}
                            </span>
                          ) : (
                            <span className="text-label text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          {canWrite ? (
                            <button
                              type="button"
                              className="text-label whitespace-nowrap text-info transition-colors hover:underline"
                              onClick={() => setEditingKey(key)}
                              data-testid={`welink-policy-edit-${key}`}
                            >
                              {t(($) => $.policies.edit)}
                            </button>
                          ) : null}
                        </td>
                      </>
                    )}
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

function normi(row: WelinkNotifyPolicy): WelinkFrequencyWindow {
  return normalizeFrequencyWindow(row.frequency?.dedupe_window);
}

function deliveryTimestamp(delivery: WelinkNotifyDelivery | null): string | null {
  if (!delivery) return null;
  return delivery.delivered_at ?? delivery.created_at;
}
