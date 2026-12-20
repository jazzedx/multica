import { describe, expect, it } from "vitest";
import {
  evidencePayloadSchema,
  exportJsonSchemas,
  gateEvidenceSchema,
  implementationEvidenceSchema,
  reviewEvidenceSchema,
} from "./schemas.ts";
import { readFixture } from "./test-support.ts";

describe("evidence schemas", () => {
  it("parses the three sample fixtures", async () => {
    expect(implementationEvidenceSchema.parse(await readFixture("implementation")).type).toBe(
      "implementation",
    );
    expect(reviewEvidenceSchema.parse(await readFixture("review")).type).toBe("review");
    expect(gateEvidenceSchema.parse(await readFixture("gate")).type).toBe("gate");
  });

  it("exports JSON Schema for all three evidence types and chained records", () => {
    const schemas = exportJsonSchemas();
    expect(Object.keys(schemas).sort()).toEqual([
      "evidence_record",
      "gate",
      "implementation",
      "review",
    ]);
    for (const key of ["implementation", "review", "gate"] as const) {
      expect(schemas[key]).toMatchObject({ type: "object" });
    }
    expect(schemas.evidence_record).toMatchObject({ oneOf: expect.any(Array) });
  });

  it("rejects malformed implementation evidence (bad commit, missing command fields)", async () => {
    const fixture = (await readFixture("implementation")) as Record<string, unknown>;
    expect(implementationEvidenceSchema.safeParse({ ...fixture, commit: "zzz" }).success).toBe(false);
    expect(implementationEvidenceSchema.safeParse({ ...fixture, changed_files: [] }).success).toBe(false);
    const command = ((fixture.commands as Array<Record<string, unknown>>)[0] ?? {});
    expect(
      implementationEvidenceSchema.safeParse({
        ...fixture,
        commands: [{ ...command, stdout_hash: "not-a-hash" }],
      }).success,
    ).toBe(false);
  });

  it("rejects unknown fields and invalid verdicts", async () => {
    const review = (await readFixture("review")) as Record<string, unknown>;
    expect(reviewEvidenceSchema.safeParse({ ...review, verdict: "maybe" }).success).toBe(false);
    expect(reviewEvidenceSchema.safeParse({ ...review, extra: true }).success).toBe(false);
    expect(evidencePayloadSchema.safeParse({ ...review, type: "unknown" }).success).toBe(false);
  });
});
