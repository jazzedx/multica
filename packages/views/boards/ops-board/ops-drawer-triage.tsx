"use client";

import { ListChecks } from "@multica/ui/icons";
import { useBoardsT } from "../i18n";
import type { AssessedOpsServer, OpsTriageHint } from "./ops-board-model";
import { opsAlerts, opsTriageHints } from "./ops-board-model";
import { OpsDrawerSection } from "./ops-drawer-section";

export function OpsDrawerTriage({ server }: { server: AssessedOpsServer }) {
  const { t } = useBoardsT();
  const kinds = opsTriageHints(server);
  const alerts = opsAlerts(server);
  if (kinds.length === 0 && alerts.length === 0) return null;

  const lines = kinds.map((h) => ({ kind: h.kind, text: triageLine(t, server, h) }));

  return (
    <OpsDrawerSection title={t(($) => $.ops.drawer_triage_title)} icon={<ListChecks className="size-3.5" />}>
      <ol className="list-decimal space-y-2 pl-4 text-caption leading-5 text-muted-foreground">
        {lines.map((line, index) => (
          <li key={`${line.kind}-${index}`} className="text-foreground">
            {line.text}
          </li>
        ))}
      </ol>
      <p className="mt-3 border-t border-border pt-2 text-caption text-muted-foreground">
        {t(($) => $.ops.drawer_triage_limit)}
      </p>
    </OpsDrawerSection>
  );
}

function triageLine(
  t: ReturnType<typeof useBoardsT>["t"],
  server: AssessedOpsServer,
  hint: OpsTriageHint,
): string {
  const sp = server.sample;
  switch (hint.kind) {
    case "cpu":
      return t(($) => $.ops.triage_cpu, {
        pct: String(sp.cpu_percent != null ? Math.round(sp.cpu_percent) : "—"),
        load: sp.load_average ? String(sp.load_average.one) : "—",
      });
    case "memory":
      return t(($) => $.ops.triage_memory, { pct: String(server.memPct ?? "—") });
    case "disk": {
      const d = server.disks.find((x) => x.lv) ?? server.worstDisk;
      const mount = d?.mount === "/" ? t(($) => $.ops.root_disk) : (d?.mount ?? "");
      return t(($) => $.ops.triage_disk, { mount, pct: String(d?.pct ?? "—") });
    }
    case "service":
      return t(($) => $.ops.triage_service, {
        names: server.bizFailed.map((s) => s.name.replace(/\.service$/i, "")).join("、"),
      });
    case "connect":
      return t(($) => $.ops.triage_connect);
    case "stale":
      return t(($) => $.ops.triage_stale);
    default:
      return "";
  }
}