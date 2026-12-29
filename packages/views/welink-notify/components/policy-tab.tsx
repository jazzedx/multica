"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Plus, Search } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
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
  WelinkEventRule,
  WelinkFrequency,
  WelinkNotifyDelivery,
  WelinkNotifyEvent,
  WelinkNotifyMember,
  WelinkNotifyPolicy,
  WelinkPolicyCondition,
  WelinkRecipientGroup,
} from "@multica/core/welink-notify";
import { WELINK_NOTIFY_EVENTS } from "@multica/core/welink-notify";
import { useWelinkNotifyT } from "../i18n";
import {
  CONDITION_OPERATOR_LABELS,
  conditionText,
  conditionValueLabel,
  conditionValueOptions,
  defaultPolicyCondition,
  frequencyOptions,
  policyMinLevel,
  policyToDraft,
  resolveEventRules,
} from "../lib";
import { EventIcon, RecipientChips, StatusDot } from "./shared";

const DELIVERY_TONE: Record<string, "success" | "warning" | "destructive" | "muted"> = {
  sent: "success",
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
  if (status === "retrying" || status === "failed" || status === "expired") return status;
  if (status === "pending" || status === "queued") return "queued";
  return "sent";
}

export function WelinkPolicyTab({
  policies,
  groups,
  members,
  eventRules,
  deliveries,
  canWrite,
  saving,
  onSave,
}: {
  policies: WelinkNotifyPolicy[];
  groups: WelinkRecipientGroup[];
  members: WelinkNotifyMember[];
  eventRules: WelinkEventRule[];
  deliveries: WelinkNotifyDelivery[];
  canWrite: boolean;
  saving: boolean;
  onSave: (policies: WelinkNotifyPolicy[]) => void;
}) {
  const { t } = useWelinkNotifyT();
  const levelLabels: Record<string, string> = {
    critical: t(($) => $.levels.critical),
    warning: t(($) => $.levels.warning),
    info: t(($) => $.levels.info),
  };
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
  const memberName = useMemo(() => {
    const map = new Map(members.map((member) => [member.user_id, member.name || member.email]));
    return (id: string) => map.get(id) ?? id;
  }, [members]);

  const rowKey = (row: WelinkNotifyPolicy, index: number) => row.id || `new-${index}`;

  const recipientNames = (row: WelinkNotifyPolicy): string[] => {
    const names = [...row.group_ids.map(groupName)];
    for (const id of row.recipient_ids) names.push(memberName(id));
    return names;
  };

  const lastDelivery = (event: WelinkNotifyEvent) =>
    deliveries.find((delivery) => delivery.event === event) ?? null;

  const filtered = rows
    .map((row, index) => ({ row, key: rowKey(row, index) }))
    .filter(({ row }) => {
      const needle = query.trim().toLowerCase();
      if (!needle) return true;
      const haystack = [
        t(($) => $.events[row.event].label),
        conditionText(row.condition, {
          level: levelLabels,
          operator: CONDITION_OPERATOR_LABELS,
          empty: t(($) => $.policies.enter_blocked),
          field: { level: t(($) => $.events_tab.level_field) },
        }),
        ...recipientNames(row),
        t(($) => $.frequencies[row.frequency]),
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
    const event: WelinkNotifyEvent = "ops_alert";
    const rule = resolveEventRules(event, eventRules);
    const draft: WelinkNotifyPolicy = {
      id: "",
      event,
      min_level: "warning",
      frequency: "once",
      enabled: true,
      condition: defaultPolicyCondition(rule),
      recipient_ids: [],
      group_ids: [],
    };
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
    const normalized = rows.map((row) => ({
      ...row,
      min_level: policyMinLevel(row.event, row.condition),
    }));
    onSave(normalized);
    setEditingKey(null);
  };

  const renderEditor = (row: WelinkNotifyPolicy, key: string) => {
    const rule = resolveEventRules(row.event, eventRules);
    const conditionOptions = conditionValueOptions(row.event, rule);
    const selectedGroups = row.group_ids;
    const conditionValue =
      row.condition && row.condition.field
        ? `${row.condition.field}:${row.condition.operator}:${row.condition.value}`
        : "";

    return (
      <>
        <td className="px-4 py-3">
          <Select
            items={WELINK_NOTIFY_EVENTS.map((event) => ({
              value: event,
              label: t(($) => $.events[event].label),
            }))}
            value={row.event}
            onValueChange={(value) => {
              if (!value || value === row.event) return;
              const nextEvent = value as WelinkNotifyEvent;
              const nextRule = resolveEventRules(nextEvent, eventRules);
              updateRow(key, {
                event: nextEvent,
                condition: defaultPolicyCondition(nextRule),
                min_level: policyMinLevel(nextEvent, defaultPolicyCondition(nextRule)),
              });
            }}
          >
            <SelectTrigger className="h-8 w-full" data-testid="welink-policy-edit-event">
              <SelectValue>{() => t(($) => $.events[row.event].label)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {WELINK_NOTIFY_EVENTS.map((event) => (
                <SelectItem key={event} value={event}>
                  {t(($) => $.events[event].label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </td>
        <td className="px-4 py-3">
          {conditionOptions.length > 0 ? (
            <Select
              items={conditionOptions.map((option) => ({
                value: `${option.field}:${option.operator}:${option.value}`,
                label: `${option.label} ${CONDITION_OPERATOR_LABELS[option.operator] ?? option.operator} ${conditionValueLabel(option.value, levelLabels)}`,
              }))}
              value={conditionValue}
              onValueChange={(value) => {
                if (!value) return;
                const [field = "", operator = "", levelValue = ""] = String(value).split(":");
                const next: WelinkPolicyCondition = {
                  field,
                  operator: operator === "eq" ? "eq" : "gte",
                  value: levelValue,
                };
                updateRow(key, { condition: next, min_level: policyMinLevel(row.event, next) });
              }}
            >
              <SelectTrigger className="h-8 w-full" data-testid="welink-policy-edit-condition">
                <SelectValue>
                  {() =>
                    conditionText(row.condition, {
                      level: levelLabels,
                      operator: CONDITION_OPERATOR_LABELS,
                      empty: t(($) => $.policies.enter_blocked),
                      field: { level: t(($) => $.events_tab.level_field) },
                    })
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {conditionOptions.map((option) => (
                  <SelectItem
                    key={`${option.field}:${option.operator}:${option.value}`}
                    value={`${option.field}:${option.operator}:${option.value}`}
                  >
                    {`${option.label} ${CONDITION_OPERATOR_LABELS[option.operator] ?? option.operator} ${conditionValueLabel(option.value, levelLabels)}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-label text-muted-foreground">{t(($) => $.policies.enter_blocked)}</span>
          )}
        </td>
        <td className="px-4 py-3">
          <Select
            items={frequencyOptions().map((frequency) => ({
              value: frequency,
              label: t(($) => $.frequencies[frequency]),
            }))}
            value={row.frequency}
            onValueChange={(value) => {
              if (value) updateRow(key, { frequency: value as WelinkFrequency });
            }}
          >
            <SelectTrigger className="h-8 w-full" data-testid="welink-policy-edit-frequency">
              <SelectValue>{() => t(($) => $.frequencies[row.frequency])}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {frequencyOptions().map((frequency) => (
                <SelectItem key={frequency} value={frequency}>
                  {t(($) => $.frequencies[frequency])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </td>
        <td className="px-4 py-3">
          <Popover>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-testid="welink-policy-edit-groups"
                  className="flex h-8 w-full items-center justify-between gap-1.5 rounded-input border border-input bg-transparent py-2 pr-2 pl-2.5 text-left text-body whitespace-nowrap outline-none transition-[border-color,background-color] hover:bg-muted/50 focus-visible:border-brand focus-visible:ring-1 focus-visible:ring-ring"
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
                              group_ids: selected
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
        <td className="px-4 py-3">
          <Switch
            checked={row.enabled}
            onCheckedChange={(checked) => updateRow(key, { enabled: checked })}
            aria-label={t(($) => $.policies.enabled)}
            data-testid="welink-policy-edit-enabled"
          />
        </td>
        <td className="px-4 py-3 text-label text-muted-foreground">
          {lastDelivery(row.event) ? formatClock(deliveryTimestamp(lastDelivery(row.event))) : "—"}
        </td>
        <td className="px-4 py-3">
          <div className="flex items-center gap-3">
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        {canWrite ? (
          <Button onClick={startNew} data-testid="welink-policy-new">
            <Plus aria-hidden="true" className="size-4" />
            {t(($) => $.policies.new)}
          </Button>
        ) : (
          <span />
        )}
        <div className="relative w-full sm:w-64">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t(($) => $.policies.search_placeholder)}
            className="h-8 rounded-lg border-input pl-8"
            aria-label={t(($) => $.policies.search_placeholder)}
            data-testid="welink-policy-search"
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <table className="w-full table-fixed border-collapse text-left" data-testid="welink-policy-table">
          <colgroup>
            <col className="w-[16%]" />
            <col className="w-[18%]" />
            <col className="w-[14%]" />
            <col className="w-[24%]" />
            <col className="w-[8%]" />
            <col className="w-[11%]" />
            <col className="w-[9%]" />
          </colgroup>
          <thead>
            <tr className="border-b border-border text-label font-medium text-muted-foreground">
              <th className="px-4 py-2 font-medium">{t(($) => $.policies.columns.event)}</th>
              <th className="px-4 py-2 font-medium">{t(($) => $.policies.columns.condition)}</th>
              <th className="px-4 py-2 font-medium">{t(($) => $.policies.columns.frequency)}</th>
              <th className="px-4 py-2 font-medium">{t(($) => $.policies.columns.groups)}</th>
              <th className="px-4 py-2 font-medium">{t(($) => $.policies.columns.status)}</th>
              <th className="px-4 py-2 font-medium">{t(($) => $.policies.columns.last_delivery)}</th>
              <th className="px-4 py-2 font-medium">{t(($) => $.policies.columns.actions)}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-label text-muted-foreground" data-testid="welink-policy-empty">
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
                        <td className="px-4 py-3">
                          <span className="flex items-center gap-2">
                            <EventIcon event={row.event} />
                            <span className="truncate text-label text-foreground">
                              {t(($) => $.events[row.event].label)}
                            </span>
                          </span>
                        </td>
                        <td className="px-4 py-3 text-label text-foreground">
                          {conditionText(row.condition, {
                            level: levelLabels,
                            operator: CONDITION_OPERATOR_LABELS,
                            empty: t(($) => $.policies.enter_blocked),
                            field: { level: t(($) => $.events_tab.level_field) },
                          })}
                        </td>
                        <td className="px-4 py-3 text-label text-foreground">
                          {t(($) => $.frequencies[row.frequency])}
                        </td>
                        <td className="px-4 py-3">
                          <RecipientChips
                            names={recipientNames(row)}
                            empty={t(($) => $.policies.no_groups)}
                            testId={`welink-policy-groups-${key}`}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <span className="flex items-center gap-1.5 text-label text-foreground">
                            <StatusDot tone={row.enabled ? "success" : "muted"} />
                            {row.enabled ? t(($) => $.policies.enabled) : t(($) => $.policies.disabled)}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {delivery ? (
                            <span className="flex items-center gap-1.5 text-label text-foreground">
                              <StatusDot tone={DELIVERY_TONE[statusKey] ?? "muted"} />
                              {formatClock(deliveryTimestamp(delivery))}
                            </span>
                          ) : (
                            <span className="text-label text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {canWrite ? (
                            <button
                              type="button"
                              className="text-label text-info transition-colors hover:underline"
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

function deliveryTimestamp(delivery: WelinkNotifyDelivery | null): string | null {
  if (!delivery) return null;
  return delivery.delivered_at ?? delivery.created_at;
}
