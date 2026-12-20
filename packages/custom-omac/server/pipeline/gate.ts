import { sha256Hex, verifyEvidenceChain } from "./evidence-chain.ts";
import {
  evidenceRecordSchema,
  gateEvidenceSchema,
  type EvidenceCommand,
  type EvidencePayload,
  type EvidenceRecord,
  type GateCheck,
  type GateEvidence,
  type ImplementationRecord,
  type ReviewRecord,
} from "./schemas.ts";

export const GATE_RULE_IDS = [
  "schema",
  "evidence_chain",
  "required_evidence",
  "independent_review",
  "commands",
  "ci",
  "changed_files",
] as const;

export type GateRuleId = (typeof GATE_RULE_IDS)[number];

export interface CiConclusion {
  status: string;
  url?: string;
}

export interface GateOptions {
  allowlist: string[];
  rules?: Partial<Record<GateRuleId, boolean>>;
  requiredEvidence?: Array<"implementation" | "review">;
  ci?: CiConclusion | null;
  timestamp?: string;
}

export interface GateInput {
  nodeId: string;
  records: readonly unknown[];
  options: GateOptions;
}

export interface GateResult {
  report: GateEvidence;
  passed: boolean;
}

const GREEN_CI_STATUSES = new Set(["success", "green", "passed", "passing", "ok"]);

export function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        if (pattern[index + 2] === "/") {
          source += "(?:.*/)?";
          index += 2;
        } else {
          source += ".*";
          index += 1;
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`${source}$`);
}

export function isSafeRelativePath(filePath: string): boolean {
  if (!filePath || filePath.includes("\0")) return false;
  const normalized = filePath.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return false;
  return !normalized.split("/").some((segment) => segment === "..");
}

export function matchesAllowlist(filePath: string, allowlist: readonly string[]): boolean {
  if (!isSafeRelativePath(filePath)) return false;
  const normalized = filePath.replace(/\\/g, "/");
  return allowlist.some((pattern) => globToRegExp(pattern).test(normalized));
}

/** `stdout_hash` binds the captured command output `tail` (UTF-8 sha256). */
export function verifyCommandOutput(command: Pick<EvidenceCommand, "tail" | "stdout_hash">): boolean {
  return sha256Hex(command.tail) === command.stdout_hash;
}

function latestOfType<T extends EvidenceRecord["type"]>(
  records: readonly EvidenceRecord[],
  type: T,
): Extract<EvidenceRecord, { type: T }> | undefined {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index]!;
    if (record.type === type) return record as Extract<EvidenceRecord, { type: T }>;
  }
  return undefined;
}

function ruleEnabled(options: GateOptions, rule: GateRuleId): boolean {
  return options.rules?.[rule] !== false;
}

function check(id: string, passed: boolean, detail: string): GateCheck {
  return { id, passed, detail };
}

/**
 * Runs the minimal M0 gate rules over an evidence chain for one node and
 * returns a structured `gate` evidence payload (verdict `pass` only when every
 * enabled check passes).
 */
