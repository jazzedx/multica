// @vitest-environment node
import { expect, it } from "vitest";
import { DOCS_FORK_BUNDLES } from "./i18n";

// This copy lives outside the shared locale files, so the shared parity test
// does not see it. English has `_one` and `_other`; Chinese only `_other`.
function entries(bundle: unknown, prefix = ""): [string, string][] {
  if (typeof bundle === "string") {
    return [[prefix.replace(/_(one|other)$/, "_count"), bundle]];
  }
  return Object.entries(bundle as Record<string, unknown>).flatMap(([key, value]) =>
    entries(value, prefix ? `${prefix}.${key}` : key),
  );
}

it("has the same keys, none empty, in English and Simplified Chinese", () => {
  const en = entries(DOCS_FORK_BUNDLES.en);
  const zh = entries(DOCS_FORK_BUNDLES["zh-Hans"]);
  expect([...new Set(zh.map(([key]) => key))].sort()).toEqual(
    [...new Set(en.map(([key]) => key))].sort(),
  );
  expect([...en, ...zh].filter(([, value]) => value.trim() === "")).toEqual([]);
});
