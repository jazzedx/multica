// @vitest-environment node
import { describe, expect, it } from "vitest";
import { SQUAD_GRAPH_BUNDLES } from "./i18n";

// The run graph's copy lives outside the shared locale files, so the shared
// parity test does not see it. Same rule here: a key in one bundle is in the
// other. English has `_one` and `_other`; Chinese only `_other`.

function keys(bundle: unknown, prefix = ""): string[] {
  if (bundle === null || typeof bundle !== "object") return [prefix.replace(/_(one|few|many|other)$/, "_count")];
  return Object.entries(bundle).flatMap(([key, value]) => keys(value, prefix ? `${prefix}.${key}` : key));
}

function leaves(bundle: unknown): string[] {
  if (typeof bundle === "string") return [bundle];
  return Object.values(bundle as Record<string, unknown>).flatMap(leaves);
}

describe("squad graph copy", () => {
  it("has the same keys in English and Simplified Chinese", () => {
    const en = new Set(keys(SQUAD_GRAPH_BUNDLES.en));
    const zh = new Set(keys(SQUAD_GRAPH_BUNDLES["zh-Hans"]));
    expect([...en].filter((key) => !zh.has(key))).toEqual([]);
    expect([...zh].filter((key) => !en.has(key))).toEqual([]);
  });

  it("leaves no string empty", () => {
    for (const bundle of Object.values(SQUAD_GRAPH_BUNDLES)) {
      expect(leaves(bundle).filter((value) => value.trim() === "")).toEqual([]);
    }
  });
});