export function runGate(input: GateInput): GateResult {
  const { nodeId, options } = input;
  const checks: GateCheck[] = [];

  // 1. Schema validation of every record.
  const schemaErrors: string[] = [];
  input.records.forEach((raw, index) => {
    const parsed = evidenceRecordSchema.safeParse(raw);
    if (!parsed.success) {
      schemaErrors.push(`record[${index}]: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    }
  });
  if (ruleEnabled(options, "schema")) {
    checks.push(
      check(
        "schema",
        schemaErrors.length === 0,
        schemaErrors.length === 0
          ? "all records match the evidence schema"
          : schemaErrors.join("; "),
      ),
    );
  } else {
    checks.push(check("schema", true, "rule disabled"));
  }

  // Hash-chain integrity.
  const verification = verifyEvidenceChain(input.records);
  if (ruleEnabled(options, "evidence_chain")) {
    checks.push(
      check(
        "evidence_chain",
        verification.valid,
        verification.valid ? "hash chain valid" : verification.errors.join("; "),
      ),
    );
  } else {
    checks.push(check("evidence_chain", true, "rule disabled"));
  }

  const records = verification.records;
  const implementation = latestOfType(records, "implementation") as ImplementationRecord | undefined;
  const review = latestOfType(records, "review") as ReviewRecord | undefined;
  const nodeMatches = (record: EvidenceRecord | undefined): boolean =>
    Boolean(record && record.node_id === nodeId);

  // 6. Required evidence present.
  const required = options.requiredEvidence ?? ["implementation", "review"];
  if (ruleEnabled(options, "required_evidence")) {
    const missing = required.filter((type) => {
      if (type === "implementation") return !implementation || !nodeMatches(implementation);
      return !review || !nodeMatches(review);
    });
    checks.push(
      check(
        "required_evidence",
        missing.length === 0,
        missing.length === 0
          ? `required evidence present: ${required.join(", ")}`
          : `missing required evidence: ${missing.join(", ")}`,
      ),
    );
  } else {
    checks.push(check("required_evidence", true, "rule disabled"));
  }

  // 2. Independent review: reviewer differs from implementation author and approves.
  if (ruleEnabled(options, "independent_review")) {
    if (!implementation || !review) {
      checks.push(check("independent_review", false, "implementation or review evidence missing"));
    } else {
      const independent =
        review.reviewer !== implementation.author && review.reviewer !== review.author;
      const approved = review.verdict === "approve";
      checks.push(
        check(
          "independent_review",
          independent && approved,
          independent && approved
            ? `reviewer ${review.reviewer} approved work by ${implementation.author}`
            : [
                independent
                  ? `reviewer ${review.reviewer} is independent`
                  : `reviewer ${review.reviewer} must differ from author ${implementation.author}`,
                `verdict=${review.verdict}`,
              ].join("; "),
        ),
      );
    }
  } else {
    checks.push(check("independent_review", true, "rule disabled"));
  }

  // 3. Declared commands all exited 0 and stdout_hash is re-verifiable.
  if (ruleEnabled(options, "commands")) {
    if (!implementation) {
      checks.push(check("commands", false, "implementation evidence missing"));
    } else if (implementation.commands.length === 0) {
      checks.push(check("commands", true, "no commands declared"));
    } else {
      const failures = implementation.commands
        .map((command, index) => ({ command, index }))
        .filter(({ command }) => command.exit_code !== 0 || !verifyCommandOutput(command))
        .map(({ command, index }) => {
          const reasons: string[] = [];
          if (command.exit_code !== 0) reasons.push(`exit_code=${command.exit_code}`);
          if (!verifyCommandOutput(command)) reasons.push("stdout_hash mismatch");
          return `commands[${index}] (${command.cmd}): ${reasons.join(", ")}`;
        });
      checks.push(
        check(
          "commands",
          failures.length === 0,
          failures.length === 0
            ? `${implementation.commands.length} command(s) exited 0 with verified stdout_hash`
            : failures.join("; "),
        ),
      );
    }
  } else {
    checks.push(check("commands", true, "rule disabled"));
  }

  // 4. CI conclusion is green when obtainable.
  if (ruleEnabled(options, "ci")) {
    if (!options.ci) {
      checks.push(check("ci", true, "CI conclusion unavailable; rule skipped"));
    } else {
      const green = GREEN_CI_STATUSES.has(options.ci.status.toLowerCase());
      checks.push(
        check(
          "ci",
          green,
          `CI status=${options.ci.status}${options.ci.url ? ` (${options.ci.url})` : ""}`,
        ),
      );
    }
  } else {
    checks.push(check("ci", true, "rule disabled"));
  }

  // 5. changed_files stay inside the path allowlist.
  if (ruleEnabled(options, "changed_files")) {
    if (!implementation) {
      checks.push(check("changed_files", false, "implementation evidence missing"));
    } else if (options.allowlist.length === 0) {
      checks.push(check("changed_files", false, "path allowlist is empty"));
    } else {
      const rejected = implementation.changed_files.filter(
        (file) => !matchesAllowlist(file, options.allowlist),
      );
      checks.push(
        check(
          "changed_files",
          rejected.length === 0,
          rejected.length === 0
            ? `${implementation.changed_files.length} changed file(s) within allowlist`
            : `files outside allowlist: ${rejected.join(", ")}`,
        ),
      );
    }
  } else {
    checks.push(check("changed_files", true, "rule disabled"));
  }

  const evidenceHashes: string[] = [];
  if (implementation) evidenceHashes.push(implementation.hash);
  if (review) evidenceHashes.push(review.hash);

  const report = gateEvidenceSchema.parse({
    type: "gate",
    node_id: nodeId,
    checks,
    verdict: checks.every((item) => item.passed) ? "pass" : "fail",
    evidence_hashes: evidenceHashes,
    timestamp: options.timestamp ?? new Date().toISOString(),
  } satisfies EvidencePayload);

  return { report, passed: report.verdict === "pass" };
}
