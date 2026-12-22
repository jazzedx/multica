import type { EvidenceDetail, EvidenceType, Tone } from "./model";
import { formatRelative, gateCheckDetailText, gateCheckLabel, shortHash } from "./model";

export type EvidenceVerdict = "pass" | "fail" | "pending";
export type EvidenceWindow = "all" | "24h" | "7d" | "30d";

export interface EvidenceFilters {
  keyword: string;
  type: EvidenceType | "all";
  verdict: EvidenceVerdict | "all";
  run: string;
  window: EvidenceWindow;
}

const VERDICT_TONE: Record<EvidenceVerdict, Tone> = {
  pass: "green",
  fail: "red",
  pending: "amber",
};

/**
 * Evidence records carry a payload-specific verdict (`approve`, `pass`,
 * `merged`) rather than a single normalized verdict. A broken hash chain
 * always outranks the payload verdict.
 */
export function evidenceVerdict(item: EvidenceDetail): EvidenceVerdict {
  if (!item.chain_ok) return "fail";
  if (item.verdict === "reject" || item.verdict === "fail") return "fail";
  if (item.verdict === "approve" || item.verdict === "pass" || item.verdict === "merged") {
    return "pass";
  }
  return "pending";
}

export function evidenceVerdictTone(item: EvidenceDetail): Tone {
  return VERDICT_TONE[evidenceVerdict(item)];
}

export function evidenceVerdictLabel(item: EvidenceDetail): string {
  const verdict = evidenceVerdict(item);
  if (verdict === "pass") return "通过";
  if (verdict === "fail") return "未通过";
  return "待校验";
}

export function evidenceCounts(items: readonly EvidenceDetail[]): {
  total: number;
  pass: number;
  fail: number;
  pending: number;
  verified: number;
  passRate: number | null;
} {
  let pass = 0;
  let fail = 0;
  let pending = 0;
  let verified = 0;
  for (const item of items) {
    if (item.chain_ok) verified += 1;
    const verdict = evidenceVerdict(item);
    if (verdict === "pass") pass += 1;
    else if (verdict === "fail") fail += 1;
    else pending += 1;
  }
  return {
    total: items.length,
    pass,
    fail,
    pending,
    verified,
    passRate: items.length > 0 ? Math.round((verified / items.length) * 100) : null,
  };
}

export function evidenceRunIds(items: readonly EvidenceDetail[]): string[] {
  return [...new Set(items.map((item) => item.run_id).filter(Boolean))].sort();
}

const WINDOW_SECONDS: Record<Exclude<EvidenceWindow, "all">, number> = {
  "24h": 24 * 3600,
  "7d": 7 * 86400,
  "30d": 30 * 86400,
};

export function filterEvidence(
  items: readonly EvidenceDetail[],
  filters: EvidenceFilters,
  now: number = Date.now(),
): EvidenceDetail[] {
  const keyword = filters.keyword.trim().toLowerCase();
  const windowSeconds = filters.window === "all" ? null : WINDOW_SECONDS[filters.window];
  return items.filter((item) => {
    if (filters.type !== "all" && item.type !== filters.type) return false;
    if (filters.verdict !== "all" && evidenceVerdict(item) !== filters.verdict) return false;
    if (filters.run !== "all" && item.run_id !== filters.run) return false;
    if (windowSeconds !== null) {
      const created = Date.parse(item.created_at);
      if (!Number.isFinite(created) || now - created > windowSeconds * 1000) return false;
    }
    if (keyword) {
      const haystack = [
        item.id,
        item.path,
        item.node_id,
        item.node_identifier,
        item.run_id,
        item.hash,
        item.prev_hash,
        item.summary,
        item.type_label,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });
}

export interface EvidenceChainLinks {
  prev: string | null;
  current: string;
  next: string | null;
  prevHash: string;
  nextHash: string | null;
}

/** Neighbours are ordered by append sequence within the same node chain. */
export function evidenceChainLinks(
  items: readonly EvidenceDetail[],
  item: EvidenceDetail,
): EvidenceChainLinks {
  const siblings = items
    .filter((candidate) => candidate.node_id === item.node_id && candidate.run_id === item.run_id)
    .sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id));
  const index = siblings.findIndex((candidate) => candidate.id === item.id);
  const prev = index > 0 ? siblings[index - 1] : undefined;
  const next = index >= 0 && index < siblings.length - 1 ? siblings[index + 1] : undefined;
  return {
    prev: prev ? prev.id : null,
    current: item.id,
    next: next ? next.id : null,
    prevHash: item.prev_hash,
    nextHash: next ? next.hash : null,
  };
}

