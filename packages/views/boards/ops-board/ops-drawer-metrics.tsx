"use client";

import { Activity, Cpu, HardDrive, Layers } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import type { AssessedOpsServer } from "./ops-board-model";

function bar(level: "" | "warn" | "bad", pct: number | null) {
  if (pct == null) return null;
  return (
    <div className="mt-2 h-1 overflow-hidden rounded-full bg-border" aria-hidden="true">
      <div
        className={cn(
          "h-full rounded-full bg-brand transition-[width] duration-200 ease-ui-out",
          level === "warn" && "bg-warning",
          level === "bad" && "bg-destructive",
        )}
        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
      />
    </div>
  );
}

export function OpsDrawerMetrics({ server }: { server: AssessedOpsServer }) {
  const { t } = useBoardsT();
  const sp = server.sample;
  const load =
    sp.load_average &&
    [sp.load_average.one, sp.load_average.five, sp.load_average.fifteen]
      .map((n) => n.toLocaleString(undefined, { maximumFractionDigits: 2 }))
      .join(" / ");

  const cells = [
    {
      icon: Cpu,
      label: t(($) => $.ops.meter_cpu),
      value: sp.cpu_percent == null ? "—" : `${Math.round(sp.cpu_percent)}%`,
      level: server.cpuLv,
      pct: sp.cpu_percent ?? null,
      sub: sp.cores ? t(($) => $.ops.drawer_cores_count, { count: sp.cores }) : undefined,
    },
    {
      icon: Layers,
      label: t(($) => $.ops.meter_memory),
      value: server.memPct == null ? "—" : `${server.memPct}%`,
      level: server.memLv,
      pct: server.memPct,
      sub:
        sp.memory &&
        `${Math.round(sp.memory.used_bytes / 1024 ** 3)}G / ${Math.round(sp.memory.total_bytes / 1024 ** 3)}G`,
    },
    {
      icon: Activity,
      label: t(($) => $.ops.drawer_load_short),
      value: load ?? "—",
      level: "" as const,
      pct: null,
      sub: t(($) => $.ops.drawer_load_hint),
    },
    {
      icon: HardDrive,
      label: t(($) => $.ops.drawer_worst_disk),
      value: server.worstDisk?.pct == null ? "—" : `${server.worstDisk.pct}%`,
      level: server.worstDisk?.lv ?? "",
      pct: server.worstDisk?.pct ?? null,
      sub: server.worstDisk
        ? server.worstDisk.mount === "/"
          ? t(($) => $.ops.root_disk)
          : server.worstDisk.mount
        : undefined,
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-2">
      {cells.map((cell) => (
        <div key={cell.label} className="rounded-lg border border-border bg-surface px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-caption text-muted-foreground">
            <cell.icon aria-hidden="true" className="size-3.5" />
            {cell.label}
          </div>
          <p
            className={cn(
              "mt-1 text-title-sm font-medium tabular-nums",
              cell.level === "warn" && "text-warning",
              cell.level === "bad" && "text-destructive",
            )}
          >
            {cell.value}
          </p>
          {cell.sub ? <p className="mt-0.5 text-caption text-muted-foreground">{cell.sub}</p> : null}
          {bar(cell.level, cell.pct)}
        </div>
      ))}
    </div>
  );
}