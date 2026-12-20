import type { ServerSample as BaseServerSample } from "@multica/core/resources";
import type { useBoardsT } from "../i18n";

export type BoardsTranslate = ReturnType<typeof useBoardsT>["t"];

export type ServerSample = BaseServerSample & {
  cores?: number;
  gpu?: { used: number; total: number; memory_percent: number };
};

export type OpsServerInput = {
  id: string;
  name: string;
  relay: boolean;
  sample: ServerSample;
};

export const OPS_BUSINESS_KEYWORDS = [
  "docker",
  "containerd",
  "nginx",
  "postgresql",
  "redis",
  "multica",
  "vgk",
  "node",
  "pm2",
  "gitea",
  "gitlab",
] as const;

export type OpsSeverity = "bad" | "lost" | "warn" | "ok";
export type OpsResourceLevel = "" | "warn" | "bad";

const TH = {
  cpu: { warn: 80, bad: 90 },
  mem: { warn: 80, bad: 90 },
  disk: { warn: 80, bad: 90 },
} as const;

export const SEVERITY_RANK: Record<OpsSeverity, number> = {
  bad: 0,
  lost: 1,
  warn: 2,
  ok: 3,
};

const REASONS: Record<string, string> = {
  connection_failed: "connection_failed",
  relay_offline: "relay_offline",
  host_untrusted: "host_untrusted",
  host_key_confirmation_required: "host_key_confirmation_required",
  connection_refused: "connection_refused",
  credential_key_unavailable: "credential_key_unavailable",
  timeout: "timeout",
  host_key_mismatch: "host_key_mismatch",
  auth_failed: "auth_failed",
  unreachable: "unreachable",
};

export function sampleReasonCode(reason: string | null | undefined): string {
  if (!reason) return "";
  const key = reason.trim().toLowerCase();
  return REASONS[key] ?? reason;
}

export function isPseudoMount(mount: string): boolean {
  return (
    mount.startsWith("/dev") ||
    mount.startsWith("/run") ||
    mount.startsWith("/sys") ||
    mount.startsWith("/proc") ||
    mount.startsWith("/snap") ||
    mount.includes("/docker/") ||
    mount.includes("/containerd/") ||
    mount.includes("/overlay")
  );
}

export function realMounts(storage: ServerSample["storage"]) {
  return (storage ?? []).filter((s) => !isPseudoMount(s.mount));
}

export function isBusinessService(name: string): boolean {
  const lower = name.toLowerCase();
  return OPS_BUSINESS_KEYWORDS.some((k) => lower.includes(k));
}

export function usagePercent(used?: number, total?: number): number | null {
  if (used == null || total == null || total <= 0) return null;
  return Math.round((used / total) * 100);
}

export function resourceLevel(pct: number | null, th: { warn: number; bad: number }): OpsResourceLevel {
  if (pct == null) return "";
  if (pct > th.bad) return "bad";
  if (pct > th.warn) return "warn";
  return "";
}

export function bytesToGbLabel(bytes: number): string {
  return `${Math.round(bytes / 1024 ** 3)}G`;
}

export function minutesAgoLabel(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const m = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 60_000));
  if (m < 1) return "just_now";
  return String(m);
}

export function diskMountLabel(mount: string): string {
  return mount === "/" ? "root" : mount;
}

export type OpsDiskRow = {
  mount: string;
  labelKey: "root" | "mount";
  pct: number | null;
  totalLabel: string;
  lv: OpsResourceLevel;
};

export type OpsAlertRow = {
  severity: OpsResourceLevel | "lost" | "bad";
  what: string;
  why: string;
};

export type AssessedOpsServer = OpsServerInput & {
  usable: boolean;
  stale: boolean;
  mounts: ServerSample["storage"];
  memPct: number | null;
  cpuLv: OpsResourceLevel;
  memLv: OpsResourceLevel;
  disks: OpsDiskRow[];
  worstDisk: OpsDiskRow | null;
  bizFailed: { name: string }[];
  sysFailed: { name: string }[];
  severity: OpsSeverity;
  staleForKey: string | null;
};

