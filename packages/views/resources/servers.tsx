"use client";

import { useState, type ReactNode } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { useCurrentMember } from "@multica/core/permissions";
import {
  sampleOptions,
  serverListOptions,
  serverOptions,
  useServerSample,
  type ResourcePort,
  type ResourceService,
  type ServerSample,
} from "@multica/core/resources";
import {
  Activity,
  Box,
  ChevronRight,
  Cpu,
  HardDrive,
  Layers,
  Server,
  type IconComponent,
} from "@multica/ui/icons";
import { buttonVariants } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@multica/ui/components/ui/dialog";
import { cn } from "@multica/ui/lib/utils";
import { ConnectionModeName } from "../settings/components/relay-access";
import { ServerAgentAccessLabel } from "./server-agent-access";
import { AppLink } from "../navigation";
import { useT } from "../i18n";
import { TeachingEmptyState } from "../explain";
import {
  panel,
  QueryState,
  ResourcePage,
  rowClass,
  Section,
  useResourceText,
  type ResourceTextKey,
} from "./shared";

const rate = (used: number, total: number) =>
  total > 0 ? (100 * used) / total : null;
const percent = (value: number | null) =>
  value == null ? "—" : `${Math.round(value)}%`;
function diskRate(sample: ServerSample) {
  return rate(
    sample.storage.reduce((n, s) => n + s.used_bytes, 0),
    sample.storage.reduce((n, s) => n + s.total_bytes, 0),
  );
}
const memoryRate = (sample: ServerSample) =>
  sample.memory
    ? rate(sample.memory.used_bytes, sample.memory.total_bytes)
    : null;
