// @vitest-environment node
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { extractPdfText, imageDimensions } from "./attachment-parser.ts";

function rawPdf(content: string): Buffer {
  return Buffer.from(
    `%PDF-1.4\n1 0 obj << /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n%%EOF`,
    "latin1",
  );
}

function flatePdf(content: string): Buffer {
  const compressed = deflateSync(Buffer.from(content, "utf8"));
  const header = Buffer.from(
    `%PDF-1.4\n1 0 obj << /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
    "latin1",
  );
  const footer = Buffer.from("\nendstream\nendobj\n%%EOF", "latin1");
  return Buffer.concat([header, compressed, footer]);
}

describe("attachment parser", () => {
  it("extracts text operators from raw and FlateDecode PDF streams", () => {
    const raw = extractPdfText(rawPdf("BT (Hello \\(PDF\\) 100%) Tj ET"));
    expect(raw.content).toBe("Hello (PDF) 100%");
    expect(raw.truncated).toBe(false);

    const flate = extractPdfText(flatePdf("BT [(导出) -20 (报表)] TJ ET"));
    expect(flate.content).toBe("导出报表");
  });

  it("ignores image streams and bounds extracted text", () => {
    const pdf = Buffer.from(
      "%PDF-1.4\n1 0 obj << /Subtype /Image /Filter /DCTDecode >>\nstream\n(image bytes)\nendstream\n2 0 obj << /Length 10 >>\nstream\nBT (Visible) Tj ET\nendstream\n%%EOF",
      "latin1",
    );
    expect(extractPdfText(pdf).content).toBe("Visible");
    expect(extractPdfText(rawPdf("BT (abcdefghij) Tj ET"), 5)).toEqual({
      content: "abcde",
      truncated: true,
    });
  });

  it("reads PNG, JPEG and WebP dimensions from headers", () => {
    const png = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(png, 0);
    png.writeUInt32BE(320, 16);
    png.writeUInt32BE(180, 20);
    expect(imageDimensions(png, "image/png")).toEqual({ width: 320, height: 180 });

    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x40, 0x00, 0x60, 0x03]);
    expect(imageDimensions(jpeg, "image/jpeg")).toEqual({ width: 96, height: 64 });

    const webp = Buffer.alloc(30);
    webp.write("RIFF", 0, "ascii");
    webp.write("WEBP", 8, "ascii");
    webp.write("VP8X", 12, "ascii");
    webp[24] = 0x3f;
    webp[27] = 0x1f;
    expect(imageDimensions(webp, "image/webp")).toEqual({ width: 64, height: 32 });

    expect(imageDimensions(Buffer.from("not-an-image"), "image/png")).toBeNull();
  });
});