export function assessOpsServer(server: OpsServerInput, nowMs: number): AssessedOpsServer {
  const sp = server.sample;
  const usable = sp.status === "available" || sp.status === "partial";
  const stale = sp.status === "stale";
  const mounts = realMounts(sp.storage);
  const memPct = sp.memory ? usagePercent(sp.memory.used_bytes, sp.memory.total_bytes) : null;
  const cpuLv = resourceLevel(sp.cpu_percent ?? null, TH.cpu);
  const memLv = resourceLevel(memPct, TH.mem);
  const disks: OpsDiskRow[] = mounts.map((m) => {
    const pct = usagePercent(m.used_bytes, m.total_bytes);
    return {
      mount: m.mount,
      labelKey: m.mount === "/" ? "root" : "mount",
      pct,
      totalLabel: bytesToGbLabel(m.total_bytes),
      lv: resourceLevel(pct, TH.disk),
    };
  });
  const worstDisk =
    disks.length === 0
      ? null
      : disks.reduce((a, d) => ((a.pct ?? -1) >= (d.pct ?? -1) ? a : d), disks[0]!);
  const failedSvc = (sp.services ?? []).filter((s) => s.state === "failed");
  const bizFailed = failedSvc.filter((x) => isBusinessService(x.name));
  const sysFailed = failedSvc.filter((x) => !isBusinessService(x.name));
  const resLv: OpsResourceLevel = [cpuLv, memLv, worstDisk?.lv].includes("bad")
    ? "bad"
    : [cpuLv, memLv, worstDisk?.lv].includes("warn")
      ? "warn"
      : "";
  let severity: OpsSeverity = "ok";
  if (!usable && !stale) severity = "bad";
  else if (bizFailed.length) severity = "bad";
  else if (stale) severity = "lost";
  else if (resLv === "bad" || resLv === "warn") severity = resLv === "bad" ? "bad" : "warn";
  else if (sp.gpu && sp.gpu.memory_percent > 90) severity = "warn";

  const staleForKey = stale ? minutesAgoLabel(sp.last_success_at, nowMs) : null;

  return {
    ...server,
    usable,
    stale,
    mounts,
    memPct,
    cpuLv,
    memLv,
    disks,
    worstDisk,
    bizFailed,
    sysFailed,
    severity,
    staleForKey,
  };
}

export function opsAlerts(server: AssessedOpsServer): OpsAlertRow[] {
  const sp = server.sample;
  const out: OpsAlertRow[] = [];
  if (!server.usable && !server.stale) {
    out.push({
      severity: "bad",
      what: "sample_failed",
      why: sampleReasonCode(sp.reason),
    });
  }
  if (server.stale) {
    out.push({
      severity: "lost",
      what: "stale",
      why: sampleReasonCode(sp.reason),
    });
  }
  for (const x of server.bizFailed) {
    out.push({ severity: "bad", what: "biz_failed", why: x.name });
  }
  if (server.cpuLv) {
    out.push({
      severity: server.cpuLv,
      what: "cpu",
      why: String(Math.round(sp.cpu_percent ?? 0)),
    });
  }
  if (server.memLv) {
    out.push({ severity: server.memLv, what: "memory", why: String(server.memPct ?? 0) });
  }
  for (const d of server.disks) {
    if (d.lv) {
      out.push({
        severity: d.lv,
        what: "disk",
        why: `${d.mount === "/" ? "/" : d.mount}:${d.pct}:${d.totalLabel}`,
      });
    }
  }
  if (sp.gpu && sp.gpu.memory_percent > 90) {
    out.push({
      severity: "warn",
      what: "gpu",
      why: `${sp.gpu.memory_percent}:${sp.gpu.used}:${sp.gpu.total}`,
    });
  }
  return out;
}

export type OpsAlertGroup = {
  server: AssessedOpsServer;
  items: OpsAlertRow[];
};

export function buildAlertGroups(assessed: AssessedOpsServer[]): OpsAlertGroup[] {
  return assessed
    .map((server) => ({ server, items: opsAlerts(server) }))
    .filter((row) => row.items.length > 0)
  .sort(
    (a, b) =>
      SEVERITY_RANK[a.server.severity] - SEVERITY_RANK[b.server.severity] ||
      a.server.name.localeCompare(b.server.name),
  );
}

