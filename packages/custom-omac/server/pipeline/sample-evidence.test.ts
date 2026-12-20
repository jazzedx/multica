import { describe, expect, it } from "vitest";
import { appendToChain, verifyEvidenceChain } from "./evidence-chain.ts";
import { runGate } from "./gate.ts";
import { evidencePayloadSchema, gateEvidenceSchema, type EvidencePayload } from "./schemas.ts";
import { readFixture } from "./test-support.ts";

describe("sample evidence fixture end-to-end", () => {
  it("verifies the hash chain and emits a passing structured gate report", async () => {
    const implementation = evidencePayloadSchema.parse(await readFixture("implementation"));
    const review = evidencePayloadSchema.parse(await readFixture("review"));
    const expectedGate = gateEvidenceSchema.parse(await readFixture("gate"));

    const first = appendToChain([], implementation);
    const second = appendToChain([first], review);
    const chain = [first, second];
    const verification = verifyEvidenceChain(chain);
    expect(verification.valid).toBe(true);

    const result = runGate({
      nodeId: "node-demo-1",
      records: chain,
      options: {
        allowlist: ["packages/**"],
        ci: { status: "success" },
        timestamp: "2026-12-20T10:00:00.000Z",
      },
    });
    expect(result.passed).toBe(true);
    expect(result.report.verdict).toBe("pass");
    expect(result.report.checks.map((check) => check.id)).toEqual(
      expectedGate.checks.map((check) => check.id),
    );
    expect(result.report.evidence_hashes).toEqual([first.hash, second.hash]);
    expect(result.report.timestamp).toBe("2026-12-20T10:00:00.000Z");
    expect(gateEvidenceSchema.parse(result.report)).toBeTruthy();

    const asPayload: EvidencePayload = result.report;
    const fullChain = [...chain, appendToChain(chain, asPayload)];
    expect(verifyEvidenceChain(fullChain).valid).toBe(true);
  });
});
