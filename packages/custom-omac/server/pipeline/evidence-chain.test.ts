import { describe, expect, it } from "vitest";
import {
  appendToChain,
  canonicalJson,
  chainHead,
  sha256Hex,
  verifyEvidenceChain,
} from "./evidence-chain.ts";
import { GENESIS_HASH, type EvidencePayload } from "./schemas.ts";
import { readFixture } from "./test-support.ts";

async function sampleChain() {
  const implementation = (await readFixture("implementation")) as EvidencePayload;
  const review = (await readFixture("review")) as EvidencePayload;
  const first = appendToChain([], implementation);
  const second = appendToChain([first], review);
  return { implementation, review, chain: [first, second] };
}

describe("evidence hash chain", () => {
  it("canonical JSON sorts keys deterministically", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, 1] } })).toBe('{"a":{"c":[3,1],"d":2},"b":1}');
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("builds a valid chain with prev_hash linking and genesis head", async () => {
    const { chain } = await sampleChain();
    expect(chain).toHaveLength(2);
    expect(chain[0]!.prev_hash).toBe(GENESIS_HASH);
    expect(chain[1]!.prev_hash).toBe(chain[0]!.hash);
    expect(chainHead(chain)).toBe(chain[1]!.hash);
    const verification = verifyEvidenceChain(chain);
    expect(verification.valid).toBe(true);
    expect(verification.hashes).toEqual([chain[0]!.hash, chain[1]!.hash]);
  });

  it("returns false when any record field is tampered with", async () => {
    const { chain } = await sampleChain();
    const tamperedFirst = [
      { ...chain[0], commit: "deadbeef" },
      chain[1],
    ];
    expect(verifyEvidenceChain(tamperedFirst).valid).toBe(false);

    const tamperedLast = [
      chain[0],
      { ...chain[1], verdict: "reject" },
    ];
    const result = verifyEvidenceChain(tamperedLast);
    expect(result.valid).toBe(false);
    expect(result.errors.some((error) => error.includes("hash mismatch"))).toBe(true);
  });

  it("returns false when prev_hash linkage is broken or a record is removed", async () => {
    const { chain } = await sampleChain();
    expect(verifyEvidenceChain([chain[1]]).valid).toBe(false);
    expect(
      verifyEvidenceChain([{ ...chain[0], prev_hash: "f".repeat(64) }, chain[1]]).valid,
    ).toBe(false);
  });

  it("returns false for schema-invalid or non-object entries", async () => {
    const { chain } = await sampleChain();
    const result = verifyEvidenceChain([...chain, { type: "implementation" }, "garbage", null]);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThanOrEqual(3);
  });

  it("appending to a tampered chain would be rejected by verification", async () => {
    const { chain, review } = await sampleChain();
    const tampered = [{ ...chain[0], author: "someone-else" }, chain[1]];
    const verification = verifyEvidenceChain(tampered);
    expect(verification.valid).toBe(false);
    // appendToChain itself links to the provided tail hash; GateEngine checks
    // chain validity before trusting any appended record.
    const appended = appendToChain(verification.records, review);
    expect(appended.prev_hash).toBe(chain[1]!.hash);
  });
});
