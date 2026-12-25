// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { TaskUsage } from "@multica/core/types";
import { taskFailureTarget } from "./task-failure-target";

function usage(provider: string | undefined, model: string): TaskUsage {
  return {
    provider,
    model,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
  };
}

describe("taskFailureTarget", () => {
  it("prefers the run's reported usage provider and model", () => {
    expect(
      taskFailureTarget({
        usage: [usage("claude", "auto/claude-opus-5-5")],
        runtimeProvider: "codex",
        agentModel: "gpt-5",
      }),
    ).toEqual({ provider: "Claude", model: "auto/claude-opus-5-5" });
  });

  it("falls back to the runtime provider and the agent model when usage is empty", () => {
    expect(
      taskFailureTarget({
        usage: [],
        runtimeProvider: "claude",
        agentModel: "auto/claude-opus-5-5",
      }),
    ).toEqual({ provider: "Claude", model: "auto/claude-opus-5-5" });
  });

  it("keeps whichever part is known when the other is missing", () => {
    expect(taskFailureTarget({ usage: [], runtimeProvider: "codex" }))
      .toEqual({ provider: "Codex", model: "" });
    expect(taskFailureTarget({ usage: [], agentModel: "gpt-5" }))
      .toEqual({ provider: "", model: "gpt-5" });
  });

  it("returns null when neither provider nor model is known", () => {
    expect(taskFailureTarget({ usage: [], runtimeProvider: "  ", agentModel: "" })).toBeNull();
    expect(taskFailureTarget({})).toBeNull();
  });

  it("lists every distinct usage model and provider", () => {
    expect(
      taskFailureTarget({
        usage: [
          usage("claude", "model-a"),
          usage("claude", "model-b"),
        ],
      }),
    ).toEqual({ provider: "Claude", model: "model-a, model-b" });
  });
});
