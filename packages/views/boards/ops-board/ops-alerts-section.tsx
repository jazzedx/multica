"use client";

import { ChevronRight, CircleAlert, CircleCheck, CircleDashed } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import type { OpsAlertGroup, OpsAlertRow } from "./ops-board-model";

function SeverityIcon({ severity }: { severity: OpsAlertRow["severity"] | "lost" }) {
  const wrap = "flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-hover";
  if (severity === "lost") {
    return (
      <span className={wrap}>
        <CircleDashed aria-hidden="true" className="size-4 text-warning" />
      </span>
    );
  }
  if (severity === "bad") {
    return (
      <span className={cn(wrap, "bg-destructive/10")}>
        <CircleAlert aria-hidden="true" className="size-4 text-destructive" />
      </span>
    );
  }
  return (
    <span className={cn(wrap, "bg-warning/10")}>
      <CircleAlert aria-hidden="true" className="size-4 text-warning" />
    </span>
  );
}

export function OpsAlertsSection({
  groups,
  onOpenServer,
}: {
  groups: OpsAlertGroup[];
  onOpenServer: (serverId: string) => void;
}) {
  const { t } = useBoardsT();

  if (groups.length === 0) {
    return (
      <section
        className="flex items-center gap-4 rounded-xl border border-border bg-surface px-5 py-5"
        aria-label={t(($) => $.ops.alerts_title)}
      >
        <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-success/10">
          <CircleCheck aria-hidden="true" className="size-6 text-success" />
        </span>
        <div>
          <h2 className="text-label font-semibold">{t(($) => $.ops.alerts_title)}</h2>
          <p className="mt-0.5 text-caption text-muted-foreground">{t(($) => $.ops.all_good)}</p>
        </div>
      </section>
    );
  }

  const bad = groups.filter((g) => g.server.severity === "bad").length;
  const lost = groups.filter((g) => g.server.severity === "lost").length;
  const warn = groups.length - bad - lost;
  const headline = [
    bad > 0 ? t(($) => $.ops.alerts_bad, { count: bad }) : "",
    lost > 0 ? t(($) => $.ops.alerts_lost, { count: lost }) : "",
    warn > 0 ? t(($) => $.ops.alerts_warn, { count: warn }) : "",
  ]
    .filter(Boolean)
    .join(t(($) => $.ops.alerts_sep));

  return (
    <section className="rounded-xl border border-border bg-surface" aria-label={t(($) => $.ops.alerts_title)}>
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <h2 className="text-label font-semibold">{t(($) => $.ops.alerts_title)}</h2>
        <span
          className={cn(
            "text-caption font-medium tabular-nums",
            bad || lost ? "text-destructive" : "text-warning",
          )}
        >
          {headline}
        </span>
      </div>
      <ul className="divide-y divide-border">
        {groups.map((group) => {
          const rail =
            group.server.severity === "lost" ? "lost" : group.items[0]?.severity ?? "warn";
          const badge =
            group.server.severity === "bad"
              ? t(($) => $.ops.badge_critical)
              : group.server.severity === "lost"
                ? t(($) => $.ops.badge_stale)
                : t(($) => $.ops.badge_watch);
          return (
            <li key={group.server.id}>
              <button
                type="button"
                onClick={() => onOpenServer(group.server.id)}
                className="group flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-hover"
              >
                <SeverityIcon severity={group.server.severity === "lost" ? "lost" : rail} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-label font-semibold">{group.server.name}</span>
                    <span
                      className={cn(
                        "rounded-md px-1.5 py-px text-caption font-medium",
                        group.server.severity === "bad" && "bg-destructive/10 text-destructive",
                        group.server.severity === "lost" && "bg-warning/10 text-warning",
                        group.server.severity === "warn" && "bg-warning/10 text-warning",
                      )}
                    >
                      {badge}
                    </span>
                  </span>
                  <span className="mt-1 block text-caption leading-5 text-muted-foreground">
                    {group.items.map((item, i) => (
                      <span key={`${item.what}-${i}`}>
                        {i > 0 ? <span className="px-1 text-faint">·</span> : null}
                        {formatAlertItem(item, t)}
                      </span>
                    ))}
                  </span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
                />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type BoardsT = ReturnType<typeof useBoardsT>["t"];

function reasonLabel(t: BoardsT, code: string) {
  switch (code) {
    case "connection_refused":
      return t(($) => $.ops.reason.connection_refused);
    case "credential_key_unavailable":
      return t(($) => $.ops.reason.credential_key_unavailable);
    case "timeout":
      return t(($) => $.ops.reason.timeout);
    case "host_key_mismatch":
      return t(($) => $.ops.reason.host_key_mismatch);
    case "auth_failed":
      return t(($) => $.ops.reason.auth_failed);
    case "unreachable":
      return t(($) => $.ops.reason.unreachable);
    default:
      return code.replaceAll("_", " ");
  }
}

function thresholdHint(t: BoardsT, level: OpsAlertRow["severity"]) {
  return level === "bad" ? t(($) => $.ops.over_90) : t(($) => $.ops.over_80);
}

function formatAlertItem(item: OpsAlertRow, t: BoardsT): string {
  if (item.what === "sample_failed") {
    return t(($) => $.ops.alert_sample_failed, { reason: reasonLabel(t, item.why) });
  }
  if (item.what === "stale") {
    return t(($) => $.ops.alert_stale, { reason: reasonLabel(t, item.why) });
  }
  if (item.what === "biz_failed") {
    return t(($) => $.ops.alert_biz_failed, { name: item.why.replace(/\.service$/i, "") });
  }
  if (item.what === "cpu") {
    return t(($) => $.ops.alert_cpu, { pct: item.why, hint: thresholdHint(t, item.severity) });
  }
  if (item.what === "memory") {
    return t(($) => $.ops.alert_memory, { pct: item.why, hint: thresholdHint(t, item.severity) });
  }
  if (item.what === "disk") {
    const [mount, pct, total] = item.why.split(":");
    const label = mount === "/" ? t(($) => $.ops.root_disk) : mount;
    return t(($) => $.ops.alert_disk, {
      mount: label,
      pct,
      total,
      hint: thresholdHint(t, item.severity),
    });
  }
  if (item.what === "gpu") {
    const [pct, used, total] = item.why.split(":");
    return t(($) => $.ops.alert_gpu, { pct, used, total });
  }
  return item.what;
}