// @vitest-environment node
import { describe, expect, it } from "vitest";
import en from "../locales/en.json";
import { sampleReasonCode } from "./ops-board-model";
import { opsReasonLabel } from "./ops-reason";

// Resolves selector-style lookups against the English bundle.
const t = ((select: (root: typeof en) => string) => select(en)) as unknown as Parameters<
  typeof opsReasonLabel
>[0];

describe("sample failure reasons", () => {
  it("labels every code the backend reports", () => {
    for (const [code, label] of [
      ["connection_failed", "Connection failed"],
      ["relay_offline", "Relay offline"],
      ["auth_failed", "Authentication failed"],
      ["unreachable", "Unreachable"],
      ["timeout", "Timed out"],
      ["host_untrusted", "Host not trusted by the relay"],
      ["host_key_confirmation_required", "Host key needs confirmation"],
      ["credential_key_unavailable", "Credential unavailable"],
    ] as const) {
      expect(opsReasonLabel(t, sampleReasonCode(code))).toBe(label);
    }
  });

  it("reads an unknown code as words", () => {
    expect(opsReasonLabel(t, sampleReasonCode("new_kind"))).toBe("new kind");
  });
});
