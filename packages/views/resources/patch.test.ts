import { describe, expect, it } from "vitest";
import { numberPatch } from "./patch";
describe("unified file diff", () => {
  it("counts old and new revisions separately and resets at each hunk", () => {
    const diff = [
      "--- a/old",
      "+++ b/new",
      "@@ -7,2 +9,2 @@",
      " keep",
      "-remove",
      "+add",
      "\\ No newline at end of file",
      "@@ -20,0 +33,1 @@",
      "+new",
      "",
    ].join("\n");
    expect(numberPatch(diff).map((l) => [l.oldLine, l.newLine])).toEqual([
      [null, null],
      [null, null],
      [null, null],
      [7, 9],
      [8, null],
      [null, 10],
      [null, null],
      [null, null],
      [null, 33],
    ]);
  });
});
