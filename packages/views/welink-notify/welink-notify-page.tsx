"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { cn } from "@multica/ui/lib/utils";
import { useWorkspaceId } from "@multica/core/hooks";
import {
  saveWelinkNotifyGroups,
  saveWelinkNotifyPolicies,
  saveWelinkNotifyTemplates,
  welinkNotifyConfigOptions,
  type WelinkNotifyPolicy,
  type WelinkNotifyTemplate,
  type WelinkRecipientGroup,
} from "@multica/core/welink-notify";
import { useWelinkNotifyT } from "./i18n";
import { defaultTemplateFor, toPolicyInput } from "./lib";
import { WelinkConnectTab } from "./components/connect-tab";
import { WelinkEventsTab } from "./components/events-tab";
import { WelinkGroupsTab } from "./components/groups-tab";
import { WelinkLogTab } from "./components/log-tab";
import { WelinkPolicyTab } from "./components/policy-tab";

type TabKey = "connect" | "policies" | "events" | "groups" | "log";

const TABS: { key: TabKey; labelKey: "connect" | "policies" | "templates" | "groups" | "log"; platformOnly?: boolean }[] = [
  { key: "connect", labelKey: "connect", platformOnly: true },
  { key: "policies", labelKey: "policies" },
  { key: "events", labelKey: "templates" },
  { key: "groups", labelKey: "groups" },
  { key: "log", labelKey: "log" },
];

