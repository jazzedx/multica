// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock("@multica/core/api", async () => {
  const actual = await vi.importActual<typeof import("@multica/core/api")>("@multica/core/api");
  return { ...actual, api: { ...actual.api, request: state.request } };
});

import { AI_DELIVERY_MOCK } from "./ai-delivery-board-mock";
import { getAiDeliveryBoard } from "./queries";

const model = (ticks: number) => ({
  provider: "claude",
  model: "claude-opus-5-5",
  input_tokens: 1_000_000,
  output_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  cost_usd_ticks: ticks,
  uncosted_input_tokens: 0,
  uncosted_output_tokens: 0,
  uncosted_cache_read_tokens: 0,
  uncosted_cache_write_tokens: 0,
});

describe("getAiDeliveryBoard", () => {
  it("parses the real endpoint response and prices model usage", async () => {
    state.request.mockResolvedValue({
      ...AI_DELIVERY_MOCK,
      modelsToday: [model(10_000_000_000)],
      modelsTotal: [model(20_000_000_000)],
      todayMerged: 2,
    });
    const snapshot = await getAiDeliveryBoard({ tz: "UTC" });
    expect(state.request).toHaveBeenCalledWith("/api/company/ai-delivery-board?tz=UTC");
    const cost = snapshot.kpis.find((kpi) => kpi.key === "cost");
    expect(cost?.value).toBe("$1.00");
    expect(cost?.unit).toBeUndefined();
    expect(cost?.side).toEqual([
      { label: "累计费用", value: "$2.00" },
      { label: "单次合入", value: "$0.50" },
    ]);
  });

  it("throws on an invalid payload", async () => {
    state.request.mockResolvedValue({ nope: true });
    await expect(getAiDeliveryBoard({ tz: "UTC" })).rejects.toThrow("Invalid AI delivery board response");
  });
});
