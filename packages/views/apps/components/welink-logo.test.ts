import { expect, it } from "vitest";
import { WELINK_LOGO_DATA_URI } from "./welink-logo";

it("ships a high-resolution WeLink logo so the 36px app card stays sharp", () => {
  const prefix = "data:image/png;base64,";
  expect(WELINK_LOGO_DATA_URI.startsWith(prefix)).toBe(true);
  const png = Buffer.from(WELINK_LOGO_DATA_URI.slice(prefix.length), "base64");
  // PNG IHDR: width and height are big-endian uint32 at byte offsets 16 and 20.
  expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  expect(width).toBeGreaterThanOrEqual(128);
  expect(height).toBe(width);
});
