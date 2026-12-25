"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Trash2 } from "@multica/ui/icons";
import { Alert, AlertDescription, AlertTitle } from "@multica/ui/components/ui/alert";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { toast } from "sonner";
import { useWorkspaceId } from "@multica/core/hooks";
import {
  WELINK_ALERT_LEVELS,
  WELINK_NOTIFY_EVENTS,
  saveWelinkNotifyPolicies,
  welinkNotifyConfigOptions,
  type WelinkAlertLevel,
  type WelinkNotifyConfig,
  type WelinkNotifyDelivery,
  type WelinkNotifyEvent,
  type WelinkNotifyMember,
  type WelinkNotifyPolicyInput,
} from "@multica/core/welink-notify";
import { cn } from "@multica/ui/lib/utils";
import { useWelinkNotifyT } from "./i18n";

type Draft = Record<WelinkNotifyEvent, WelinkNotifyPolicyInput>;

const DEFAULT_LEVEL: WelinkAlertLevel = "warning";

const DELIVERY_STATUS_TONE: Record<string, string> = {
  sent: "text-success",
  retrying: "text-warning",
  failed: "text-destructive",
  expired: "text-muted-foreground",
};

function formatDeliveryTime(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

type DeliveryStatusKey = "sent" | "retrying" | "failed" | "expired";

function deliveryStatusKey(status: string): DeliveryStatusKey {
  return status === "sent" || status === "retrying" || status === "failed" || status === "expired"
    ? status
    : "failed";
}

function deliveryTone(status: string): string {
  return DELIVERY_STATUS_TONE[deliveryStatusKey(status)] ?? "text-muted-foreground";
}

function buildDraft(config: WelinkNotifyConfig): Draft {
  const draft: Draft = {
    ops_alert: { event: "ops_alert", min_level: DEFAULT_LEVEL, recipient_ids: [] },
    blocked_task: { event: "blocked_task", min_level: null, recipient_ids: [] },
  };
  for (const policy of config.policies) {
    draft[policy.event] = {
      event: policy.event,
      min_level: policy.event === "ops_alert" ? (policy.min_level ?? DEFAULT_LEVEL) : null,
      recipient_ids: [...policy.recipient_ids],
    };
  }
  return draft;
}

/**
 * WeLink notification settings (VTX-329 A-1 + VTX-409 A-2): the per-workspace
 * notification policy for a platform administrator (write), a workspace
 * administrator (read only) or nobody (no entry), and the per-recipient
 * delivery log. A-2's sender gate reports either the inert mock upstream
 * (connected state, simulated deliveries labeled as such) or the not-connected
 * state; the real upstream's active state belongs to VTX-410 B.
 */
export function WelinkNotifyPage() {
  const { t } = useWelinkNotifyT();
  const currentWorkspaceId = useWorkspaceId() ?? "";
  const [workspaceId, setWorkspaceId] = useState(currentWorkspaceId);
  const queryClient = useQueryClient();

  useEffect(() => {
    setWorkspaceId(currentWorkspaceId);
  }, [currentWorkspaceId]);

  const config = useQuery(welinkNotifyConfigOptions(workspaceId));
  const data = config.data ?? null;

  const [draft, setDraft] = useState<Draft | null>(null);
  useEffect(() => {
    setDraft(data ? buildDraft(data) : null);
  }, [data]);

  const canWrite = data?.access === "write";
  const membersById = useMemo(() => {
    const map = new Map<string, WelinkNotifyMember>();
    for (const member of data?.members ?? []) map.set(member.user_id, member);
    return map;
  }, [data]);

  const save = useMutation({
    mutationFn: (policies: WelinkNotifyPolicyInput[]) => saveWelinkNotifyPolicies({ workspaceId, policies }),
    onSuccess: () => {
      toast.success(t(($) => $.saved));
      void queryClient.invalidateQueries({ queryKey: ["welink-notify", "config", workspaceId] });
    },
    onError: () => toast.error(t(($) => $.save_failed)),
  });

  if (config.isPending) {
    return <Skeleton className="h-56 rounded-lg" data-testid="welink-notify-loading" />;
  }

  if (config.isError || !data) {
    return (
      <div className="flex flex-col items-center gap-1 py-12 text-center" data-testid="welink-notify-forbidden">
        <h2 className="text-title-sm font-medium">{t(($) => $.no_access_title)}</h2>
        <p className="text-label text-muted-foreground">{t(($) => $.no_access_description)}</p>
      </div>
    );
  }

  // VTX-409 A-2: the sender gate flips the page to the connected state. The
  // mock upstream is inert — its deliveries are simulated, and the page says
  // so rather than claiming a real WeLink delivery.
  const sender = data.installation.sender ?? "disabled";
  const mockSender = sender === "mock";
  const connected = data.installation.status === "active" || mockSender;

  const setRecipients = (event: WelinkNotifyEvent, recipientIds: string[]) =>
    setDraft((current) => (current ? { ...current, [event]: { ...current[event], recipient_ids: recipientIds } } : current));
  const setLevel = (event: WelinkNotifyEvent, level: WelinkAlertLevel) =>
    setDraft((current) => (current ? { ...current, [event]: { ...current[event], min_level: level } } : current));
  const addRecipient = (event: WelinkNotifyEvent, userId: string) => {
    if (draft && !draft[event].recipient_ids.includes(userId)) {
      setRecipients(event, [...draft[event].recipient_ids, userId]);
    }
  };

  const unboundNames = (recipientIds: string[]) =>
    recipientIds
      .map((id) => membersById.get(id))
      .filter((member): member is WelinkNotifyMember => !!member && member.binding_status === "unbound")
      .map((member) => member.name || member.email);
  const needsFollowNames = (recipientIds: string[]) =>
    recipientIds
      .map((id) => membersById.get(id))
      .filter((member): member is WelinkNotifyMember => !!member && member.binding_status === "needs_follow")
      .map((member) => member.name || member.email);
  const recipientName = (delivery: WelinkNotifyDelivery) =>
    delivery.recipient_name || delivery.recipient_id;

  const handleSave = () => {
    if (!draft) return;
    save.mutate(WELINK_NOTIFY_EVENTS.map((event) => draft[event]));
  };

  return (
    <div className="space-y-6" data-testid="welink-notify-page">
      <div className="space-y-1">
        <h2 className="text-title-sm font-medium">{t(($) => $.title)}</h2>
        <p className="text-label text-muted-foreground">{t(($) => $.description)}</p>
      </div>

      {connected ? (
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-4 py-3"
          data-testid="welink-notify-connected"
        >
          <Badge variant="outline">{t(($) => $.connected_badge)}</Badge>
          <span className="text-label text-muted-foreground">
            {mockSender ? t(($) => $.mock_sender_notice) : t(($) => $.real_sender_notice)}
          </span>
        </div>
      ) : (
        <Alert data-testid="welink-notify-not-connected">
          <AlertTitle>{t(($) => $.not_connected_title)}</AlertTitle>
          <AlertDescription>{t(($) => $.not_connected_description)}</AlertDescription>
        </Alert>
      )}

      {!canWrite ? (
        <p className="text-label text-muted-foreground" data-testid="welink-notify-read-only">
          {t(($) => $.read_only_notice)}
        </p>
      ) : null}

      {canWrite && data.workspaces.length > 1 ? (
        <div className="flex items-center gap-3">
          <span className="text-label text-muted-foreground">{t(($) => $.workspace_label)}</span>
          <Select
            items={data.workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))}
            value={workspaceId}
            onValueChange={(value) => value && setWorkspaceId(value)}
          >
            <SelectTrigger className="w-56" data-testid="welink-notify-workspace-select">
              <SelectValue>
                {() => data.workspaces.find((workspace) => workspace.id === workspaceId)?.name ?? ""}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {data.workspaces.map((workspace) => (
                <SelectItem key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {draft ? (
        <div className="space-y-4">
          {WELINK_NOTIFY_EVENTS.map((event) => {
            const policy = draft[event];
            const available = data.members.filter((member) => !policy.recipient_ids.includes(member.user_id));
            const unbound = unboundNames(policy.recipient_ids);
            const needsFollow = needsFollowNames(policy.recipient_ids);
            return (
              <section key={event} className="space-y-3 rounded-lg border border-border bg-card p-4" data-testid={`welink-event-${event}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BellRing aria-hidden="true" className="size-4 text-muted-foreground" />
                    <h3 className="text-body font-medium">{t(($) => $.events[event].label)}</h3>
                  </div>
                  <Badge variant="outline" data-testid={`welink-event-${event}-channel`}>
                    {t(($) => $.channel_notification_center)}
                  </Badge>
                </div>

                {event === "ops_alert" ? (
                  <div className="flex items-center gap-3">
                    <span className="text-label text-muted-foreground">{t(($) => $.events.ops_alert.level_label)}</span>
                    <Select
                      items={WELINK_ALERT_LEVELS.map((level) => ({ value: level, label: t(($) => $.levels[level]) }))}
                      value={policy.min_level ?? DEFAULT_LEVEL}
                      onValueChange={(value) => value && setLevel(event, value as WelinkAlertLevel)}
                    >
                      <SelectTrigger className="w-48" disabled={!canWrite} data-testid={`welink-event-${event}-level`}>
                        <SelectValue>
                          {() => t(($) => $.levels[(policy.min_level ?? DEFAULT_LEVEL) as WelinkAlertLevel])}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {WELINK_ALERT_LEVELS.map((level) => (
                          <SelectItem key={level} value={level}>
                            {t(($) => $.levels[level])}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}

                <div className="space-y-2">
                  <span className="text-label text-muted-foreground">{t(($) => $.recipients_label)}</span>
                  <div className="flex flex-wrap items-center gap-2" data-testid={`welink-event-${event}-recipients`}>
                    {policy.recipient_ids.length === 0 ? (
                      <span className="text-label text-muted-foreground">{t(($) => $.recipients_empty)}</span>
                    ) : null}
                    {policy.recipient_ids.map((id) => {
                      const member = membersById.get(id);
                      const name = member?.name || member?.email || id;
                      const binding = member?.binding_status ?? "unbound";
                      return (
                        <span
                          key={id}
                          className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-label"
                          data-testid={`welink-recipient-${event}-${id}`}
                        >
                          <span>{name}</span>
                          <Badge
                            variant={binding === "bound" ? "outline" : "secondary"}
                            className={cn(binding !== "bound" && "text-warning")}
                          >
                            {t(($) => $.binding[binding])}
                          </Badge>
                          {canWrite ? (
                            <button
                              type="button"
                              aria-label={t(($) => $.remove_recipient, { name })}
                              className="text-muted-foreground hover:text-foreground"
                              onClick={() =>
                                setRecipients(
                                  event,
                                  policy.recipient_ids.filter((recipientId) => recipientId !== id),
                                )
                              }
                            >
                              <Trash2 aria-hidden="true" className="size-3.5" />
                            </button>
                          ) : null}
                        </span>
                      );
                    })}
                  </div>
                  {canWrite && available.length > 0 ? (
                    <Select
                      items={available.map((member) => ({ value: member.user_id, label: member.name || member.email }))}
                      value=""
                      onValueChange={(value) => value && addRecipient(event, value)}
                    >
                      <SelectTrigger className="w-48" data-testid={`welink-event-${event}-add`}>
                        <SelectValue>{() => t(($) => $.add_recipient)}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {available.map((member) => (
                          <SelectItem key={member.user_id} value={member.user_id}>
                            {member.name || member.email}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}
                  {unbound.length > 0 ? (
                    <p className="text-label text-warning" data-testid={`welink-event-${event}-unbound-warning`}>
                      {t(($) => $.unbound_warning, { names: unbound.join(", ") })}
                    </p>
                  ) : null}
                  {needsFollow.length > 0 ? (
                    <p className="text-label text-warning" data-testid={`welink-event-${event}-needs-follow-warning`}>
                      {t(($) => $.needs_follow_warning, { names: needsFollow.join(", ") })}
                    </p>
                  ) : null}
                </div>
              </section>
            );
          })}

          {canWrite ? (
            <div className="flex justify-end">
              <Button onClick={handleSave} disabled={save.isPending} data-testid="welink-notify-save">
                {save.isPending ? t(($) => $.saving) : t(($) => $.save)}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <section className="space-y-2" data-testid="welink-deliveries">
        <h3 className="text-body font-medium">{t(($) => $.deliveries_title)}</h3>
        {data.deliveries.length === 0 ? (
          <p className="text-label text-muted-foreground" data-testid="welink-deliveries-empty">
            {t(($) => $.deliveries_empty)}
          </p>
        ) : (
          <div className="rounded-lg border border-border bg-card">
            {data.deliveries.map((delivery) => {
              const status = deliveryStatusKey(delivery.status);
              const name = recipientName(delivery);
              return (
                <div
                  key={delivery.id}
                  className="space-y-1 border-b border-border px-4 py-3 last:border-b-0"
                  data-testid={`welink-delivery-${delivery.id}`}
                  data-status={status}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-body font-medium">{name}</span>
                    <Badge variant="outline">
                      {t(($) => $.events[delivery.event as WelinkNotifyEvent]?.label ?? delivery.event)}
                    </Badge>
                    <span
                      className={cn("text-label font-medium", deliveryTone(delivery.status))}
                      data-testid={`welink-delivery-status-${delivery.id}`}
                    >
                      {t(($) => $.delivery_status[status])}
                    </span>
                  </div>
                  {delivery.message ? (
                    <p className="text-label text-muted-foreground">{delivery.message}</p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-3 text-caption text-muted-foreground">
                    {delivery.attempts > 0 ? (
                      <span>{t(($) => $.delivery_attempts, { count: delivery.attempts })}</span>
                    ) : null}
                    {status === "retrying" && delivery.next_attempt_at ? (
                      <span>{t(($) => $.delivery_next_attempt, { time: formatDeliveryTime(delivery.next_attempt_at) })}</span>
                    ) : null}
                    {status === "sent" && delivery.delivered_at ? (
                      <span>{formatDeliveryTime(delivery.delivered_at)}</span>
                    ) : null}
                    {status === "expired" ? <span>{t(($) => $.delivery_expired_hint)}</span> : null}
                    {delivery.code ? <span>{t(($) => $.delivery_code, { code: delivery.code })}</span> : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
