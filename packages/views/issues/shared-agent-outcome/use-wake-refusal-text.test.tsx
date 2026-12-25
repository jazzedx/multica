// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TimelineEntry } from "@multica/core/types";
import { renderWithI18n } from "../../test/i18n";
import { useWakeRefusalText } from "./use-wake-refusal-text";

afterEach(cleanup);

const entry = (details: Record<string, unknown>, action = "wakeup_triggered") =>
  ({ type: "activity", id: "e", actor_type: "system", actor_id: "", action, details, created_at: "2026-12-22T00:00:00Z" }) as TimelineEntry;
const squad = { target_type: "squad", target_id: "s", outcome: "none" };

function Text({ value }: { value: TimelineEntry }) {
  return <p data-testid="text">{useWakeRefusalText()(value, "plain", () => "Delivery")}</p>;
}

function read(value: TimelineEntry, locale: "en" | "zh-Hans" = "en") {
  renderWithI18n(<Text value={value} />, { locale });
  const text = screen.getByTestId("text").textContent;
  cleanup();
  return text;
}

describe("useWakeRefusalText", () => {
  it("adds the reason to a finished sub-issue that woke nobody", () => {
    const done = entry({ ...squad, rule: "child_done", reason: "agent_runtime_required" });
    expect(read(done)).toBe("plain · Delivery not woken: the member has no single usable personal copy");
    expect(read(done, "zh-Hans")).toBe("plain，未唤醒 Delivery：相关成员还没有唯一可用的个人副本");
  });

  it("explains a stuck sub-issue, also with a reason it does not know", () => {
    expect(read(entry({ ...squad, rule: "child_stuck", reason: "target_unavailable" }))).toBe(
      "A sub-issue got stuck or was reopened · Delivery not woken: the shared agent is no longer available to the member",
    );
    expect(read(entry({ ...squad, rule: "child_stuck", reason: "new_reason" }))).toContain("it can't run right now");
    expect(read(entry({ rule: "child_stuck", outcome: "none", target_id: 7 }))).toBe("A sub-issue got stuck or was reopened");
  });

  it("does not claim that a refused wakeup of a member woke the agent", () => {
    const refused = entry({ target_type: "agent", target_id: "a", outcome: "none", reason: "target_unavailable", wakeup: { id: "w" } });
    expect(read(refused)).toBe("A wakeup fired · Delivery not woken: the shared agent is no longer available to the member");
    expect(read(refused, "zh-Hans")).toBe("唤醒已触发，未唤醒 Delivery：共享智能体已不再对相关成员开放");
  });

  it("leaves every other entry alone", () => {
    for (const other of [
      entry({ ...squad, rule: "child_done", outcome: "woke" }),
      entry({ ...squad, rule: "child_done" }),
      entry({ ...squad, rule: "blockers_done", reason: "assignee_unavailable" }),
      entry({ ...squad, rule: "child_done", reason: "rate" }, "wakeup_paused"),
      entry({}),
    ]) {
      expect(read(other)).toBe("plain");
    }
  });
});