export function sortAssessedServers(assessed: AssessedOpsServer[]): AssessedOpsServer[] {
  return assessed.slice().sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.name.localeCompare(b.name),
  );
}

export type OpsFleetSummary = {
  total: number;
  reachable: number;
  stale: number;
  unreachable: number;
  attentionHosts: number;
  peakCpu: { pct: number; name: string } | null;
  peakMem: { pct: number; name: string } | null;
  peakDisk: { pct: number; name: string; mount: string } | null;
};

export function summarizeOpsFleet(assessed: AssessedOpsServer[]): OpsFleetSummary {
  let reachable = 0;
  let stale = 0;
  let unreachable = 0;
  let attentionHosts = 0;
  let peakCpu: OpsFleetSummary["peakCpu"] = null;
  let peakMem: OpsFleetSummary["peakMem"] = null;
  let peakDisk: OpsFleetSummary["peakDisk"] = null;

  for (const a of assessed) {
    if (a.usable) reachable += 1;
    else if (a.stale) stale += 1;
    else unreachable += 1;
    if (a.severity === "bad" || a.severity === "lost" || a.severity === "warn") attentionHosts += 1;

    const cpu = a.sample.cpu_percent;
    if (cpu != null && (!peakCpu || cpu > peakCpu.pct)) peakCpu = { pct: Math.round(cpu), name: a.name };
    if (a.memPct != null && (!peakMem || a.memPct > peakMem.pct)) peakMem = { pct: a.memPct, name: a.name };
    for (const d of a.disks) {
      if (d.pct != null && (!peakDisk || d.pct > peakDisk.pct)) {
        peakDisk = { pct: d.pct, name: a.name, mount: d.mount };
      }
    }
  }

  return {
    total: assessed.length,
    reachable,
    stale,
    unreachable,
    attentionHosts,
    peakCpu,
    peakMem,
    peakDisk,
  };
}

export type OpsPortRow = {
  key: string;
  port: number;
  protocol: string;
  address: string;
  owners: string[];
};

/** One logical listener: same port + protocol, possibly on multiple addresses (ss lists each socket). */
export type OpsPortGroup = {
  key: string;
  port: number;
  protocol: string;
  addresses: string[];
  owners: string[];
};

export function portBindingMatches(
  row: { port: number; protocol: string; address?: string },
  sp: { port: number; protocol: string; address?: string },
): boolean {
  if (sp.port !== row.port || sp.protocol.toLowerCase() !== row.protocol.toLowerCase()) return false;
  const a = row.address || "*";
  const b = sp.address || "*";
  return a === b || a === "*" || b === "*";
}

/** Prefer Multica / business units over generic nginx when systemd declares Listen* on the unit. */
export function rankPortOwner(unit: string): number {
  const lower = unit.toLowerCase();
  if (lower.includes("multica")) return 100;
  if (lower.includes("vgk")) return 90;
  if (isBusinessService(unit)) {
    if (lower.startsWith("nginx") || lower === "nginx.service") return 20;
    if (lower.includes("postgresql") || lower.includes("redis")) return 30;
    return 70;
  }
  return 0;
}

export function sortedPortOwnersForRow(sample: ServerSample, row: OpsPortRow): string[] {
  const services = sample.services ?? [];
  const units = new Set<string>();
  for (const svc of services) {
    if ((svc.ports ?? []).some((sp) => portBindingMatches(row, sp))) {
      units.add(svc.name);
    }
  }
  for (const u of row.owners) units.add(u);
  return [...units].sort((a, b) => rankPortOwner(b) - rankPortOwner(a));
}

export function listSamplePortRows(sample: ServerSample): OpsPortRow[] {
  const ports = sample.ports ?? [];
  const services = sample.services ?? [];
  const rows = new Map<string, OpsPortRow>();
  for (const p of ports) {
    const address = p.address || "*";
    const key = `${address}|${p.port}|${p.protocol}`;
    if (rows.has(key)) continue;
    const row = { port: p.port, protocol: p.protocol, address };
    const owners = services
      .filter((svc) => (svc.ports ?? []).some((sp) => portBindingMatches(row, sp)))
      .map((svc) => svc.name);
    rows.set(key, { key, port: p.port, protocol: p.protocol, address, owners });
  }
  return [...rows.values()].sort(
    (a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol) || a.address.localeCompare(b.address),
  );
}

