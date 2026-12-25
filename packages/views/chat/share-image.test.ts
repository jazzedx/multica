// @vitest-environment node
import { describe, expect, it } from "vitest";
import { wrapExcerpt } from "./share-image";

describe("wrapExcerpt", () => {
  const count = (value: string) => value.length;

  it("preserves blank lines and normalizes line breaks", () => {
    expect(wrapExcerpt("first\r\n\nlast", 10, count)).toEqual(["first", "", "last"]);
  });

  it("never splits a grapheme cluster", () => {
    const family = "👨‍👩‍👧";
    expect(wrapExcerpt("x" + family + "y", 2, count)).toEqual(["x", family, "y"]);
  });

  it("keeps a closing mark off the start of a line", () => {
    expect(wrapExcerpt("几个工位？", 4, count)).toEqual(["几个工", "位？"]);
  });

  it("rejects oversized images without silently dropping content", () => {
    expect(() => wrapExcerpt("a\n".repeat(500), 10, count)).toThrow(RangeError);
  });
});
