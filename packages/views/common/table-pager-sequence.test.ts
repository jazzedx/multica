// @vitest-environment node

import { describe, expect, it } from "vitest";
import { tablePagerSequence } from "./table-pager-sequence";

describe("tablePagerSequence", () => {
  it("lists every page when count is small", () => {
    expect(tablePagerSequence(2, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it("collapses middle when count is large", () => {
    expect(tablePagerSequence(5, 12)).toEqual([1, "ellipsis", 4, 5, 6, "ellipsis", 12]);
  });
});