import type { ConsoleNode, EvidenceDetail, EvidenceType, GateFinding, Tone } from "./model";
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

export interface EvidenceCommandView {
  cmd: string;
  exit_code: number | null;
  stdout_hash: string;
  tail: string;
  exit_ok: boolean | null;
}

export interface EvidenceImplementationView {
  author: string;
  commit: string;
  changed_files: string[];
  commands: EvidenceCommandView[];
  contract_refs: string[];
  reproduce_command: string;
}

/** Structured view of an implementation evidence payload for readable rendering. */
export function evidenceImplementationView(item: EvidenceDetail): EvidenceImplementationView | null {
  if (item.type !== "implementation") return null;
  const payload = item.payload;
  const commands: EvidenceCommandView[] = Array.isArray(payload.commands)
    ? payload.commands
        .filter(isRecord)
        .map((command) => {
          const exitCode = typeof command.exit_code === "number" ? command.exit_code : null;
          return {
            cmd: typeof command.cmd === "string" ? command.cmd : "",
            exit_code: exitCode,
            stdout_hash: typeof command.stdout_hash === "string" ? command.stdout_hash : "",
            tail: typeof command.tail === "string" ? command.tail : "",
            exit_ok: exitCode === null ? null : exitCode === 0,
          };
        })
    : [];
  return {
    author: typeof payload.author === "string" ? payload.author : "",
    commit: typeof payload.commit === "string" ? payload.commit : "",
    changed_files: stringList(payload.changed_files),
    commands,
    contract_refs: stringList(payload.contract_refs),
    reproduce_command: commands
      .map((command) => command.cmd)
      .filter(Boolean)
      .join(" && "),
  };
}

export interface EvidenceGateCheckView {
  id: string;
  passed: boolean;
  detail: string;
  hint: string | null;
}

/** Actionable repair hint for a failed gate check. */
export function gateCheckFixHint(checkId: string, backStatusKey?: string | null): string {
  switch (checkId) {
    case "schema":
      return "按证据 schema 修正缺失或非法字段后重新提交证据。";
    case "evidence_chain":
      return "证据只追加且 prev_hash 必须等于上一条 hash；不得改写既有记录，追加新记录重试。";
    case "required_evidence":
      return "补齐 required_evidence 声明的证据类型（实现证据与独立评审）。";
    case "independent_review":
      return "确保 reviewer != author 且 verdict = approve，重新触发独立评审。";
    case "commands":
      return "修复失败命令（exit_code 非 0）后重新执行，并在实现证据中记录 cmd、exit_code、stdout_hash、tail。";
    case "ci":
      return "确认 CI 通过后重新触发门禁。";
    case "changed_files":
      return "将变更文件收敛到 .pipeline/config.yaml 声明的允许路径白名单内。";
    case "dependency":
      return "检查依赖安装状态后重试。";
    default:
      return backStatusKey
        ? `查看门禁逐项详情，修复后回流 ${backStatusKey} 重新提交。`
        : "查看门禁逐项详情，修复后重新提交证据并重跑门禁。";
  }
}

/** Per-check results for a gate evidence payload, including failure hints. */
export function evidenceGateChecks(item: EvidenceDetail, backStatusKey?: string | null): EvidenceGateCheckView[] {
  if (item.type !== "gate") return [];
  const checks = Array.isArray(item.payload.checks) ? item.payload.checks : [];
  return checks.filter(isRecord).map((check) => {
    const id = typeof check.id === "string" ? check.id : "";
    const passed = check.passed === true;
    return {
      id,
      passed,
      detail: typeof check.detail === "string" ? check.detail : "",
      hint: passed ? null : gateCheckFixHint(id, backStatusKey),
    };
  });
}

export interface EvidenceReviewView {
  reviewer: string;
  author: string;
  verdict: string;
  findings: GateFinding[];
  findings_gap: boolean;
  status_label: string;
}

/** Findings list for a review payload; missing findings schema is surfaced, never fabricated. */
export function evidenceReviewFindings(item: EvidenceDetail): EvidenceReviewView | null {
  if (item.type !== "review") return null;
  const payload = item.payload;
  const rawFindings = payload.findings;
  const findings_gap = !Array.isArray(rawFindings);
  const findings: GateFinding[] = Array.isArray(rawFindings)
    ? rawFindings.filter(isRecord).map((finding) => ({
        id: typeof finding.id === "string" ? finding.id : undefined,
        severity: typeof finding.severity === "string" ? finding.severity : "info",
        message: typeof finding.message === "string" ? finding.message : "",
        file: typeof finding.file === "string" ? finding.file : undefined,
        line: typeof finding.line === "number" ? finding.line : undefined,
      }))
    : [];
  const verdict = typeof payload.verdict === "string" ? payload.verdict : "";
  return {
    reviewer: typeof payload.reviewer === "string" ? payload.reviewer : "",
    author: typeof payload.author === "string" ? payload.author : "",
    verdict,
    findings,
    findings_gap,
    status_label: verdict === "approve" ? "已处理 · 评审通过" : "待处理 · 要求修改",
  };
}

export interface EvidenceNodeGroup {
  key: string;
  run_id: string;
  node_id: string;
  node_identifier: string;
  station_key: string;
  station_name: string;
  items: EvidenceDetail[];
}

/** Groups evidence by station node within its run, ordered by append sequence. */
export function groupEvidenceByNode(
  items: readonly EvidenceDetail[],
  nodes: readonly ConsoleNode[] = [],
): EvidenceNodeGroup[] {
  const byKey = new Map<string, EvidenceDetail[]>();
  for (const item of items) {
    const key = `${item.run_id}::${item.node_id}`;
    const list = byKey.get(key);
    if (list) list.push(item);
    else byKey.set(key, [item]);
  }
  const groups: EvidenceNodeGroup[] = [];
  for (const [key, list] of byKey) {
    const first = list[0];
    if (!first) continue;
    const node = nodes.find((candidate) => candidate.id === first.node_id);
    groups.push({
      key,
      run_id: first.run_id,
      node_id: first.node_id,
      node_identifier: node?.identifier || first.node_identifier || shortHash(first.node_id, 8),
      station_key: node?.station_key ?? "",
      station_name: node?.station_name ?? "",
      items: [...list].sort((a, b) => a.seq - b.seq || a.created_at.localeCompare(b.created_at)),
    });
  }
  return groups.sort((a, b) => {
    const aLatest = a.items[a.items.length - 1]?.created_at ?? "";
    const bLatest = b.items[b.items.length - 1]?.created_at ?? "";
    return bLatest.localeCompare(aLatest) || a.key.localeCompare(b.key);
  });
}
