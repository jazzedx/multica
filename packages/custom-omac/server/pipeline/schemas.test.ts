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

  it("accepts merge-result records emitted by flow_merge agents", () => {
    const implementation = implementationEvidenceSchema.parse({
      type: "implementation",
      node_id: "node-1",
      author: "FlowMerger",
      commit: "479e123",
      changed_files: ["packages/custom-requirements/pipeline-console/model.ts"],
      strategy: "squash",
      source_branch: "xuhaibo/fea_225",
      source_commit: "0d3607b5e3a738e6ac52bb402ac360f7557b2ec3",
      target_branch: "main",
      target_before: "184fce86d1c039225a0795c8f1ac01366af7bd22",
      merge_conflict_resolution: "resolved additively",
      verification: { tests: "pass" },
    });
    expect(implementation.type).toBe("implementation");

    const merge = mergeEvidenceSchema.parse({
      type: "merge",
      node_id: "node-1",
      strategy: "squash",
      source_branch: "xuhaibo/fea_225",
      source_head: "0d3607b5e3a738e6ac52bb402ac360f7557b2ec3",
      target_branch: "main",
      base_commit: "184fce86d1c039225a0795c8f1ac01366af7bd22",
      commit: "58c547b4d3995be9bd075e6210a23ebff11cdc33",
      changed_files: ["docs/MULT-225-design.md"],
      commands: [],
      conflicts: {
        merge_command: "git merge --squash",
        exit_code: 0,
        stdout_hash: "a".repeat(64),
        files: [],
        resolved: true,
        note: "no conflicts",
      },
      verification: { typecheck: "pass" },
    });
    expect(merge.type).toBe("merge");
    expect(merge.merged_by).toBeUndefined();
  });

  it("accepts merge-result commands whose stdout_hash was recorded as null", () => {
    const merge = mergeEvidenceSchema.parse({
      type: "merge",
      node_id: "node-1",
      strategy: "squash",
      source_branch: "xuhaibo/fea_225",
      target_branch: "main",
      commit: "58c547b4d3995be9bd075e6210a23ebff11cdc33",
      changed_files: ["docs/MULT-225-design.md"],
      commands: [
        {
          cmd: "tsc --noEmit",
          exit_code: 0,
          stdout_hash: null,
          tail: "(no output)",
        },
      ],
    });
    expect(merge.commands?.[0]?.stdout_hash).toBeNull();
    expect(
      implementationEvidenceSchema.safeParse({
        type: "implementation",
        node_id: "node-1",
        author: "FlowDeveloper",
        commit: "58c547b4d",
        changed_files: ["docs/MULT-225-design.md"],
        commands: [{ cmd: "tsc --noEmit", exit_code: 0, stdout_hash: null, tail: "(no output)" }],
      }).success,
    ).toBe(false);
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
