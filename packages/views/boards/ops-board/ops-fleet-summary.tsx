"use client";

import { Cpu, Link2, TriangleAlert } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { summarizeOpsFleet, type AssessedOpsServer } from "./ops-board-model";

export function OpsFleetSummary({ assessed, total }: { assessed: AssessedOpsServer[]; total: number }) {
  const { t } = useBoardsT();
  const fleet = summarizeOpsFleet(assessed);

  const missing = total - fleet.total;
  const cells = [
    {
      icon: Link2,
      label: t(($) => $.ops.fleet_reachability),
      value:
        fleet.stale + fleet.unreachable + missing > 0
          ? t(($) => $.ops.fleet_reachability_mixed, {
              ok: String(fleet.reachable),
              total: String(total),
              extra: String(fleet.stale + fleet.unreachable + missing),
            })
          : t(($) => $.ops.fleet_reachability_value, {
              ok: String(fleet.reachable),
              total: String(total),
            }),
      warn: fleet.stale + fleet.unreachable + missing > 0,
    },
    {
      icon: Cpu,
      label: t(($) => $.ops.fleet_peak),
      value: peakLine(t, fleet),
      warn: fleet.peakCpu != null && fleet.peakCpu.pct > 80,
    },
    {
      icon: TriangleAlert,
      label: t(($) => $.ops.fleet_attention),
      value:
        fleet.attentionHosts + missing > 0
          ? t(($) => $.ops.fleet_attention_value, { count: fleet.attentionHosts + missing })
          : t(($) => $.ops.fleet_attention_clear),
      warn: fleet.attentionHosts + missing > 0,
    },
  ];

  return (
    <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border bg-border @2xl/board:grid-cols-3">
      {cells.map((cell) => (
        <div key={cell.label} className="flex min-w-0 flex-col gap-1 bg-card px-4 py-3">
          <dt className="flex items-center gap-1.5 truncate text-caption font-medium text-muted-foreground">
            <cell.icon aria-hidden="true" className="size-3.5 shrink-0" />
            {cell.label}
          </dt>
          <dd
            className={cn(
              "m-0 truncate text-title-sm font-medium tabular-nums",
              cell.warn && "text-warning",
            )}
          >
            {cell.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function peakLine(
  t: ReturnType<typeof useBoardsT>["t"],
  fleet: ReturnType<typeof summarizeOpsFleet>,
): string {
  const candidates: { pct: number; key: string; args: Record<string, string> }[] = [];
  if (fleet.peakDisk) {
    candidates.push({
      pct: fleet.peakDisk.pct,
      key: "disk",
      args: {
        pct: String(fleet.peakDisk.pct),
        host: fleet.peakDisk.name,
        mount: fleet.peakDisk.mount === "/" ? t(($) => $.ops.root_disk) : fleet.peakDisk.mount,
      },
    });
  }
  if (fleet.peakMem) {
    candidates.push({
      pct: fleet.peakMem.pct,
      key: "mem",
      args: { pct: String(fleet.peakMem.pct), host: fleet.peakMem.name },
    });
  }
  if (fleet.peakCpu) {
    candidates.push({
      pct: fleet.peakCpu.pct,
      key: "cpu",
      args: { pct: String(fleet.peakCpu.pct), host: fleet.peakCpu.name },
    });
  }
  const top = candidates.sort((a, b) => b.pct - a.pct)[0];
  if (!top) return t(($) => $.ops.fleet_peak_none);
  if (top.key === "disk") return t(($) => $.ops.fleet_peak_disk, top.args);
  if (top.key === "mem") return t(($) => $.ops.fleet_peak_mem, top.args);
  return t(($) => $.ops.fleet_peak_cpu, top.args);
}
