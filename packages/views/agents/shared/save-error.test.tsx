// @vitest-environment jsdom

import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ApiError } from "@multica/core/api";
import { renderWithI18n } from "../../test/i18n";
import { useSharedSaveError } from "./save-error";

function Message({ error }: { error: unknown }) {
  return <p>{useSharedSaveError()(error) ?? "not ours"}</p>;
}

const refusal = (code?: string) => new ApiError("server text", 400, "Bad Request", { error: "server text", code });

afterEach(cleanup);

it.each([
  ["quick_action_shared_agent", /Choose a squad it leads/, /由它带领的小队/],
  ["autopilot_shared_agent", /Choose your own copy or an agent that isn't shared/, /自己的副本或未共享的智能体/],
  ["autopilot_shared_squad", /Choose another squad or an agent/, /其他小队或智能体/],
  ["workflow_step_personal_copy", /can't handle a workflow step\. Choose the shared agent/, /不能负责工作流步骤，请改选对应的共享智能体/],
  ["project_lead_personal_copy", /can't lead a project\. Choose the shared agent/, /不能担任项目负责人，请改选对应的共享智能体/],
])("words %s in English and Simplified Chinese", (code, en, zh) => {
  renderWithI18n(<Message error={refusal(code)} />);
  expect(screen.getByText(en)).toBeVisible();
  cleanup();
  renderWithI18n(<Message error={refusal(code)} />, { locale: "zh-Hans" });
  expect(screen.getByText(zh)).toBeVisible();
});

it.each([refusal("invalid_handoff"), refusal("toString"), refusal(), new Error("offline"), null])(
  "leaves %s to the form",
  (error) => {
    renderWithI18n(<Message error={error} />);
    expect(screen.getByText("not ours")).toBeVisible();
  },
);
