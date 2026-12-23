import { inflateSync } from "node:zlib";

const MAX_STREAMS = 200;
const MAX_DECOMPRESSED_BYTES = 1024 * 1024;
const MAX_PDF_TEXT_CHARS = 32 * 1024;

export interface PdfTextExtraction {
  content: string;
  truncated: boolean;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

function decodePdfString(raw: string): string {
  let result = "";
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (char !== "\\") {
      result += char;
      continue;
    }
    const next = raw[index + 1];
    if (next === undefined) break;
    index += 1;
    if (next === "n") result += "\n";
    else if (next === "r") result += "\r";
    else if (next === "t") result += "\t";
    else if (next === "b") result += "\b";
    else if (next === "f") result += "\f";
    else if (next === "(" || next === ")" || next === "\\") result += next;
    else if (next === "\r" || next === "\n") {
      if (next === "\r" && raw[index + 1] === "\n") index += 1;
    } else if (/[0-7]/.test(next)) {
      let octal = next;
      for (let extra = 0; extra < 2; extra += 1) {
        const digit = raw[index + 1];
        if (digit === undefined || !/[0-7]/.test(digit)) break;
        octal += digit;
        index += 1;
      }
      result += String.fromCharCode(parseInt(octal, 8) & 0xff);
    } else {
      result += next;
    }
  }
  return result;
}

function normalizeChunk(value: string): string {
  if (!/[\u0080-\u00ff]/.test(value)) return value;
  const decoded = Buffer.from(value, "latin1").toString("utf8");
  return decoded.includes("\uFFFD") ? value : decoded;
}

function textFromContentStream(stream: string): string {
  const chunks: string[] = [];
  const literal = /\((?:\\.|[^\\()])*\)\s*Tj/g;
  for (const match of stream.matchAll(literal)) {
    const body = match[0].slice(1, match[0].lastIndexOf(")"));
    chunks.push(normalizeChunk(decodePdfString(body)));
  }
  const array = /\[((?:[^[\]]|\\.)*)\]\s*TJ/g;
  for (const match of stream.matchAll(array)) {
    const body = match[1] ?? "";
    const parts: string[] = [];
    for (const item of body.matchAll(/\((?:\\.|[^\\()])*\)/g)) {
      const token = item[0];
      parts.push(normalizeChunk(decodePdfString(token.slice(1, -1))));
    }
    if (parts.length > 0) chunks.push(parts.join(""));
  }
  return chunks.join(" ");
}

function pdfStreams(bytes: Buffer): string[] {
  const text = bytes.toString("latin1");
  const results: string[] = [];
  const marker = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  let count = 0;
  while ((match = marker.exec(text)) !== null && count < MAX_STREAMS) {
    const dataStart = match.index + match[0].length;
    const end = text.indexOf("endstream", dataStart);
    if (end < 0) break;
    const dictionaryStart = Math.max(0, text.lastIndexOf("<<", match.index));
    const dictionary = text.slice(dictionaryStart, match.index);
    if (/\/Subtype\s*\/Image/.test(dictionary)) {
      marker.lastIndex = end + "endstream".length;
      continue;
    }
    let streamText = "";
    const rawBytes = bytes.subarray(dataStart, end);
    if (/\/FlateDecode/.test(dictionary)) {
      try {
        const inflated = inflateSync(rawBytes, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
        streamText = inflated.toString("latin1");
      } catch {
        streamText = "";
      }
    } else if (!/\/Filter/.test(dictionary)) {
      streamText = rawBytes.toString("latin1");
    }
    if (streamText) {
      results.push(streamText);
      count += 1;
    }
    marker.lastIndex = end + "endstream".length;
  }
  return results;
}

/** Extracts printable text operators from a bounded PDF byte buffer. */
export function extractPdfText(
  bytes: Buffer,
  maxChars = MAX_PDF_TEXT_CHARS,
): PdfTextExtraction {
  const parts: string[] = [];
  let length = 0;
  let truncated = false;
  for (const stream of pdfStreams(bytes)) {
    const extracted = textFromContentStream(stream).replace(/[ \t]+/g, " ").trim();
    if (!extracted) continue;
    if (length + extracted.length > maxChars) {
      parts.push(extracted.slice(0, Math.max(0, maxChars - length)));
      truncated = true;
      break;
    }
    parts.push(extracted);
    length += extracted.length + 1;
  }
  return { content: parts.join("\n").slice(0, maxChars), truncated };
}

function pngDimensions(bytes: Buffer): ImageDimensions | null {
  if (bytes.length < 24) return null;
  if (bytes.readUInt32BE(0) !== 0x89504e47) return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function jpegDimensions(bytes: Buffer): ImageDimensions | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1]!;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf
      && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      const height = bytes.readUInt16BE(offset + 5);
      const width = bytes.readUInt16BE(offset + 7);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += 2 + length;
  }
  return null;
}

function webpDimensions(bytes: Buffer): ImageDimensions | null {
  if (bytes.length < 30) return null;
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP") {
    return null;
  }
  const chunk = bytes.toString("ascii", 12, 16);
  if (chunk === "VP8X") {
    const width = 1 + bytes.readUIntLE(24, 3);
    const height = 1 + bytes.readUIntLE(27, 3);
    return { width, height };
  }
  if (chunk === "VP8 ") {
    const width = bytes.readUInt16LE(26) & 0x3fff;
    const height = bytes.readUInt16LE(28) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

/** Reads pixel dimensions from PNG/JPEG/WebP headers without decoding pixels. */
export function imageDimensions(
  bytes: Buffer,
  mimeType: string,
): ImageDimensions | null {
  if (mimeType === "image/png") return pngDimensions(bytes);
  if (mimeType === "image/jpeg") return jpegDimensions(bytes);
  if (mimeType === "image/webp") return webpDimensions(bytes);
  return null;
}
