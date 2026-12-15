// @vitest-environment node

import { describe, expect, it } from "vitest";
import { DEFAULT_PIPELINE_PAGE_SIZE, parsePipelinePageSize } from "./pipeline-page-size";

describe("parsePipelinePageSize", () => {
  it("defaults invalid values", () => {
    expect(parsePipelinePageSize(null)).toBe(DEFAULT_PIPELINE_PAGE_SIZE);
    expect(parsePipelinePageSize("99")).toBe(DEFAULT_PIPELINE_PAGE_SIZE);
  });

  it("accepts API sizes", () => {
    expect(parsePipelinePageSize("10")).toBe(10);
    expect(parsePipelinePageSize("50")).toBe(50);
  });
});