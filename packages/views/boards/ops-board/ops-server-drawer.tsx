"use client";

import { useBoardClock } from "../use-board-clock";

import { Network, Server, X } from "@multica/ui/icons";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@multica/ui/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@multica/ui/components/ui/sheet";
import { cn } from "@multica/ui/lib/utils";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentMember } from "@multica/core/permissions";
import { useWorkspacePaths } from "@multica/core/paths";
import { serverOptions } from "@multica/core/resources";
import { RelayRouteName } from "../../settings/components/relay-access";
import { AppLink } from "../../navigation";
import { useBoardsT } from "../i18n";
import type { AssessedOpsServer } from "./ops-board-model";
import {
  bytesToGbLabel,
  isBusinessService,
  groupSamplePortRows,
  listenScopeAddressList,
  listenScopeKind,
  opsBusinessPortGroups,
  sampleReasonCode,
} from "./ops-board-model";
import { OpsBizServiceRow } from "./ops-biz-service-row";
import { opsReasonLabel } from "./ops-reason";
import { OpsDrawerMetrics } from "./ops-drawer-metrics";
import { OpsDrawerSection } from "./ops-drawer-section";
import { OpsDrawerTriage } from "./ops-drawer-triage";
import {
  isGenericInfraUnit,
  portOwnerHeadline,
  sampleBusinessContextTitles,
  sortedPortOwnersForGroup,
  type OpsPortGroup,
  systemdUnitLabels,
  type ServerSample,
} from "./ops-board-model";

