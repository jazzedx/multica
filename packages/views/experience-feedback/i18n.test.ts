// @vitest-environment node
import { describe, expect, it } from "vitest";
import { FEEDBACK_HUB_BUNDLES } from "./i18n";

// This copy lives outside the shared locale files, so the shared parity test
// does not see it. English has `_one` and `_other`; Chinese only `_other`.
function entries(bundle: unknown, prefix = ""): [string, string][] {
  if (typeof bundle === "string") {
    return [[prefix.replace(/_(one|few|many|other)$/, "_count"), bundle]];
  }
  return Object.entries(bundle as Record<string, unknown>).flatMap(([key, value]) =>
    entries(value, prefix ? `${prefix}.${key}` : key),
  );
}

describe("feedback hub copy", () => {
  const en = entries(FEEDBACK_HUB_BUNDLES.en);
  const zh = entries(FEEDBACK_HUB_BUNDLES["zh-Hans"]);

  it("has the same keys in English and Simplified Chinese", () => {
    const keys = (list: [string, string][]) => [...new Set(list.map(([key]) => key))].sort();
    expect(keys(zh)).toEqual(keys(en));
  });

  it("leaves no string empty", () => {
    expect([...en, ...zh].filter(([, value]) => value.trim() === "")).toEqual([]);
  });
});
