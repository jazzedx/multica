import { expect, it } from "vitest";
import { SHARED_AGENT_USE_BUNDLES } from ".";

it("has the same copy in both languages", () => {
  const keys = (value: object): string[] =>
    Object.entries(value).flatMap(([key, v]) => (typeof v === "string" ? key : keys(v).map((k) => `${key}.${k}`))).sort();
  expect(keys(SHARED_AGENT_USE_BUNDLES["zh-Hans"])).toEqual(keys(SHARED_AGENT_USE_BUNDLES.en));
});
