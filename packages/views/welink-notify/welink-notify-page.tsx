"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Trash2 } from "@multica/ui/icons";
import { Alert, AlertDescription, AlertTitle } from "@multica/ui/components/ui/alert";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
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
  saveWelinkInstallation,
  saveWelinkNotifyPolicies,
  testWelinkInstallation,
  welinkNotifyConfigOptions,
  type WelinkAlertLevel,
  type WelinkNotifyConfig,
  type WelinkNotifyDelivery,
  type WelinkNotifyEvent,
  type WelinkNotifyMember,
  type WelinkNotifyPolicyInput,
} from "@multica/core/welink-notify";
import { cn } from "@multica/ui/lib/utils";
import { AppLink } from "../navigation";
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

/** The API error sentence for a credential save/test failure, with a translated fallback. */
function installationErrorText(error: unknown, fallback: string): string {
  const body = typeof error === "object" && error !== null && "body" in error
    ? (error as { body?: unknown }).body
    : undefined;
  if (typeof body === "object" && body !== null && "error" in body) {
    const message = (body as { error?: unknown }).error;
    if (typeof message === "string" && message.trim()) return message;
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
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
  const [appIdInput, setAppIdInput] = useState("");
  const [appSecretInput, setAppSecretInput] = useState("");
  const [appAccessNotice, setAppAccessNotice] = useState<"saved" | "rotated" | null>(null);
  const [testFailure, setTestFailure] = useState<string | null>(null);

  const saveApp = useMutation({
    mutationFn: () => saveWelinkInstallation({ appId: appIdInput.trim(), appSecret: appSecretInput.trim() }),
    onSuccess: (result) => {
      setAppAccessNotice(result.rotated ? "rotated" : "saved");
      setAppSecretInput("");
      setTestFailure(null);
      toast.success(t(($) => $.app_access.saved));
      void queryClient.invalidateQueries({ queryKey: ["welink-notify", "config", workspaceId] });
    },
    onError: (error: unknown) => toast.error(installationErrorText(error, t(($) => $.app_access.save_failed))),
  });
  const testApp = useMutation({
    mutationFn: () => testWelinkInstallation(),
    onSuccess: () => {
      setTestFailure(null);
      setAppAccessNotice(null);
      toast.success(t(($) => $.app_access.test_success));
      void queryClient.invalidateQueries({ queryKey: ["welink-notify", "config", workspaceId] });
    },
    onError: (error: unknown) => {
      const message = installationErrorText(error, t(($) => $.app_access.test_failed));
      setTestFailure(message);
      void queryClient.invalidateQueries({ queryKey: ["welink-notify", "config", workspaceId] });
    },
  });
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
  const workspaceSlug = data.workspaces.find((workspace) => workspace.id === workspaceId)?.slug ?? data.workspaces[0]?.slug ?? "";
  const bindHref = workspaceSlug ? `/${workspaceSlug}/apps` : "/apps";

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

      <section className="space-y-3 rounded-lg border border-border bg-card p-4" data-testid="welink-app-access">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <h3 className="text-body font-medium">{t(($) => $.app_access.title)}</h3>
            <p className="text-caption text-muted-foreground">{t(($) => $.app_access.scope)}</p>
          </div>
          <Badge variant="outline" data-testid="welink-app-access-status">
            {data.installation.has_secret
              ? data.installation.status === "active"
                ? t(($) => $.connected_badge)
                : t(($) => $.app_access.status_pending_test)
              : t(($) => $.app_access.status_not_configured)}
          </Badge>
        </div>

        {canWrite ? (
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (appIdInput.trim() && appSecretInput.trim()) saveApp.mutate();
            }}
          >
            <div className="flex flex-col gap-1">
              <label className="text-label text-muted-foreground" htmlFor="welink-app-id">
                {t(($) => $.app_access.app_id_label)}
              </label>
              <Input
                id="welink-app-id"
                className="w-56"
                value={appIdInput}
                onChange={(event) => setAppIdInput(event.target.value)}
                placeholder={data.installation.app_id || t(($) => $.app_access.app_id_placeholder)}
                autoComplete="off"
                data-testid="welink-app-id-input"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-label text-muted-foreground" htmlFor="welink-app-secret">
                {t(($) => $.app_access.app_secret_label)}
              </label>
              <Input
                id="welink-app-secret"
                type="password"
                className="w-56"
                value={appSecretInput}
                onChange={(event) => setAppSecretInput(event.target.value)}
                placeholder={data.installation.has_secret ? "••••••••" : t(($) => $.app_access.app_secret_placeholder)}
                autoComplete="new-password"
                data-testid="welink-app-secret-input"
              />
            </div>
            <Button
              type="submit"
              disabled={!appIdInput.trim() || !appSecretInput.trim() || saveApp.isPending}
              data-testid="welink-app-save"
            >
              {saveApp.isPending ? t(($) => $.saving) : t(($) => $.app_access.save)}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!data.installation.has_secret || testApp.isPending}
              onClick={() => testApp.mutate()}
              data-testid="welink-app-test"
            >
              {testApp.isPending ? t(($) => $.app_access.testing) : t(($) => $.app_access.test)}
            </Button>
          </form>
        ) : (
          <p className="text-label text-muted-foreground" data-testid="welink-app-access-read-only">
            {data.installation.has_secret
              ? t(($) => $.app_access.read_only_configured)
              : t(($) => $.app_access.read_only_unconfigured)}
          </p>
        )}

        {appAccessNotice ? (
          <p className="text-label text-muted-foreground" data-testid="welink-app-access-notice">
            {appAccessNotice === "rotated"
              ? t(($) => $.app_access.rotated_notice)
              : t(($) => $.app_access.saved_notice)}
          </p>
        ) : null}
        {testFailure ? (
          <p className="text-label text-destructive" data-testid="welink-app-access-test-error">
            {testFailure}
          </p>
        ) : null}
        {canWrite ? (
          <p className="text-caption text-muted-foreground">
            {t(($) => $.app_access.rotation_hint)}
          </p>
        ) : null}
        <p className="text-label">
          <AppLink href={bindHref} className="text-primary hover:underline" data-testid="welink-app-bind-link">
            {t(($) => $.app_access.bind_link)}
          </AppLink>
        </p>
      </section>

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
