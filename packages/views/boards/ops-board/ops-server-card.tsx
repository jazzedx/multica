"use client";

import { Cpu, HardDrive, Network, Server, TriangleAlert } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import type { AssessedOpsServer } from "./ops-board-model";
import { OpsRingGauge } from "./ops-ring-gauge";

export function OpsServerCard({
  server,
  onOpen,
  samplePulseKey,
  live,
}: {
  server: AssessedOpsServer;
  onOpen: () => void;
  samplePulseKey: string | number;
  live: boolean;
}) {
  const { t } = useBoardsT();
  const sp = server.sample;
  const showMeters = server.usable || server.stale;
  const diskLabel =
    server.worstDisk?.labelKey === "root"
      ? t(($) => $.ops.root_disk)
      : (server.worstDisk?.mount ?? "");

  return (
    <button
      type="button"
      id={`ops-server-${server.id}`}
      onClick={onOpen}
      className={cn(
        "flex flex-col rounded-xl border bg-surface text-left transition-colors hover:bg-surface-hover",
        server.severity === "bad" && "border-destructive/35",
        server.stale && "border-dashed border-warning/50",
        server.severity !== "bad" && !server.stale && "border-border",
      )}
    >
      <div className="flex flex-col gap-3 p-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-hover">
            {live ? (
              <span
                className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-success motion-reduce:animate-none animate-pulse"
                aria-hidden="true"
              />
            ) : null}
            <Server aria-hidden="true" className="size-4 text-muted-foreground" />
          </span>
          <div className="min-w-0 flex-1">
            <span className="block truncate text-label font-semibold">{server.name}</span>
            {server.relay ? (
              <span className="text-caption text-muted-foreground">{t(($) => $.ops.relay)}</span>
            ) : null}
          </div>
        </div>

        {showMeters ? (
          <div className="flex justify-around gap-2 rounded-lg bg-surface-hover/60 px-1 py-3">
            <OpsRingGauge
              label={t(($) => $.ops.meter_cpu)}
              value={sp.cpu_percent ?? null}
              level={server.cpuLv}
              live={live}
              pulseKey={samplePulseKey}
            />
            <OpsRingGauge
              label={t(($) => $.ops.meter_memory)}
              value={server.memPct}
              level={server.memLv}
              live={live}
              pulseKey={samplePulseKey}
            />
            {server.worstDisk ? (
              <OpsRingGauge
                label={diskLabel}
                value={server.worstDisk.pct}
                level={server.worstDisk.lv}
                live={live}
                pulseKey={samplePulseKey}
              />
            ) : (
              <OpsRingGauge
                label={t(($) => $.ops.meter_disk)}
                value={null}
                level=""
                live={live}
                pulseKey={samplePulseKey}
              />
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-caption text-destructive">
            <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
            {t(($) => $.ops.card_unreachable)}
          </div>
        )}

        <div className="flex flex-wrap gap-1.5">
          {sp.gpu ? <Chip icon={Cpu} label={t(($) => $.ops.chip_gpu, { used: sp.gpu.used, total: sp.gpu.total })} /> : null}
          {sp.ports?.length ? (
            <Chip icon={Network} label={t(($) => $.ops.chip_ports, { count: sp.ports.length })} />
          ) : null}
          {server.stale && server.staleForKey ? (
            <Chip
              icon={HardDrive}
              warn
              label={
                server.staleForKey === "just_now"
                  ? t(($) => $.ops.stale_just_now)
                  : t(($) => $.ops.stale_ago, { minutes: server.staleForKey })
              }
            />
          ) : null}
          {!server.stale && server.bizFailed.length > 0 ? (
            <Chip
              icon={TriangleAlert}
              bad
              label={t(($) => $.ops.chip_biz_failed, { count: server.bizFailed.length })}
            />
          ) : null}
          {!server.stale && server.bizFailed.length === 0 && showMeters ? (
            <Chip label={t(($) => $.ops.chip_biz_ok)} ok />
          ) : null}
        </div>
      </div>
    </button>
  );
}

function Chip({
  icon: Icon,
  label,
  warn,
  bad,
  ok,
}: {
  icon?: typeof Server;
  label: string;
  warn?: boolean;
  bad?: boolean;
  ok?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-caption text-muted-foreground",
        warn && "border-warning/30 text-warning",
        bad && "border-destructive/30 text-destructive",
        ok && "border-success/25 text-success",
      )}
    >
      {Icon ? <Icon aria-hidden="true" className="size-3 shrink-0 opacity-80" /> : null}
      <span className="truncate">{label}</span>
    </span>
  );
}