export function WelinkNotifyPage() {
  const { t } = useWelinkNotifyT();
  const currentWorkspaceId = useWorkspaceId() ?? "";
  const [workspaceId, setWorkspaceId] = useState(currentWorkspaceId);
  const [tab, setTab] = useState<TabKey>("policies");
  const queryClient = useQueryClient();

  useEffect(() => {
    setWorkspaceId(currentWorkspaceId);
  }, [currentWorkspaceId]);

  const config = useQuery(welinkNotifyConfigOptions(workspaceId));
  const data = config.data ?? null;
  const canWrite = data?.access === "write";
  const showConnect = Boolean(data?.is_global_admin);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["welink-notify", "config", workspaceId] });

  const savePolicies = useMutation({
    mutationFn: (policies: WelinkNotifyPolicy[]) =>
      saveWelinkNotifyPolicies({
        workspaceId,
        policies: policies.map((policy, index) => toPolicyInput(policy, index)),
      }),
    onSuccess: () => {
      toast.success(t(($) => $.saved));
      void invalidate();
    },
    onError: () => toast.error(t(($) => $.save_failed)),
  });

  const saveGroups = useMutation({
    mutationFn: (groups: WelinkRecipientGroup[]) =>
      saveWelinkNotifyGroups({
        workspaceId,
        groups: groups.map((group) => ({
          id: group.id || undefined,
          name: group.name,
          member_ids: group.member_ids,
          webhook_url: group.webhook_url || undefined,
          roster: group.roster ?? [],
          at_accounts: group.at_accounts ?? [],
        })),
      }),
    onSuccess: () => {
      toast.success(t(($) => $.groups.saved));
      void invalidate();
    },
    onError: () => toast.error(t(($) => $.groups.save_failed)),
  });

  const saveTemplate = useMutation({
    mutationFn: (template: WelinkNotifyTemplate) =>
      saveWelinkNotifyTemplates({
        workspaceId,
        templates: [
          {
            event: template.event,
            title: template.title,
            body: template.body,
          },
        ],
      }),
    onSuccess: () => {
      toast.success(t(($) => $.events_tab.saved));
      void invalidate();
    },
    onError: () => toast.error(t(($) => $.events_tab.save_failed)),
  });

  const templates = useMemo(() => {
    const stored = data?.templates ?? [];
    return (["ops_alert", "blocked_task"] as const).map(
      (event) => stored.find((item) => item.event === event) ?? defaultTemplateFor(event),
    );
  }, [data]);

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

  const sender = data.installation.sender ?? "disabled";
  const connected = data.installation.status === "active" || sender === "mock";
  const workspaceSlug =
    data.workspaces.find((workspace) => workspace.id === workspaceId)?.slug ?? data.workspaces[0]?.slug ?? "";
  const bindHref = workspaceSlug ? `/${workspaceSlug}/apps` : "/apps";

  const visibleTabs = TABS.filter((item) => !item.platformOnly || showConnect);
  const activeTab = visibleTabs.some((item) => item.key === tab) ? tab : "policies";

  return (
    <div className={activeTab === "log" ? "flex h-full min-h-[30rem] flex-col gap-4" : "space-y-4"} data-testid="welink-notify-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-title-sm font-medium text-foreground">{t(($) => $.title)}</h2>
          <span
            className={cn(
              "inline-flex items-center rounded-full border px-2 py-0.5 text-caption leading-4",
              connected
                ? "border-success/40 bg-success/10 text-success"
                : "border-border bg-muted text-muted-foreground",
            )}
            data-testid="welink-notify-connected-badge"
          >
            {connected ? t(($) => $.connected_badge) : t(($) => $.not_connected_badge)}
          </span>
        </div>
        <div className="flex items-center gap-2" data-testid="welink-notify-workspace">
          <span className="text-label text-muted-foreground">{t(($) => $.workspace_label)}</span>
          <Select
            items={data.workspaces.map((workspace) => ({
              value: workspace.id,
              label: workspace.name,
            }))}
            value={workspaceId}
            onValueChange={(value) => value && setWorkspaceId(value)}
            disabled={data.workspaces.length <= 1}
          >
            <SelectTrigger className="h-8 w-36 rounded-lg" data-testid="welink-notify-workspace-select">
              <SelectValue>
                {() =>
                  data.workspaces.find((workspace) => workspace.id === workspaceId)?.name ?? ""
                }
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
      </div>

      <div
        className="flex min-w-0 items-center gap-5 border-b border-border"
        role="tablist"
        aria-label={t(($) => $.title)}
      >
        {visibleTabs.map((item) => {
          const active = activeTab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`welink-tab-${item.key}`}
              onClick={() => setTab(item.key)}
              className={cn(
                "relative -mb-px flex shrink-0 items-center gap-1.5 border-b-2 pb-2 text-label transition-colors duration-150 outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
                active
                  ? "border-info font-medium text-info"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <span>{t(($) => $.tabs[item.labelKey])}</span>
              {item.key === "connect" ? (
                <span className="text-caption font-normal text-muted-foreground">
                  {t(($) => $.tabs.connect_hint)}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {activeTab === "connect" && showConnect ? (
        <WelinkConnectTab data={data} workspaceId={workspaceId} canWrite={canWrite} bindHref={bindHref} />
      ) : null}
      {activeTab === "policies" ? (
        <>
          {!canWrite ? (
            <p className="text-label text-muted-foreground" data-testid="welink-notify-read-only">
              {t(($) => $.read_only_notice)}
            </p>
          ) : null}
          <WelinkPolicyTab
            policies={data.policies ?? []}
            groups={data.groups ?? []}
            events={data.events ?? []}
            deliveries={data.deliveries ?? []}
            canWrite={canWrite}
            saving={savePolicies.isPending}
            onSave={(policies) => savePolicies.mutate(policies)}
          />
        </>
      ) : null}
      {activeTab === "events" ? (
        <WelinkEventsTab
          events={data.events ?? []}
          templates={templates}
          canWrite={canWrite}
          saving={saveTemplate.isPending}
          onSaveTemplate={(template) => saveTemplate.mutate(template)}
        />
      ) : null}
      {activeTab === "groups" ? (
        <WelinkGroupsTab
          groups={data.groups ?? []}
          members={data.members ?? []}
          canWrite={canWrite}
          saving={saveGroups.isPending}
          onSave={(groups) => saveGroups.mutate(groups)}
        />
      ) : null}
      {activeTab === "log" ? (
        <WelinkLogTab workspaceId={workspaceId} groups={data.groups ?? []} simulated={sender === "mock"} />
      ) : null}
    </div>
  );
}