export function evidencePayloadExcerpt(item: EvidenceDetail, maxLength = 1800): string {
  const text = JSON.stringify(item.payload, null, 2);
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}\n…（已截取前 ${maxLength} 字符，完整内容请下载原始文件）`;
}

export function evidenceChainFingerprint(items: readonly EvidenceDetail[]): {
  firstPrev: string;
  lastHash: string;
} {
  const withHash = [...items].filter((item) => item.hash);
  if (withHash.length === 0) return { firstPrev: "", lastHash: "" };
  const first = withHash[0];
  const last = withHash[withHash.length - 1];
  return {
    firstPrev: shortHash(first?.prev_hash ?? "", 12),
    lastHash: shortHash(last?.hash ?? "", 12),
  };
}

export function evidenceAgeLabel(item: EvidenceDetail): string {
  return formatRelative(item.created_at);
}

export interface EvidenceVerificationItem {
  label: string;
  ok: boolean | null;
  detail: string;
}

/** Item-by-item verification derived from the stored payload and chain state. */
export function evidenceVerificationItems(item: EvidenceDetail): EvidenceVerificationItem[] {
  const payload = item.payload;
  const items: EvidenceVerificationItem[] = [
    {
      label: "哈希链 (prev_hash → hash)",
      ok: item.chain_ok,
      detail: item.chain_ok ? "prev_hash 与记录 hash 校验一致" : item.chain_error ?? "哈希校验失败",
    },
  ];
  if (item.type === "gate" || Array.isArray(payload.checks)) {
    const checks = Array.isArray(payload.checks) ? payload.checks : [];
    for (const check of checks) {
      if (!check || typeof check !== "object") continue;
      const record = check as Record<string, unknown>;
      const id = typeof record.id === "string" ? record.id : "check";
      const passed = record.passed === true;
      items.push({
        label: gateCheckLabel(id),
        ok: passed,
        detail: gateCheckDetailText(id, passed, typeof record.detail === "string" ? record.detail : ""),
      });
    }
  } else if (item.type === "review") {
    const approve = payload.verdict === "approve";
    const findings = Array.isArray(payload.findings) ? payload.findings.length : 0;
    items.push({
      label: "独立评审结论",
      ok: approve,
      detail: `${typeof payload.reviewer === "string" ? payload.reviewer : "评审人"} · verdict=${String(payload.verdict ?? "—")} · ${findings} 条发现`,
    });
  } else if (item.type === "implementation") {
    const commit = typeof payload.commit === "string" ? payload.commit : "";
    const changed = Array.isArray(payload.changed_files) ? payload.changed_files.length : 0;
    const commands = Array.isArray(payload.commands) ? payload.commands : [];
    const allExitZero =
      commands.length > 0 &&
      commands.every((command) => command && typeof command === "object" && (command as Record<string, unknown>).exit_code === 0);
    items.push({
      label: "提交与变更文件",
      ok: Boolean(commit),
      detail: `commit ${shortHash(commit)} · ${changed} 个变更文件`,
    });
    items.push({
      label: "自测命令",
      ok: commands.length === 0 ? null : allExitZero,
      detail:
        commands.length > 0
          ? commands
              .map((command) => {
                const record = (command ?? {}) as Record<string, unknown>;
                return `${String(record.cmd ?? "")} → exit ${String(record.exit_code ?? "—")}`;
              })
              .join("；")
          : "未声明自测命令",
    });
  } else {
    const commit = typeof payload.commit === "string" ? payload.commit : "";
    items.push({
      label: "合并提交",
      ok: Boolean(commit),
      detail: `${shortHash(commit)} → ${String(payload.target_branch ?? "—")}`,
    });
  }
  return items;
}
