// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseEvidenceLinks } from "./evidence";

describe("evidence link parsing", () => {
  it("classifies video, sandbox and plain links without duplicates", () => {
    const links = parseEvidenceLinks(
      "演示视频：https://cdn.example.com/demo.mp4，线上 https://youtu.be/abc123。沙箱：https://sandbox.example.com/preview/1 重复 https://cdn.example.com/demo.mp4。",
    );
    expect(links).toEqual([
      { url: "https://cdn.example.com/demo.mp4", kind: "video", label: "cdn.example.com/demo.mp4" },
      { url: "https://youtu.be/abc123", kind: "video", label: "youtu.be/abc123" },
      { url: "https://sandbox.example.com/preview/1", kind: "sandbox", label: "sandbox.example.com/preview/1" },
    ]);
  });

  it("returns an empty list for missing or non-url evidence", () => {
    expect(parseEvidenceLinks(undefined)).toEqual([]);
    expect(parseEvidenceLinks("纯文本证据")).toEqual([]);
  });
});
