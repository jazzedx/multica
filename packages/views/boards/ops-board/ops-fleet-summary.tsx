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
    <div className="grid gap-2 @2xl/board:grid-cols-3">
      {cells.map((cell) => (
        <div
          key={cell.label}
          className={cn(
            "flex gap-3 rounded-lg border border-border bg-surface px-3 py-2.5",
            cell.warn && "border-warning/30",
          )}
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-hover text-muted-foreground">
            <cell.icon aria-hidden="true" className="size-4" />
          </span>
          <span className="min-w-0">
            <span className="block text-caption text-muted-foreground">{cell.label}</span>
            <span className={cn("block text-label font-medium tabular-nums", cell.warn && "text-warning")}>
              {cell.value}
            </span>
          </span>
        </div>
      ))}
    </div>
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
