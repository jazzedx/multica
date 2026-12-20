import { describe, expect, it } from "vitest";
import {
  evidencePayloadSchema,
  exportJsonSchemas,
  gateEvidenceSchema,
  implementationEvidenceSchema,
  mergeEvidenceSchema,
  reviewEvidenceSchema,
} from "./schemas.ts";
import { readFixture } from "./test-support.ts";

describe("evidence schemas", () => {
  it("parses the sample fixtures and merge evidence", async () => {
    expect(implementationEvidenceSchema.parse(await readFixture("implementation")).type).toBe(
      "implementation",
    );
    expect(reviewEvidenceSchema.parse(await readFixture("review")).type).toBe("review");
    expect(gateEvidenceSchema.parse(await readFixture("gate")).type).toBe("gate");
    expect(
      mergeEvidenceSchema.parse({
        type: "merge",
        node_id: "node-demo-1",
        merged_by: "pipeline-bot",
        strategy: "squash",
        commit: "74f0447",
        source_branch: "xuhaibo/fea_196",
        target_branch: "pilot/main",
        pr_url: "https://gl.example/repo/-/merge_requests/1",
        changed_files: ["docs/branch-naming.md"],
      }).type,
    ).toBe("merge");
  });

  it("exports JSON Schema for all evidence types and chained records", () => {
    const schemas = exportJsonSchemas();
    expect(Object.keys(schemas).sort()).toEqual([
      "evidence_record",
      "gate",
      "implementation",
      "merge",
      "review",
    ]);
    for (const key of ["implementation", "review", "gate", "merge"] as const) {
      expect(schemas[key]).toMatchObject({ type: "object" });
    }
    expect(schemas.evidence_record).toMatchObject({ oneOf: expect.any(Array) });
  });

  it("rejects malformed merge evidence", () => {
    expect(
      mergeEvidenceSchema.safeParse({
        type: "merge",
        node_id: "node-demo-1",
        merged_by: "pipeline-bot",
        strategy: "squash",
        commit: "not-a-sha",
        source_branch: "src",
        target_branch: "dst",
        pr_url: "https://gl.example/repo/-/merge_requests/1",
      }).success,
    ).toBe(false);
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