export function OpsServerDrawer({
  server,
  open,
  onOpenChange,
}: {
  server: AssessedOpsServer | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useBoardsT();
  const clock = useBoardClock();
  const wsId = useWorkspaceId() ?? "";
  const { role } = useCurrentMember(wsId);
  const manage = role === "admin" || role === "owner";
  const paths = useWorkspacePaths();
  const connection = useQuery({
    ...serverOptions(wsId, server?.id ?? ""),
    enabled: open && !!server?.id && !!wsId,
  });

  if (!server) return null;
  const sp = server.sample;
  const statusLabel =
    server.severity === "bad"
      ? t(($) => $.ops.drawer_status_bad)
      : server.severity === "lost"
        ? t(($) => $.ops.drawer_status_lost)
        : server.severity === "warn"
          ? t(($) => $.ops.drawer_status_warn)
          : t(($) => $.ops.drawer_status_ok);

  const bizServices = (sp.services ?? [])
    .filter((s) => isBusinessService(s.name))
    .sort((a, b) => Number(b.state === "failed") - Number(a.state === "failed"));

  const portGroups = groupSamplePortRows(sp);
  const bizPortGroups = opsBusinessPortGroups(sp, portGroups);
  const portsKnown = sp.ports_available ?? portGroups.length > 0;

  const sampledTime = sp.sampled_at && clock.long(sp.sampled_at);

  const conn = connection.data;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="flex flex-col gap-0 bg-background p-0 sm:!max-w-none data-[side=right]:!w-[45vw] data-[side=right]:!max-w-[45vw] data-[side=right]:sm:!max-w-[45vw]"
      >
        <div className="shrink-0 border-b border-border px-5 pb-4 pt-5">
          <SheetHeader className="space-y-3 p-0 text-left">
            <div className="flex items-start justify-between gap-2">
              <span
                className={cn(
                  "inline-flex items-center rounded-full px-2.5 py-0.5 text-caption font-semibold",
                  server.severity === "bad" && "bg-destructive/10 text-destructive",
                  server.severity === "lost" && "bg-warning/10 text-warning",
                  server.severity === "warn" && "bg-warning/10 text-warning",
                  server.severity === "ok" && "bg-surface text-muted-foreground",
                )}
              >
                {statusLabel}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                className="shrink-0"
                onClick={() => onOpenChange(false)}
                aria-label={t(($) => $.ops.drawer_close)}
              >
                <X aria-hidden="true" />
              </Button>
            </div>
            <SheetTitle className="text-title-sm leading-snug">{server.name}</SheetTitle>
            <AppLink
              className="text-caption text-brand hover:underline"
              href={paths.serverDetail(server.id)}
            >
              {t(($) => $.ops.drawer_server_detail)}
            </AppLink>
            <div className="space-y-1 text-caption text-muted-foreground">
              {conn ? (
                <p className="break-all">
                  {conn.protocol.toUpperCase()} · {conn.host}:{conn.port}
                  {manage && <> · <RelayRouteName wsId={wsId} relayId={conn.relay_id} /></>}
                </p>
              ) : manage && server.relay ? (
                <p>{t(($) => $.ops.drawer_ssh_relay)}</p>
              ) : (
                <p>{t(($) => $.ops.drawer_ssh)}</p>
              )}
              <p className="flex items-center gap-1.5">
                <Server aria-hidden="true" className="size-3.5 shrink-0" />
                {sampledTime ? t(($) => $.ops.drawer_sampled_at, { time: sampledTime }) : t(($) => $.ops.drawer_no_sample)}
              </p>
            </div>
          </SheetHeader>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          <OpsDrawerTriage server={server} />

          <OpsDrawerMetrics server={server} />

          {server.mounts.length > 0 ? (
            <OpsDrawerSection title={t(($) => $.ops.drawer_disks)}>
              <div className="divide-y divide-border rounded-md border border-border">
                {server.mounts.map((m) => {
                  const pct = m.total_bytes > 0 ? Math.round((m.used_bytes / m.total_bytes) * 100) : null;
                  const hot = pct != null && pct > 90;
                  return (
                    <div
                      key={m.mount}
                      className={cn("flex items-center justify-between gap-3 px-3 py-2 text-caption", hot && "bg-destructive/5")}
                    >
                      <span className="font-mono text-label">
                        {m.mount === "/" ? t(($) => $.ops.root_disk) : m.mount}
                      </span>
                      <span className={cn("tabular-nums", hot && "font-semibold text-destructive")}>
                        {bytesToGbLabel(m.used_bytes)} / {bytesToGbLabel(m.total_bytes)} · {pct ?? "—"}%
                      </span>
                    </div>
                  );
                })}
              </div>
            </OpsDrawerSection>
          ) : null}

          {bizServices.length > 0 ? (
            <OpsDrawerSection title={t(($) => $.ops.drawer_biz_services)}>
              <div className="divide-y divide-border rounded-md border border-border">
                {bizServices.map((svc) => (
                  <OpsBizServiceRow key={svc.name} service={svc} />
                ))}
              </div>
            </OpsDrawerSection>
          ) : null}

          {server.sysFailed.length > 0 ? (
            <OpsDrawerSection title={t(($) => $.ops.drawer_sys_fold_title)}>
              <details className="text-caption">
                <summary className="cursor-pointer text-muted-foreground">
                  {t(($) => $.ops.drawer_sys_failed, { count: server.sysFailed.length })}
                </summary>
                <ul className="mt-2 space-y-1 pl-2">
                  {server.sysFailed.map((s) => (
                    <li key={s.name} className="font-mono text-foreground">
                      {s.name}
                    </li>
                  ))}
                </ul>
              </details>
            </OpsDrawerSection>
          ) : null}

          {(!server.usable || server.stale) && sp.reason ? (
            <OpsDrawerSection title={t(($) => $.ops.drawer_reason)}>
              <p className="text-caption text-muted-foreground">{opsReasonLabel(t, sampleReasonCode(sp.reason))}</p>
              {manage ? (
                <AppLink
                  className="mt-1 inline-block text-caption text-brand hover:underline"
                  href={`${paths.settings()}?tab=servers`}
                >
                  {t(($) => $.ops.drawer_check_connection)}
                </AppLink>
              ) : null}
            </OpsDrawerSection>
          ) : null}

          {portsKnown && portGroups.length > 0 ? (
            <OpsDrawerSection
              title={t(($) => $.ops.drawer_ports)}
              icon={<Network className="size-3.5" />}
            >
              <p className="mb-2 text-caption text-muted-foreground">{t(($) => $.ops.drawer_ports_caption)}</p>
              {bizPortGroups.length > 0 ? (
                <>
                  <p className="mb-1 text-caption font-medium text-foreground">{t(($) => $.ops.drawer_ports_biz)}</p>
                  <PortTable groups={bizPortGroups} sample={sp} t={t} />
                </>
              ) : null}
              <details className={bizPortGroups.length > 0 ? "mt-3" : undefined} open={bizPortGroups.length === 0}>
                <summary className="cursor-pointer text-caption font-medium text-foreground">
                  {t(($) => $.ops.drawer_ports_all, { count: portGroups.length })}
                </summary>
                <div className="mt-2 max-h-64 overflow-y-auto">
                  <PortTable groups={portGroups} sample={sp} t={t} />
                </div>
              </details>
            </OpsDrawerSection>
          ) : portsKnown === false ? (
            <OpsDrawerSection title={t(($) => $.ops.drawer_ports)}>
              <p className="text-caption text-muted-foreground">{t(($) => $.ops.drawer_ports_unavailable)}</p>
            </OpsDrawerSection>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function PortTable({
  groups,
  sample,
  t,
}: {
  groups: OpsPortGroup[];
  sample: ServerSample;
  t: ReturnType<typeof useBoardsT>["t"];
}) {
  return (
    <table className="w-full border-collapse text-caption">
      <thead>
        <tr className="border-b border-border text-muted-foreground">
          <th className="w-14 pb-2 text-left font-medium">{t(($) => $.ops.col_port_number)}</th>
          <th className="w-12 pb-2 text-left font-medium">{t(($) => $.ops.col_port_proto)}</th>
          <th className="min-w-[9rem] pb-2 text-left font-medium">{t(($) => $.ops.col_port_scope)}</th>
          <th className="pb-2 text-left font-medium">{t(($) => $.ops.col_port_service)}</th>
        </tr>
      </thead>
      <tbody>
        {groups.map((row) => {
          const owners = sortedPortOwnersForGroup(sample, row);
          const scope = listenScopeKind(row.addresses);
          const scopeAddrs = listenScopeAddressList(row.addresses);
          const top = owners[0];
          const headline = top ? portOwnerHeadline(top, t) : null;
          const labels = top ? systemdUnitLabels(top, t) : null;
          const genericOnly = top && isGenericInfraUnit(top) && !headline;
          const bizContext = genericOnly ? sampleBusinessContextTitles(sample, t) : [];
          const ownerSep = t(($) => $.ops.owner_list_sep);
          const primary =
            headline ??
            (genericOnly
              ? t(($) => $.ops.port_role_reverse_proxy)
              : (labels?.title ?? top?.replace(/\.service$/i, "") ?? ""));
          return (
            <tr key={row.key} className="border-t border-border align-top">
              <td className="py-2 font-mono tabular-nums text-foreground">{row.port}</td>
              <td className="py-2 uppercase text-muted-foreground">{row.protocol}</td>
              <td className="py-2 text-caption text-muted-foreground">
                <p className="text-foreground">{listenScopeColumnTitle(t, scope)}</p>
                <p className="mt-0.5 leading-snug">{listenScopeColumnHint(t, scope, scopeAddrs)}</p>
              </td>
              <td className="py-2 text-muted-foreground">
                {owners.length ? (
                  <div className="space-y-1">
                    <p className="text-label font-medium text-foreground">{primary}</p>
                    {headline && labels ? (
                      <p className="text-caption text-muted-foreground">{labels.title}</p>
                    ) : genericOnly && labels ? (
                      <p className="text-caption text-muted-foreground">
                        {t(($) => $.ops.port_process_unit, { unit: labels.unit })}
                      </p>
                    ) : null}
                    {bizContext.length > 0 ? (
                      <p className="text-caption text-foreground">
                        {t(($) => $.ops.port_biz_on_host, { names: bizContext.join(ownerSep) })}
                      </p>
                    ) : null}
                    {!genericOnly ? (
                      <p className="font-mono text-caption text-muted-foreground">
                        {owners.length > 1
                          ? owners.map((u) => systemdUnitLabels(u, t).unit).join(" · ")
                          : labels?.unit}
                      </p>
                    ) : null}
                    {owners.length > 1 ? (
                      <p className="text-caption text-muted-foreground">
                        {t(($) => $.ops.port_also_listening, { count: owners.length - 1 })}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  t(($) => $.ops.port_owner_unknown)
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function listenScopeColumnTitle(
  t: ReturnType<typeof useBoardsT>["t"],
  scope: ReturnType<typeof listenScopeKind>,
): string {
  switch (scope) {
    case "all_dual":
      return t(($) => $.ops.port_scope_col_all_dual);
    case "all_ipv4":
      return t(($) => $.ops.port_scope_col_all_ipv4);
    case "all_ipv6":
      return t(($) => $.ops.port_scope_col_all_ipv6);
    case "localhost":
      return t(($) => $.ops.port_scope_col_localhost);
    case "mixed":
      return t(($) => $.ops.port_scope_col_mixed);
    default:
      return t(($) => $.ops.port_scope_col_hosts);
  }
}

function listenScopeColumnHint(
  t: ReturnType<typeof useBoardsT>["t"],
  scope: ReturnType<typeof listenScopeKind>,
  addrs: string,
): string {
  switch (scope) {
    case "all_dual":
      return t(($) => $.ops.port_scope_hint_all_dual);
    case "all_ipv4":
      return t(($) => $.ops.port_scope_hint_all_ipv4);
    case "all_ipv6":
      return t(($) => $.ops.port_scope_hint_all_ipv6);
    case "localhost":
      return t(($) => $.ops.port_scope_hint_localhost);
    case "mixed":
      return t(($) => $.ops.port_scope_hint_addrs, { addrs });
    default:
      return t(($) => $.ops.port_scope_hint_addrs, { addrs });
  }
}
