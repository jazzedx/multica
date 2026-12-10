// @vitest-environment node
import { describe, expect, it } from "vitest";
import { flowSteps, stepStatusOf } from "./flow-steps";
import { PIPELINE_STAGES, type PipelineState } from "./model";

function state(over: Partial<PipelineState>): PipelineState {
  return { artifacts: {}, gates: {}, dispatched: {}, returns: {}, ...over };
}

describe("flowSteps", () => {
  it("collapses each parallel group into one numbered step, in stage order", () => {
    const steps = flowSteps(PIPELINE_STAGES);

    expect(steps.map((step) => step.group)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(steps.map((step) => step.stages.map((stage) => stage.id))).toEqual([
      ["research"],
      ["prd", "ui_draft"],
      ["ui_final", "architecture"],
      ["features"],
      ["breakdown"],
      ["coverage"],
    ]);
  });

  it("puts the gate of the stage it approves on the connector leaving its step", () => {
    const steps = flowSteps(PIPELINE_STAGES);

    expect(steps.map((step) => step.gate)).toEqual([
      "materials",
      "scope",
      "interface",
      "feature_list",
      "granularity",
      null,
    ]);
  });
});

describe("stepStatusOf", () => {
  const parallel = flowSteps(PIPELINE_STAGES)[1]?.stages ?? [];
  const single = flowSteps(PIPELINE_STAGES)[0]?.stages ?? [];

  it("is pending while nothing in the step has started", () => {
    expect(stepStatusOf(state({}), parallel)).toBe("pending");
  });

  it("is approved only once every stage in the step is approved", () => {    expect(
      stepStatusOf(
        state({
          artifacts: {
            prd: { title: "PRD" },
            ui_draft: { title: "交互草案" },
          },
          gates: { scope: true },
        }),
        parallel,
      ),
    ).toBe("approved");
    expect(
      stepStatusOf(
        state({ artifacts: { ui_draft: { title: "交互草案" } } }),
        parallel,
      ),
      // The finished draft does not lift the step past the PRD that has not started.
    ).toBe("pending");
  });

  it("stays dispatched while any parallel stage is still running", () => {
    expect(
      stepStatusOf(
        state({
          artifacts: { prd: { title: "PRD" } },
          dispatched: { ui_draft: true },
        }),
        parallel,
      ),
    ).toBe("dispatched");
  });

  it("is delivered once every started stage waits for its gate", () => {
    expect(
      stepStatusOf(state({ dispatched: { research: true } }), single),
    ).toBe("dispatched");
    expect(
      stepStatusOf(
        state({ artifacts: { research: { title: "调研" } } }),
        single,
      ),
    ).toBe("delivered");
    expect(stepStatusOf(state({ gates: { materials: true } }), single)).toBe(
      "approved",
    );
  });
});