export function groupSamplePortRows(sample: ServerSample): OpsPortGroup[] {
  const map = new Map<string, OpsPortGroup>();
  for (const row of listSamplePortRows(sample)) {
    const key = `${row.port}|${row.protocol}`;
    const known = map.get(key);
    if (!known) {
      map.set(key, {
        key,
        port: row.port,
        protocol: row.protocol,
        addresses: [row.address],
        owners: [...row.owners],
      });
      continue;
    }
    if (!known.addresses.includes(row.address)) known.addresses.push(row.address);
    for (const owner of row.owners) {
      if (!known.owners.includes(owner)) known.owners.push(owner);
    }
  }
  for (const group of map.values()) {
    group.addresses.sort((a, b) => listenAddressSortKey(a).localeCompare(listenAddressSortKey(b)));
  }
  return [...map.values()].sort(
    (a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol),
  );
}

function listenAddressSortKey(address: string): string {
  if (address === "0.0.0.0") return "0";
  if (address === "*" || address === "") return "1";
  if (address === "::") return "2";
  if (address.startsWith("127.")) return "3";
  return `9${address}`;
}

export function formatListenAddressLabel(address: string): string {
  const a = address || "*";
  if (a === "*" || a === "0.0.0.0") return "0.0.0.0";
  if (a === "::" || a === "[::]") return "::";
  return a;
}

/** Classify who can connect (not which port — the port is the first column). */
export function listenScopeKind(addresses: string[]): "all_dual" | "all_ipv4" | "all_ipv6" | "localhost" | "mixed" | "hosts" {
  const normalized = addresses.map((a) => formatListenAddressLabel(a));
  const all4 = normalized.some((a) => a === "0.0.0.0" || a === "*");
  const all6 = normalized.some((a) => a === "::");
  const onlyLocal =
    normalized.length > 0 && normalized.every((a) => a === "127.0.0.1" || a.startsWith("127."));
  const anyLocal = normalized.some((a) => a === "127.0.0.1" || a.startsWith("127."));
  const hosts = normalized.filter(
    (a) => a !== "0.0.0.0" && a !== "*" && a !== "::" && a !== "127.0.0.1" && !a.startsWith("127."),
  );

  if (all4 && all6) return "all_dual";
  if (onlyLocal) return "localhost";
  if (all4 && !all6 && hosts.length === 0 && !anyLocal) return "all_ipv4";
  if (all6 && !all4 && hosts.length === 0 && !anyLocal) return "all_ipv6";
  if (hosts.length === 1 && !all4 && !all6 && !anyLocal) return "hosts";
  if (anyLocal && (all4 || all6 || hosts.length)) return "mixed";
  if (hosts.length) return "hosts";
  return "hosts";
}

export function listenScopeAddressList(addresses: string[]): string {
  return addresses.map((a) => formatListenAddressLabel(a)).join(" · ");
}

export function sortedPortOwnersForGroup(sample: ServerSample, group: OpsPortGroup): string[] {
  const units = new Set<string>();
  for (const address of group.addresses) {
    for (const svc of sample.services ?? []) {
      if ((svc.ports ?? []).some((sp) => portBindingMatches({ port: group.port, protocol: group.protocol, address }, sp))) {
        units.add(svc.name);
      }
    }
  }
  for (const owner of group.owners) units.add(owner);
  return [...units].sort((a, b) => rankPortOwner(b) - rankPortOwner(a));
}

export function opsBusinessPortGroups(sample: ServerSample, groups: OpsPortGroup[]): OpsPortGroup[] {
  return groups.filter((group) =>
    (sample.services ?? []).some(
      (svc) =>
        isBusinessService(svc.name) &&
        (svc.ports ?? []).some((sp) =>
          sp.port === group.port &&
          sp.protocol.toLowerCase() === group.protocol.toLowerCase() &&
          group.addresses.some((address) => portBindingMatches({ port: group.port, protocol: group.protocol, address }, sp)),
        ),
    ),
  );
}

export type OpsTriageKind = "cpu" | "memory" | "disk" | "service" | "connect" | "stale";

