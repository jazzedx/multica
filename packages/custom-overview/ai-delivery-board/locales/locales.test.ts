// @vitest-environment node
import { expect, it } from "vitest";
import { AI_DELIVERY_BOARD_BUNDLES } from "../i18n";

function leaves(value: unknown, prefix = ""): [string, string][] {
  if (typeof value === "string") return [[prefix, value]];
  return Object.entries(value as object).flatMap(([key, child]) =>
    leaves(child, prefix ? `${prefix}.${key}` : key),
  );
}

it("says the same things in English and Simplified Chinese", () => {
  const en = leaves(AI_DELIVERY_BOARD_BUNDLES.en);
  const zh = leaves(AI_DELIVERY_BOARD_BUNDLES["zh-Hans"]);
  expect([...new Set(zh.map(([key]) => key))].sort()).toEqual(
    [...new Set(en.map(([key]) => key))].sort(),
  );
  expect([...en, ...zh].filter(([, text]) => text.trim() === "")).toEqual([]);
});
