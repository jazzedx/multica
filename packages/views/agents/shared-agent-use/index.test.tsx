import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { SHARED_AGENT_USE_BUNDLES, useDefinitionUsageLabel } from ".";

const usages = [
  { kind: "quick_action", id: "1", name: "Review" },
  { kind: "channel", id: "2", name: "slack" },
  { kind: "channel", id: "3", name: "something_new" },
  { kind: "workflow", id: "4", name: "Release" },
  { kind: "kind_from_a_newer_server", id: "5", name: "Nightly" },
  { kind: "", id: "6", name: "" },
];

function Labels() {
  const label = useDefinitionUsageLabel();
  return <p>{usages.map(label).filter(Boolean).join(", ")}</p>;
}

it.each([
  ["en", "quick action “Review”, Slack bot, a chat bot, Release, Nightly"],
  ["zh-Hans", "快捷操作“Review”, Slack 机器人, 聊天机器人, Release, Nightly"],
  ["ja", "quick action “Review”, Slack bot, a chat bot, Release, Nightly"],
] as const)("names what blocks sharing in %s, whatever its kind", (locale, text) => {
  renderWithI18n(<Labels />, { locale });
  expect(screen.getByText(text)).toBeInTheDocument();
});

it("has the same copy in both languages", () => {
  const keys = (value: object): string[] =>
    Object.entries(value).flatMap(([key, v]) => (typeof v === "string" ? key : keys(v).map((k) => `${key}.${k}`))).sort();
  expect(keys(SHARED_AGENT_USE_BUNDLES["zh-Hans"])).toEqual(keys(SHARED_AGENT_USE_BUNDLES.en));
});