function mean(values: (number | null)[]) {
  const known = values.filter((n): n is number => n !== null);
  return known.length ? known.reduce((s, n) => s + n, 0) / known.length : null;
}
function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ["KiB", "MiB", "GiB", "TiB", "PiB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log2(n) / 10) - 1);
  return `${(n / 1024 ** (idx + 1)).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${units[idx]}`;
}
function Metric({
  icon: Icon,
  title,
  value,
  usage,
  detail,
}: {
  icon: IconComponent;
  title: string;
  value: string;
  usage?: number | null;
  detail?: ReactNode;
}) {
  return (
    <div className={cn(panel, "min-w-0 space-y-2 p-4")}>
      <h3 className="flex items-center gap-2 text-body text-muted-foreground">
        <Icon className="size-4 text-info" />
        {title}
      </h3>
      <p className="text-display-sm font-medium tabular-nums">{value}</p>
      {detail && (
        <div className="text-caption text-muted-foreground">{detail}</div>
      )}
      {usage != null && (
        <div
          aria-hidden="true"
          className="h-1.5 overflow-hidden rounded-md bg-muted"
        >
          <div
            className="h-full bg-chart-2"
            style={{ width: `${Math.min(100, Math.max(0, usage))}%` }}
          />
        </div>
      )}
    </div>
  );
}
function SampleStatus({ sample }: { sample: ServerSample }) {
  const t = useResourceText();
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-caption font-medium",
        sample.status === "available"
          ? "text-success"
          : sample.status === "unavailable"
            ? "text-destructive"
            : "text-muted-foreground",
      )}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {t(sample.status)}
    </span>
  );
}
function Timestamp({ value }: { value?: string | null }) {
  return value && Number.isFinite(Date.parse(value)) ? (
    <time dateTime={value}>{new Date(value).toLocaleString()}</time>
  ) : (
    <>—</>
  );
}
export function ServersPage() {
  const ws = useWorkspaceId();
  const paths = useWorkspacePaths();
  const t = useResourceText();
  const { t: settingsText } = useT("settings");
  const { role } = useCurrentMember(ws);
  const manage = role === "admin" || role === "owner";
  // The list carries each server's stored sample, kept fresh by the backend
  // sampler, so only servers without one need a sample request of their own.
  const list = useQuery({ ...serverListOptions(ws, true), refetchInterval: 60_000 });
  const servers = list.data ?? [];
  const missing = servers.filter((s) => !s.sample);
  const fetched = useQueries({
    queries: missing.map((s) => ({
      ...sampleOptions(ws, s.id),
      // The list never carries some samples (too large, or past the
      // response budget), so keep polling a row that already has one; the
      // server answers from its stored sample. A row whose sample failed is
      // read again only when it remounts or the user retries.
      refetchInterval: (query: { state: { data?: unknown } }) =>
        query.state.data ? 60_000 : (false as const),
    })),
  });
  const fetchedById = new Map(missing.map((s, i) => [s.id, fetched[i]!]));
  const rows = servers.map((s) => ({
    server: s,
    sample: s.sample ?? fetchedById.get(s.id)?.data,
    query: fetchedById.get(s.id),
  }));
  const samples = rows.flatMap(({ sample }) =>
    sample &&
    (sample.status === "available" || sample.status === "partial") &&
    sample.capabilities?.system !== false
      ? [sample]
      : [],
  );
  const cpu = mean(samples.map((s) => s.cpu_percent));
  const mem = mean(samples.map(memoryRate));
  const disk = mean(samples.map(diskRate));
  const sampledServices = samples.filter(
    (s) => s.services_available ?? s.services.length > 0,
  );
  const services = sampledServices.flatMap((s) => s.services);
  const hasServices = sampledServices.length > 0;
  const firstRun = list.data?.length === 0;
  return (
    <ResourcePage
      title={t("servers")}
      intro="boards_servers"
      actions={
        manage && !firstRun && (
          <AppLink
            className={buttonVariants({ variant: "outline", size: "sm" })}
            href={`${paths.settings()}?tab=servers`}
          >
            {t("manage_connections")}
          </AppLink>
        )
      }
    >
      {firstRun ? (
        <TeachingEmptyState
          icon={Server}
          title={t("empty_servers_title")}
          description={t("empty_servers_desc")}
          adminAction={
            <AppLink
              className={buttonVariants({ size: "sm" })}
              href={`${paths.settings()}?tab=servers`}
            >
              {t("empty_servers_action")}
            </AppLink>
          }
          memberNote={t("empty_servers_member")}
        />
      ) : (
        <QueryState
          loading={list.isPending}
          error={list.error}
          retry={list.refetch}
        >
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Metric
              title={t("avg_cpu")}
              icon={Cpu}
              value={percent(cpu)}
              usage={cpu}
            />
            <Metric
              title={t("avg_memory")}
              icon={Layers}
              value={percent(mem)}
              usage={mem}
            />
            <Metric
              title={t("avg_disk")}
              icon={HardDrive}
              value={percent(disk)}
              usage={disk}
            />
            <Metric
              title={t("healthy_services")}
              icon={Activity}
              value={
                hasServices
                  ? `${services.filter((s) => s.health === "healthy").length}/${services.length}`
                  : "—"
              }
            />
          </div>
          {servers.length > 0 && (
            <p className="text-caption text-muted-foreground">
              {settingsText(($) => $.resources.averages_basis, {
                used: samples.length,
                total: servers.length,
              })}
            </p>
          )}
          <Section title={t("hosts")}>
            <div className={cn(panel, "divide-y overflow-hidden")}>
              {rows.map(({ server: s, sample, query: q }) => {
                return (
                  <div key={s.id}>
                    <AppLink className={rowClass} href={paths.serverDetail(s.id)}>
                      <Server className="size-8 shrink-0 rounded-md bg-info/10 p-1.5 text-info" />
                      <div className="min-w-0 flex-1">
                        <strong className="block truncate text-body">
                          {s.name}
                        </strong>
                        <span className="text-caption text-muted-foreground">
                          {s.protocol.toUpperCase()} · {s.host}:{s.port}
                          {manage && <> · <ConnectionModeName mode={s.connection_mode ?? (s.relay_id ? "relay" : "direct")} /></>}
                        </span>
                      </div>
                      {sample && (
                        <div className="text-right">
                          <SampleStatus sample={sample} />
                          <div className="text-caption text-muted-foreground">
                            <Timestamp value={sample.sampled_at} />
                          </div>
                        </div>
                      )}
                      {q?.isPending && <small>{t("loading")}</small>}
                      <ChevronRight className="size-4" />
                    </AppLink>
                    {q?.error && <QueryState error={q.error} retry={q.refetch} />}
                  </div>
                );
              })}
            </div>
          </Section>
        </QueryState>
      )}
    </ResourcePage>
  );
}
export function ServerDetailPage({ connectionId }: { connectionId: string }) {
  const ws = useWorkspaceId();
  const { role } = useCurrentMember(ws);
  const paths = useWorkspacePaths();
  const t = useResourceText();
  const server = useQuery(serverOptions(ws, connectionId));
  const sample = useServerSample(ws, connectionId);
  const data = sample.data;
  return (
    <ResourcePage
      title={server.data?.name || t("servers")}
      breadcrumb={t("servers")}
      back={{ href: paths.servers(), label: t("servers") }}
      actions={data && <SampleStatus sample={data} />}
    >
      <QueryState
        error={server.error}
        loading={server.isPending}
        retry={server.refetch}
      >
        {server.data && (
          <p className="break-all text-body text-muted-foreground">
            {server.data.host} · {server.data.protocol.toUpperCase()} /{" "}
            {server.data.port} ·{" "}
            <ServerAgentAccessLabel ws={ws} server={server.data} />
            {(role === "admin" || role === "owner") && <> · <ConnectionModeName mode={server.data.connection_mode ?? (server.data.relay_id ? "relay" : "direct")} /></>}
          </p>
        )}
        <QueryState
          error={sample.error}
          loading={sample.isPending}
          retry={sample.refetch}
        >
          {data && <SampleDetails key={connectionId} sample={data} />}
        </QueryState>
      </QueryState>
    </ResourcePage>
  );
}
// Copy for each sample reason code the backend reports.
const SAMPLE_REASON_TEXT: Partial<Record<string, ResourceTextKey>> = {
  connection_failed: "connection_failed",
  file_transfer_only: "file_transfer_only",
  system_data_unavailable: "system_data_unavailable",
  incomplete_system_data: "incomplete_system_data",
  relay_offline: "reason_relay_offline",
  auth_failed: "reason_auth_failed",
  unreachable: "reason_unreachable",
  timeout: "reason_timeout",
  host_untrusted: "reason_host_untrusted",
  host_key_confirmation_required: "reason_host_key_confirmation_required",
  credential_key_unavailable: "reason_credential_key_unavailable",
};
function SampleDetails({ sample: s }: { sample: ServerSample }) {
  const t = useResourceText();
  const [detail, setDetail] = useState<
    { service: ResourceService } | { port: ResourcePort } | null
  >(null);
  const reason = s.reason ? SAMPLE_REASON_TEXT[s.reason] : undefined;
  const serviceMsg = (value: string) => {
    const keys = [
      "healthy",
      "unhealthy",
      "unknown",
      "active",
      "inactive",
      "failed",
      "activating",
      "deactivating",
    ] as const;
    const match = keys.find((k) => k === value);
    return match ? t(match) : value;
  };
  const portsKnown = s.ports_available ?? s.ports.length > 0;
  const servicesKnown = s.services_available ?? s.services.length > 0;
  const containersKnown =
    s.containers_available ?? s.containers.length > 0;
  const containerState = (state: string) =>
    state === "running"
      ? t("active")
      : state === "exited"
        ? t("inactive")
        : state;
  const portText = (p: ResourcePort) =>
    `${p.address || "*"}:${p.port} / ${p.protocol.toUpperCase()}`;
  const owners = (p: ResourcePort) =>
    s.services
      .filter((v) =>
        v.ports.some(
          (a) =>
            a.port === p.port &&
            a.protocol === p.protocol &&
            a.address === p.address,
        ),
      )
      .map((v) => v.name)
      .join(", ") || t("unknown");
  const field = (label: string, value: ReactNode) => (
    <div>
      <dt className="text-caption text-muted-foreground">{label}</dt>
      <dd className="break-words text-body">{value}</dd>
    </div>
  );
  return (
    <>
      <div className={cn(panel, "space-y-2 p-4 text-body")}>
        <dl className="flex flex-wrap gap-x-8 gap-y-2">
          {field(t("sampled"), <Timestamp value={s.sampled_at} />)}
          {field(t("last_success"), <Timestamp value={s.last_success_at} />)}
        </dl>
        {reason && <p className="text-muted-foreground">{t(reason)}</p>}
      </div>
      {s.capabilities?.system === false ? null : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Metric
              title={t("load_average")}
              icon={Activity}
              value={
                s.load_average
                  ? [
                      s.load_average.one,
                      s.load_average.five,
                      s.load_average.fifteen,
                    ]
                      .map((n) =>
                        n.toLocaleString(undefined, {
                          maximumFractionDigits: 2,
                        }),
                      )
                      .join(" / ")
                  : "—"
              }
              detail={t("load_intervals")}
            />
            <Metric
              title={t("cpu")}
              icon={Cpu}
              value={percent(s.cpu_percent)}
              usage={s.cpu_percent}
            />
            <Metric
              title={t("memory")}
              icon={Layers}
              value={percent(memoryRate(s))}
              usage={memoryRate(s)}
              detail={
                s.memory &&
                `${bytes(s.memory.used_bytes)} / ${bytes(s.memory.total_bytes)}`
              }
            />
            <Metric
              title={t("disk")}
              icon={HardDrive}
              value={percent(diskRate(s))}
              usage={diskRate(s)}
            />
          </div>
          <Section title={t("mounts")}>
            {s.storage.length ? (
              <div className={cn(panel, "divide-y")}>
                {s.storage.map((d) => (
                  <div
                    key={d.mount}
                    className="flex flex-wrap justify-between gap-2 p-3 text-body"
                  >
                    <code>{d.mount}</code>
                    <span>
                      {bytes(d.used_bytes)} / {bytes(d.total_bytes)} ·{" "}
                      {percent(rate(d.used_bytes, d.total_bytes))}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <QueryState empty={t("metric_unavailable")} />
            )}
          </Section>
          <Section title={t("containers")}>
            {containersKnown && s.containers.length ? (
              <div className={cn(panel, "divide-y")}>
                {s.containers.map((c) => (
                  <div
                    key={c.id || c.name}
                    className="flex min-w-0 flex-wrap items-center gap-3 px-4 py-3 text-body"
                  >
                    <Box className="size-4 shrink-0" />
                    <strong className="min-w-0 flex-1 truncate font-medium">
                      {c.name}
                    </strong>
                    <code className="min-w-0 truncate text-caption text-muted-foreground">
                      {c.image}
                    </code>
                    <span className="shrink-0 text-caption text-muted-foreground">
                      {containerState(c.state)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <QueryState
                empty={t(
                  containersKnown ? "no_containers" : "metric_unavailable",
                )}
              />
            )}
          </Section>
          <Section title={t("services")}>
            {servicesKnown && s.services.length ? (
              <div className={cn(panel, "divide-y")}>
                {s.services.map((v) => (
                  <button
                    type="button"
                    key={v.name}
                    className={cn(rowClass, "w-full text-left")}
                    onClick={() => setDetail({ service: v })}
                  >
                    <Box className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate text-body font-medium">
                      {v.name}
                    </span>
                    <span className="text-caption text-muted-foreground">
                      {serviceMsg(v.state)} · {serviceMsg(v.health)}
                    </span>
                    <ChevronRight className="size-4" />
                  </button>
                ))}
              </div>
            ) : (
              <QueryState
                empty={t(servicesKnown ? "no_services" : "metric_unavailable")}
              />
            )}
          </Section>
          <Section title={t("ports")}>
            {portsKnown && s.ports.length ? (
              <div className={cn(panel, "divide-y")}>
                {s.ports.map((p, i) => (
                  <button
                    key={`${portText(p)}-${i}`}
                    className={cn(rowClass, "w-full text-left")}
                    type="button"
                    onClick={() => setDetail({ port: p })}
                  >
                    <code className="min-w-0 flex-1 break-all text-body">
                      {portText(p)}
                    </code>
                    <span className="truncate text-caption text-muted-foreground">
                      {owners(p)}
                    </span>
                    <ChevronRight className="size-4" />
                  </button>
                ))}
              </div>
            ) : (
              <QueryState
                empty={t(portsKnown ? "no_ports" : "metric_unavailable")}
              />
            )}
          </Section>
        </>
      )}
      <Dialog
        open={detail !== null}
        onOpenChange={(open) => {
          if (!open) setDetail(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {detail &&
                ("service" in detail
                  ? detail.service.name
                  : portText(detail.port))}
            </DialogTitle>
            <DialogDescription>
              {t(
                detail && "service" in detail
                  ? "service_details"
                  : "port_details",
              )}
            </DialogDescription>
          </DialogHeader>
          {detail && (
            <dl className="grid gap-4 sm:grid-cols-2">
              {"service" in detail ? (
                <>
                  {field(t("state"), serviceMsg(detail.service.state))}
                  {field(t("health"), serviceMsg(detail.service.health))}
                  {field(
                    t("ports"),
                    portsKnown && detail.service.ports.length
                      ? detail.service.ports.map((p) => (
                          <p key={portText(p)}>{portText(p)}</p>
                        ))
                      : t(portsKnown ? "no_ports" : "metric_unavailable"),
                  )}
                  {field(
                    t("sampled"),
                    <Timestamp
                      value={detail.service.sampled_at || s.sampled_at}
                    />,
                  )}
                </>
              ) : (
                <>
                  {field(
                    t("services"),
                    servicesKnown
                      ? owners(detail.port)
                      : t("metric_unavailable"),
                  )}
                  {field(t("sampled"), <Timestamp value={s.sampled_at} />)}
                </>
              )}
            </dl>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
