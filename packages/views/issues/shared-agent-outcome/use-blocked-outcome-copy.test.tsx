// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CommentTriggerOutcome } from "@multica/core/types";
import { useT } from "../../i18n";
import { renderWithI18n } from "../../test/i18n";
import common from "../../locales/en/issues.json";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";
import { useBlockedOutcomeCopy } from "./use-blocked-outcome-copy";

afterEach(cleanup);

const outcome = (reason_code: string, target_type: "agent" | "squad" = "agent"): CommentTriggerOutcome => ({
  target_type,
  target_id: "target",
  status: "blocked",
  reason_code,
});

function Copy({ outcome: value, named }: { outcome: CommentTriggerOutcome; named: boolean }) {
  const { t } = useT("issues");
  const copy = useBlockedOutcomeCopy(t);
  return (
    <>
      <p data-testid="full">{copy.full(value, named)}</p>
      <p data-testid="short">{copy.short(value, named)}</p>
      <p data-testid="toast">{copy.postedNotStarted(value)}</p>
    </>
  );
}

const text = (id: string) => screen.getByTestId(id).textContent;

describe("useBlockedOutcomeCopy", () => {
  it("explains a copy whose shared agent is gone", () => {
    renderWithI18n(<Copy outcome={outcome("shared_agent_unavailable")} named={false} />);
    expect(text("full")).toBe(en.unavailable);
    expect(text("short")).toBe(en.unavailable_short);
    expect(text("toast")).toBe(`Comment posted, but no agent started. ${en.unavailable}`);
  });

  it("explains it in Chinese too", () => {
    renderWithI18n(<Copy outcome={outcome("shared_agent_unavailable")} named={false} />, { locale: "zh-Hans" });
    expect(text("full")).toBe(zhHans.unavailable);
    expect(text("short")).toBe(zhHans.unavailable_short);
    expect(text("toast")).toBe(`评论已发布，但没有智能体开始执行。${zhHans.unavailable}`);
  });

  it("asks for the member's computer only when the comment named nobody", () => {
    renderWithI18n(<Copy outcome={outcome("agent_runtime_required", "squad")} named={false} />);
    expect(text("full")).toBe(en.setup);
    expect(text("short")).toBe(en.setup_short);
    cleanup();
    renderWithI18n(<Copy outcome={outcome("agent_runtime_required", "squad")} named />);
    expect(text("full")).toBe(common.comment.trigger_blocked_agent_runtime_required);
  });

  it.each([true, false])("asks for the member's computer when the server says so (named: %s)", (named) => {
    renderWithI18n(<Copy outcome={outcome("shared_agent_setup_required", "squad")} named={named} />);
    expect(text("full")).toBe(en.setup);
    expect(text("short")).toBe(en.setup_short);
    cleanup();
    renderWithI18n(<Copy outcome={outcome("shared_agent_setup_required", "squad")} named={named} />, { locale: "zh-Hans" });
    expect(text("full")).toBe(zhHans.setup);
  });

  it("leaves every other reason to the common labels", () => {
    renderWithI18n(<Copy outcome={outcome("some_future_code")} named={false} />);
    expect(text("full")).toBe(common.comment.trigger_blocked_generic);
    expect(text("short")).toBe(common.comment.trigger_blocked_short_generic);
  });
});
