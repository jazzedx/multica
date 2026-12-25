// @vitest-environment node
import { expect, it } from "vitest";
import { MEMBER_ACTIVITY_BUNDLES } from "../i18n";

function leaves(value: unknown, prefix = ""): [string, string][] {
  if (typeof value === "string") return [[prefix.replace(/_(one|other)$/, "_count"), value]];
  return Object.entries(value as object).flatMap(([key, child]) => leaves(child, prefix ? `${prefix}.${key}` : key));
}

it("says the same things in English and Simplified Chinese", () => {
  const en = leaves(MEMBER_ACTIVITY_BUNDLES.en);
  const zh = leaves(MEMBER_ACTIVITY_BUNDLES["zh-Hans"]);
  expect([...new Set(zh.map(([key]) => key))].sort()).toEqual([...new Set(en.map(([key]) => key))].sort());
  expect([...en, ...zh].filter(([, text]) => text.trim() === "")).toEqual([]);
});