export type OpsTriageHint = {
  kind: OpsTriageKind;
  priority: number;
};

export function opsTriageHints(server: AssessedOpsServer): OpsTriageHint[] {
  const hints: OpsTriageHint[] = [];
  const sp = server.sample;
  if (!server.usable && !server.stale) hints.push({ kind: "connect", priority: 0 });
  if (server.stale) hints.push({ kind: "stale", priority: 1 });
  if (server.cpuLv === "bad") hints.push({ kind: "cpu", priority: 2 });
  else if (server.cpuLv === "warn") hints.push({ kind: "cpu", priority: 4 });
  if (server.memLv === "bad" || server.memLv === "warn") hints.push({ kind: "memory", priority: 3 });
  const hotDisk = server.disks.find((d) => d.lv === "bad" || d.lv === "warn");
  if (hotDisk) hints.push({ kind: "disk", priority: hotDisk.lv === "bad" ? 2 : 5 });
  if (server.bizFailed.length) hints.push({ kind: "service", priority: 1 });
  if (sp.load_average && sp.load_average.one > 0 && (server.cpuLv || server.memLv)) {
    if (!hints.some((h) => h.kind === "cpu")) hints.push({ kind: "cpu", priority: 5 });
  }
  return hints.sort((a, b) => a.priority - b.priority);
}

/** Human-readable label for a systemd unit (still show full unit on drill-down). */
export function isGenericInfraUnit(unit: string): boolean {
  const lower = unit.toLowerCase();
  return (
    lower === "nginx.service" ||
    lower.startsWith("nginx@") ||
    lower.startsWith("apache2") ||
    lower.startsWith("caddy")
  );
}

/** Business units on the host (for context when the listener is generic nginx, etc.). */
export function sampleBusinessContextTitles(
  sample: ServerSample,
  t: BoardsTranslate,
  limit = 4,
): string[] {
  const titles: string[] = [];
  for (const svc of sample.services ?? []) {
    if (!isBusinessService(svc.name) || isGenericInfraUnit(svc.name)) continue;
    titles.push(systemdUnitLabels(svc.name, t).title);
    if (titles.length >= limit) break;
  }
  return titles;
}

export function portOwnerHeadline(unit: string, t: BoardsTranslate): string | null {
  const lower = unit.toLowerCase();
  if (lower.includes("multica-relay")) return t(($) => $.ops.port_owner_relay);
  if (lower.includes("multica")) return t(($) => $.ops.port_owner_multica);
  if (lower.includes("postgresql")) return t(($) => $.ops.port_owner_postgresql);
  if (lower.includes("redis")) return t(($) => $.ops.port_owner_redis);
  if (lower === "nginx.service" || lower === "nginx") return null;
  return null;
}

export function systemdUnitLabels(
  unit: string,
  t: BoardsTranslate,
): { title: string; unit: string } {
  const unitFull = unit.endsWith(".service") ? unit : `${unit}.service`;
  const base = unitFull.replace(/\.service$/i, "");
  const at = base.indexOf("@");
  if (at > 0) {
    const instance = base.slice(at + 1);
    const name = base.slice(0, at);
    return {
      title: t(($) => $.ops.unit_instance, { name, instance }),
      unit: unitFull,
    };
  }
  return { title: base, unit: unitFull };
}

export function opsBusinessPortRows(sample: ServerSample, rows: OpsPortRow[]): OpsPortRow[] {
  return rows.filter((row) =>
    (sample.services ?? []).some(
      (svc) =>
        isBusinessService(svc.name) &&
        (svc.ports ?? []).some(
          (sp) =>
            sp.port === row.port &&
            sp.protocol === row.protocol &&
            (sp.address || "*") === row.address,
        ),
    ),
  );
}

export function opsPostureCounts(assessed: AssessedOpsServer[]) {
  let bad = 0;
  let lost = 0;
  let warn = 0;
  for (const a of assessed) {
    if (a.severity === "bad") bad += 1;
    else if (a.severity === "lost") lost += 1;
    else if (a.severity === "warn") warn += 1;
  }
  return { total: assessed.length, bad, lost, warn, ok: assessed.length - bad - lost - warn };
}