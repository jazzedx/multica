import { createHash } from "node:crypto";
import {
  GENESIS_HASH,
  evidencePayloadSchema,
  evidenceRecordSchema,
  type EvidencePayload,
  type EvidenceRecord,
} from "./schemas.ts";

/** Deterministic JSON with sorted object keys, used as the hash preimage. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const object = value as Record<string, unknown>;
  const keys = Object.keys(object)
    .filter((key) => object[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
    .join(",")}}`;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Hash of a record without its `hash` field (includes `prev_hash`). */
export function computeRecordHash(record: Omit<EvidenceRecord, "hash">): string {
  return sha256Hex(canonicalJson(record));
}

export function appendToChain(
  chain: readonly EvidenceRecord[],
  payloadInput: EvidencePayload,
): EvidenceRecord {
  const payload = evidencePayloadSchema.parse(payloadInput);
  const prevHash = chain.length > 0 ? chain[chain.length - 1]!.hash : GENESIS_HASH;
  const withoutHash = { ...payload, prev_hash: prevHash } as Omit<EvidenceRecord, "hash">;
  const hash = computeRecordHash(withoutHash);
  return evidenceRecordSchema.parse({ ...withoutHash, hash });
}

export function chainHead(chain: readonly EvidenceRecord[]): string {
  return chain.length > 0 ? chain[chain.length - 1]!.hash : GENESIS_HASH;
}

export interface ChainVerification {
  valid: boolean;
  errors: string[];
  hashes: string[];
  records: EvidenceRecord[];
}

/**
 * Verifies schema, hash integrity and prev_hash linkage for an ordered chain.
 * Any field mutation (including the last record) makes the recomputed hash
 * differ from the stored one, so tampering always yields `valid: false`.
 */
export function verifyEvidenceChain(input: readonly unknown[]): ChainVerification {
  const errors: string[] = [];
  const records: EvidenceRecord[] = [];
  const hashes: string[] = [];
  let expectedPrev = GENESIS_HASH;

  for (let index = 0; index < input.length; index += 1) {
    const parsed = evidenceRecordSchema.safeParse(input[index]);
    if (!parsed.success) {
      errors.push(`record[${index}] schema invalid: ${parsed.error.issues[0]?.message ?? "unknown"}`);
      continue;
    }
    const record = parsed.data;
    if (record.prev_hash !== expectedPrev) {
      errors.push(`record[${index}] prev_hash mismatch`);
    }
    const { hash, ...withoutHash } = record;
    const recomputed = computeRecordHash(withoutHash);
    if (recomputed !== hash) {
      errors.push(`record[${index}] hash mismatch`);
    }
    if (records.length > 0 && record.node_id !== records[0]!.node_id) {
      errors.push(`record[${index}] node_id mismatch`);
    }
    records.push(record);
    hashes.push(hash);
    expectedPrev = hash;
  }

  return { valid: errors.length === 0, errors, hashes, records };
}

export function parseChain(records: readonly unknown[]): EvidenceRecord[] {
  return verifyEvidenceChain(records).records;
}
