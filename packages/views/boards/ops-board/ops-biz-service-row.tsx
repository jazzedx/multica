"use client";

import type { ReactNode } from "react";
import type { ResourceService } from "@multica/core/resources";
import { ChevronRight } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { systemdUnitLabels } from "./ops-board-model";

export function OpsBizServiceRow({ service }: { service: ResourceService }) {
  const { t } = useBoardsT();
  const { title, unit } = systemdUnitLabels(service.name, t);
  const failed = service.state === "failed";
  const expandable =
    failed ||
    !!service.result?.trim() ||
    !!service.sub_state?.trim() ||
    (service.health !== "unknown" && service.health !== "healthy");

  const portCount = (service.ports ?? []).length;

  if (!expandable) {
    return (
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
        <ServiceTitle title={title} unit={unit} />
        <StatusLine t={t} state={service.state} portCount={portCount} failed={failed} />
      </div>
    );
  }

  return (
    <details className={cn("group", failed && "bg-destructive/5")}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
        <div className="min-w-0 flex-1">
          <ServiceTitle title={title} unit={unit} />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <StatusLine t={t} state={service.state} portCount={portCount} failed={failed} />
          <ChevronRight
            aria-hidden="true"
            className="size-4 text-muted-foreground transition-transform group-open:rotate-90"
          />
        </div>
      </summary>
      <ServiceDetailPanel className="space-y-1.5 border-t border-border px-3 pb-3 pt-2 text-caption text-muted-foreground">
        <p className="font-mono text-label text-foreground">{unit}</p>
        {service.sub_state ? (
          <p>
            <span className="text-muted-foreground">{t(($) => $.ops.drawer_service_sub_state)}</span>{" "}
            {serviceSubStateLabel(t, service.sub_state)}
          </p>
        ) : null}
        {service.result ? (
          <p>
            <span className="text-muted-foreground">{t(($) => $.ops.drawer_service_result)}</span>{" "}
            {serviceResultLabel(t, service.result)}
          </p>
        ) : null}
        {service.health && service.health !== "unknown" ? (
          <p>
            <span className="text-muted-foreground">{t(($) => $.ops.drawer_service_health)}</span>{" "}
            {serviceHealthLabel(t, service.health)}
          </p>
        ) : null}
        {!service.result && !service.sub_state && failed ? (
          <p>{t(($) => $.ops.drawer_service_no_detail)}</p>
        ) : null}
        {failed ? <p className="text-muted-foreground">{t(($) => $.ops.drawer_service_journal_hint, { unit })}</p> : null}
        {portCount > 0 ? (
          <p>
            {t(($) => $.ops.drawer_service_ports, { count: portCount })}
            {": "}
            {(service.ports ?? []).map((p) => `${p.port}/${p.protocol}`).join(" · ")}
          </p>
        ) : null}
      </ServiceDetailPanel>
    </details>
  );
}

function ServiceTitle({ title, unit }: { title: string; unit: string }) {
  const short = unit.replace(/\.service$/i, "");
  return (
    <div className="min-w-0">
      <p className="truncate text-label font-medium text-foreground">{title}</p>
      {title !== short ? <p className="truncate font-mono text-caption text-muted-foreground">{unit}</p> : null}
    </div>
  );
}

function ServiceDetailPanel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={className}>{children}</div>;
}

function StatusLine({
  t,
  state,
  portCount,
  failed,
}: {
  t: ReturnType<typeof useBoardsT>["t"];
  state: string;
  portCount: number;
  failed?: boolean;
}) {
  return (
    <span className="text-caption text-muted-foreground">
      <span
        className={cn(
          "font-medium",
          failed && "text-destructive",
          state === "active" && !failed && "text-success",
        )}
      >
        {serviceStateLabel(t, state)}
      </span>
      {portCount > 0 ? (
        <span className="ml-2">· {t(($) => $.ops.drawer_service_ports, { count: portCount })}</span>
      ) : null}
    </span>
  );
}

function serviceStateLabel(t: ReturnType<typeof useBoardsT>["t"], state: string) {
  if (state === "active") return t(($) => $.ops.service_active);
  if (state === "failed") return t(($) => $.ops.service_failed);
  if (state === "inactive") return t(($) => $.ops.service_inactive);
  return state;
}

function serviceHealthLabel(t: ReturnType<typeof useBoardsT>["t"], health: string) {
  if (health === "healthy") return t(($) => $.ops.service_health_healthy);
  if (health === "unhealthy") return t(($) => $.ops.service_health_unhealthy);
  return health;
}

function serviceSubStateLabel(t: ReturnType<typeof useBoardsT>["t"], sub: string) {
  const map: Record<string, () => string> = {
    dead: () => t(($) => $.ops.service_sub_dead),
    failed: () => t(($) => $.ops.service_sub_failed),
    running: () => t(($) => $.ops.service_sub_running),
    exited: () => t(($) => $.ops.service_sub_exited),
  };
  return map[sub]?.() ?? sub;
}

function serviceResultLabel(t: ReturnType<typeof useBoardsT>["t"], result: string) {
  const map: Record<string, () => string> = {
    success: () => t(($) => $.ops.service_result_success),
    "exit-code": () => t(($) => $.ops.service_result_exit_code),
    signal: () => t(($) => $.ops.service_result_signal),
    resources: () => t(($) => $.ops.service_result_resources),
    timeout: () => t(($) => $.ops.service_result_timeout),
  };
  return map[result]?.() ?? result;
}