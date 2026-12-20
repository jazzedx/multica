import { z } from "zod";

export const GENESIS_HASH = "0".repeat(64);

export const sha256HexSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "expected a lowercase sha256 hex digest");

export const commandEvidenceSchema = z
  .object({
    cmd: z.string().trim().min(1).max(2000),
    exit_code: z.number().int(),
    stdout_hash: sha256HexSchema,
    tail: z.string().max(8000),
  })
  .strict();

export const implementationEvidenceSchema = z
  .object({
    type: z.literal("implementation"),
    node_id: z.string().trim().min(1).max(200),
    author: z.string().trim().min(1).max(200),
    commit: z.string().trim().regex(/^[0-9a-f]{7,40}$/, "expected a git commit sha"),
    changed_files: z.array(z.string().trim().min(1).max(500)).min(1).max(500),
    commands: z.array(commandEvidenceSchema).max(100).default([]),
    contract_refs: z.array(z.string().trim().min(1).max(500)).max(100).default([]),
  })
  .strict();

export const reviewFindingSchema = z
  .object({
    id: z.string().trim().min(1).max(100).optional(),
    severity: z.enum(["info", "minor", "major", "blocking"]).default("info"),
    message: z.string().trim().min(1).max(2000),
    file: z.string().trim().min(1).max(500).optional(),
    line: z.number().int().positive().optional(),
  })
  .strict();

export const reviewEvidenceSchema = z
  .object({
    type: z.literal("review"),
    node_id: z.string().trim().min(1).max(200),
    reviewer: z.string().trim().min(1).max(200),
    author: z.string().trim().min(1).max(200),
    verdict: z.enum(["approve", "reject"]),
    findings: z.array(reviewFindingSchema).max(200).default([]),
  })
  .strict();

export const gateCheckSchema = z
  .object({
    id: z.string().trim().min(1).max(100),
    passed: z.boolean(),
    detail: z.string().max(4000),
  })
  .strict();

export const gateEvidenceSchema = z
  .object({
    type: z.literal("gate"),
    node_id: z.string().trim().min(1).max(200),
    checks: z.array(gateCheckSchema).min(1).max(100),
    verdict: z.enum(["pass", "fail"]),
    evidence_hashes: z.array(sha256HexSchema).max(200),
    timestamp: z.string().refine((value) => !Number.isNaN(Date.parse(value)), {
      message: "expected an ISO-8601 timestamp",
    }),
  })
  .strict();

export const mergeEvidenceSchema = z
  .object({
    type: z.literal("merge"),
    node_id: z.string().trim().min(1).max(200),
    merged_by: z.string().trim().min(1).max(200),
    strategy: z.enum(["squash", "merge", "rebase"]),
    commit: z.string().trim().regex(/^[0-9a-f]{7,40}$/, "expected a git commit sha"),
    source_branch: z.string().trim().min(1).max(500),
    target_branch: z.string().trim().min(1).max(500),
    pr_url: z.string().trim().min(1).max(2000),
    changed_files: z.array(z.string().trim().min(1).max(500)).max(500).default([]),
  })
  .strict();

export const evidencePayloadSchema = z.discriminatedUnion("type", [
  implementationEvidenceSchema,
  reviewEvidenceSchema,
  gateEvidenceSchema,
  mergeEvidenceSchema,
]);

export type EvidencePayload = z.infer<typeof evidencePayloadSchema>;
export type ImplementationEvidence = z.infer<typeof implementationEvidenceSchema>;
export type ReviewEvidence = z.infer<typeof reviewEvidenceSchema>;
export type GateEvidence = z.infer<typeof gateEvidenceSchema>;
export type MergeEvidence = z.infer<typeof mergeEvidenceSchema>;
export type GateCheck = z.infer<typeof gateCheckSchema>;
export type EvidenceCommand = z.infer<typeof commandEvidenceSchema>;

const chainFields = {
  prev_hash: sha256HexSchema,
  hash: sha256HexSchema,
};

export const implementationRecordSchema = implementationEvidenceSchema.extend(chainFields);
export const reviewRecordSchema = reviewEvidenceSchema.extend(chainFields);
export const gateRecordSchema = gateEvidenceSchema.extend(chainFields);
export const mergeRecordSchema = mergeEvidenceSchema.extend(chainFields);

export const evidenceRecordSchema = z.discriminatedUnion("type", [
  implementationRecordSchema,
  reviewRecordSchema,
  gateRecordSchema,
  mergeRecordSchema,
]);

export type EvidenceRecord = z.infer<typeof evidenceRecordSchema>;
export type ImplementationRecord = z.infer<typeof implementationRecordSchema>;
export type ReviewRecord = z.infer<typeof reviewRecordSchema>;
export type GateRecord = z.infer<typeof gateRecordSchema>;
export type MergeRecord = z.infer<typeof mergeRecordSchema>;

export function exportJsonSchemas(): Record<string, unknown> {
  return {
    implementation: z.toJSONSchema(implementationEvidenceSchema),
    review: z.toJSONSchema(reviewEvidenceSchema),
    gate: z.toJSONSchema(gateEvidenceSchema),
    merge: z.toJSONSchema(mergeEvidenceSchema),
    evidence_record: z.toJSONSchema(evidenceRecordSchema),
  };
}

export function parseEvidencePayload(value: unknown): EvidencePayload {
  return evidencePayloadSchema.parse(value);
}
