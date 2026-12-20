import { describe, expect, it } from "vitest";
import { appendToChain, sha256Hex } from "./evidence-chain.ts";
import { matchesAllowlist, runGate, verifyCommandOutput } from "./gate.ts";
import type { EvidencePayload, EvidenceRecord } from "./schemas.ts";
import { readFixture } from "./test-support.ts";

const ALLOWLIST = ["packages/**", "docs/**", "scripts/**"];

async function chainRecords(
  implementationOverride: Partial<EvidencePayload> = {},
  reviewOverride: Partial<EvidencePayload> = {},
): Promise<EvidenceRecord[]> {
  const implementation = {
    ...((await readFixture("implementation")) as EvidencePayload),
    ...implementationOverride,
  } as EvidencePayload;
  const review = {
    ...((await readFixture("review")) as EvidencePayload),
    ...reviewOverride,
  } as EvidencePayload;
  const first = appendToChain([], implementation);
  const second = appendToChain([first], review);
  return [first, second];
}

describe("GateEngine", () => {
  it("passes with valid implementation, independent approval, green CI and allowlisted files", async () => {
    const records = await chainRecords();
    const result = runGate({
      nodeId: "node-demo-1",
      records,
      options: {
        allowlist: ALLOWLIST,
        ci: { status: "success", url: "https://ci.example/run/1" },
        timestamp: "2026-12-20T10:00:00.000Z",
      },
    });
    expect(result.passed).toBe(true);
    expect(result.report.verdict).toBe("pass");
    expect(result.report.checks.map((check) => check.id)).toEqual([
      "schema",
      "evidence_chain",
      "required_evidence",
      "independent_review",
      "commands",
      "ci",
      "changed_files",
    ]);
    expect(result.report.checks.every((check) => check.passed)).toBe(true);
    expect(result.report.evidence_hashes).toEqual([records[0]!.hash, records[1]!.hash]);
    expect(result.report.timestamp).toBe("2026-12-20T10:00:00.000Z");
  });

  it("skips the CI rule when no CI conclusion is obtainable", async () => {
    const records = await chainRecords();
    const result = runGate({
      nodeId: "node-demo-1",
      records,
      options: { allowlist: ALLOWLIST, ci: null },
    });
    expect(result.passed).toBe(true);
    const ciCheck = result.report.checks.find((check) => check.id === "ci");
    expect(ciCheck?.passed).toBe(true);
    expect(ciCheck?.detail).toContain("unavailable");
  });

  it("rejects a failing CI conclusion", async () => {
    const records = await chainRecords();
    const result = runGate({
      nodeId: "node-demo-1",
      records,
      options: { allowlist: ALLOWLIST, ci: { status: "failure" } },
    });
    expect(result.passed).toBe(false);
    expect(result.report.verdict).toBe("fail");
    expect(result.report.checks.find((check) => check.id === "ci")?.passed).toBe(false);
  });

  it("rejects self-review and non-approve verdicts", async () => {
    const selfReview = await chainRecords({}, { reviewer: "developer-bot" });
    const selfResult = runGate({
      nodeId: "node-demo-1",
      records: selfReview,
      options: { allowlist: ALLOWLIST },
    });
    expect(selfResult.passed).toBe(false);
    expect(selfResult.report.checks.find((check) => check.id === "independent_review")?.passed).toBe(false);

    const rejected = await chainRecords({}, { verdict: "reject" });
    const rejectedResult = runGate({
      nodeId: "node-demo-1",
      records: rejected,
      options: { allowlist: ALLOWLIST },
    });
    expect(rejectedResult.passed).toBe(false);
    expect(rejectedResult.report.checks.find((check) => check.id === "independent_review")?.passed).toBe(false);
  });

  it("rejects non-zero exit codes and tampered stdout_hash", async () => {
    const implementation = (await readFixture("implementation")) as EvidencePayload;
    if (implementation.type !== "implementation") throw new Error("fixture type");
    const [firstCommand, secondCommand] = implementation.commands;
    if (!firstCommand || !secondCommand) throw new Error("fixture commands");

    const nonZero = await chainRecords({
      ...implementation,
      commands: [{ ...firstCommand, exit_code: 1 }, secondCommand],
    } as Partial<EvidencePayload>);
    const nonZeroResult = runGate({
      nodeId: "node-demo-1",
      records: nonZero,
      options: { allowlist: ALLOWLIST },
    });
    expect(nonZeroResult.passed).toBe(false);
    expect(nonZeroResult.report.checks.find((check) => check.id === "commands")?.passed).toBe(false);

    const badHash = await chainRecords({
      ...implementation,
      commands: [{ ...firstCommand, tail: "tampered tail" }, secondCommand],
    } as Partial<EvidencePayload>);
    const badHashResult = runGate({
      nodeId: "node-demo-1",
      records: badHash,
      options: { allowlist: ALLOWLIST },
    });
    expect(badHashResult.passed).toBe(false);
    expect(badHashResult.report.checks.find((check) => check.id === "commands")?.detail).toContain(
      "stdout_hash mismatch",
    );
    expect(verifyCommandOutput({ tail: firstCommand.tail, stdout_hash: firstCommand.stdout_hash })).toBe(
      true,
    );
  });

  it("rejects changed files outside the allowlist and unsafe paths", async () => {
    const outside = await chainRecords(
      { changed_files: ["packages/custom-omac/server/pipeline/gate.ts", "server/main.go"] },
      {},
    );
    const result = runGate({
      nodeId: "node-demo-1",
      records: outside,
      options: { allowlist: ALLOWLIST },
    });
    expect(result.passed).toBe(false);
    expect(result.report.checks.find((check) => check.id === "changed_files")?.detail).toContain(
      "server/main.go",
    );

    expect(matchesAllowlist("packages/a/b.ts", ALLOWLIST)).toBe(true);
    expect(matchesAllowlist("../secret.txt", ALLOWLIST)).toBe(false);
    expect(matchesAllowlist("/etc/passwd", ALLOWLIST)).toBe(false);
    expect(matchesAllowlist("C:/Windows/system32", ALLOWLIST)).toBe(false);
  });

  it("rejects missing evidence and tampered chains", async () => {
    const implementation = (await readFixture("implementation")) as EvidencePayload;
    const onlyImplementation = [appendToChain([], implementation)];
    const missing = runGate({
      nodeId: "node-demo-1",
      records: onlyImplementation,
      options: { allowlist: ALLOWLIST },
    });
    expect(missing.passed).toBe(false);
    expect(missing.report.checks.find((check) => check.id === "required_evidence")?.passed).toBe(false);

    const records = await chainRecords();
    const tampered = [{ ...records[0], commit: "abcdef1" }, records[1]];
    const chainResult = runGate({
      nodeId: "node-demo-1",
      records: tampered,
      options: { allowlist: ALLOWLIST },
    });
    expect(chainResult.passed).toBe(false);
    expect(chainResult.report.checks.find((check) => check.id === "evidence_chain")?.passed).toBe(false);
  });

  it("honours rule toggles and node id mismatches", async () => {
    const records = await chainRecords();
    const disabled = runGate({
      nodeId: "node-demo-1",
      records,
      options: { allowlist: ALLOWLIST, rules: { ci: false, changed_files: false } },
    });
    expect(disabled.passed).toBe(true);
    expect(disabled.report.checks.find((check) => check.id === "ci")?.detail).toBe("rule disabled");

    const wrongNode = runGate({
      nodeId: "node-other",
      records,
      options: { allowlist: ALLOWLIST },
    });
    expect(wrongNode.passed).toBe(false);
  });

  it("re-verifies stdout_hash against tail bytes", () => {
    const tail = "Tests 3 passed";
    expect(verifyCommandOutput({ tail, stdout_hash: sha256Hex(tail) })).toBe(true);
    expect(verifyCommandOutput({ tail, stdout_hash: sha256Hex("other") })).toBe(false);
  });
});
