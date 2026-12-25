import { describe, expect, it } from "vitest";
import { normalizeStandaloneImageBlocks } from "./normalize-image-blocks";

describe("normalizeStandaloneImageBlocks", () => {
  it("separates a markdown image line that directly follows a text line", () => {
    expect(
      normalizeStandaloneImageBlocks(
        ["【反馈说明】", "![image.png](https://example.com/a.png)"].join("\n"),
      ),
    ).toBe(
      ["【反馈说明】", "", "![image.png](https://example.com/a.png)"].join("\n"),
    );
  });

  it("separates a markdown image line from a text line that follows it", () => {
    expect(
      normalizeStandaloneImageBlocks(
        ["![image.png](https://example.com/a.png)", "after"].join("\n"),
      ),
    ).toBe(
      ["![image.png](https://example.com/a.png)", "", "after"].join("\n"),
    );
  });

  it("separates adjacent standalone image lines from each other", () => {
    expect(
      normalizeStandaloneImageBlocks(
        ["![a](https://example.com/a.png)", "![b](https://example.com/b.png)"].join("\n"),
      ),
    ).toBe(
      [
        "![a](https://example.com/a.png)",
        "",
        "![b](https://example.com/b.png)",
      ].join("\n"),
    );
  });

  it("separates standalone HTML img lines", () => {
    expect(
      normalizeStandaloneImageBlocks(
        ["Text", '<img src="https://example.com/a.png" width="480" />'].join("\n"),
      ),
    ).toBe(
      ["Text", "", '<img src="https://example.com/a.png" width="480" />'].join("\n"),
    );
  });

  it("is a no-op when images already stand alone", () => {
    const input = ["before", "", "![a](https://example.com/a.png)", "", "after"].join("\n");
    expect(normalizeStandaloneImageBlocks(input)).toBe(input);
  });

  it("keeps an image with a title intact", () => {
    expect(
      normalizeStandaloneImageBlocks(
        ["Text", '![a](https://example.com/a.png "Caption")'].join("\n"),
      ),
    ).toBe(["Text", "", '![a](https://example.com/a.png "Caption")'].join("\n"));
  });

  it("does not touch image lines inside fenced code blocks", () => {
    const input = ["```md", "text", "![a](https://example.com/a.png)", "```"].join("\n");
    expect(normalizeStandaloneImageBlocks(input)).toBe(input);
  });

  it("handles a URL containing balanced parentheses", () => {
    expect(
      normalizeStandaloneImageBlocks(
        ["Text", "![a](https://example.com/photo(1).png)"].join("\n"),
      ),
    ).toBe(["Text", "", "![a](https://example.com/photo(1).png)"].join("\n"));
  });

  it("leaves inline images inside a sentence alone", () => {
    const input = "before ![a](https://example.com/a.png) after";
    expect(normalizeStandaloneImageBlocks(input)).toBe(input);
  });

  it("leaves plain text and empty input unchanged", () => {
    expect(normalizeStandaloneImageBlocks("")).toBe("");
    expect(normalizeStandaloneImageBlocks("hello\nworld")).toBe("hello\nworld");
  });

  it("preserves CRLF line endings", () => {
    expect(
      normalizeStandaloneImageBlocks("Text\r\n![a](https://example.com/a.png)\r\nend"),
    ).toBe("Text\r\n\r\n![a](https://example.com/a.png)\r\n\r\nend");
  });
});
