/** File types the knowledge base takes as docs. The text is read as Markdown. */
export const DOC_FILE_EXTENSIONS = [".md", ".markdown", ".txt"] as const;

// The server's limits, counted in Unicode code points: docTitleMaxLen in
// server/internal/handler/doc.go and DocContentMaxChars in
// server/internal/fieldlimit.
export const DOC_TITLE_MAX_CHARS = 300;
export const DOC_CONTENT_MAX_CHARS = 262_144;
// fieldlimit.DocLiveMaxChars: longer docs open without live co-editing.
export const DOC_LIVE_MAX_CHARS = 65_536;

// No supported encoding spends more than four bytes on a code point, so a
// larger file is over the limit whatever it holds. The extra four are the BOM.
const DOC_FILE_MAX_BYTES = 4 * DOC_CONTENT_MAX_CHARS + 4;

export type DocFileProblem = "unsupported" | "too_long" | "unreadable";

export type DocFileContent =
  | { ok: true; title: string; content: string }
  | { ok: false; problem: DocFileProblem };

/** Whether `text` has more than `max` code points, without splitting it up. */
export function isLongerThan(text: string, max: number): boolean {
  if (text.length <= max) return false;
  let count = 0;
  for (const _char of text) if (++count > max) return true;
  return false;
}

/** The file name without its extension, cut to what the server accepts. */
export function docTitleFromFileName(name: string): string {
  const dot = name.lastIndexOf(".");
  const base = (dot > 0 ? name.slice(0, dot) : name).trim();
  return Array.from(base).slice(0, DOC_TITLE_MAX_CHARS).join("").trim();
}

function decodeStrict(encoding: string, bytes: Uint8Array): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Text files carry no encoding: trust a UTF-16 byte order mark, then strict
 * UTF-8, then GB18030, which Chinese Windows editors still save. Null when the
 * bytes are not text in any of them.
 */
export function decodeDocText(bytes: Uint8Array): string | null {
  let text: string | null;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = decodeStrict("utf-16le", bytes);
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = decodeStrict("utf-16be", bytes);
  else text = decodeStrict("utf-8", bytes) ?? decodeStrict("gb18030", bytes);
  // A NUL means a binary file with a text extension, or UTF-16 without a mark.
  return text === null || text.includes("\0") ? null : text;
}

export async function readDocFile(file: File): Promise<DocFileContent> {
  const name = file.name.toLowerCase();
  if (!DOC_FILE_EXTENSIONS.some((extension) => name.endsWith(extension))) {
    return { ok: false, problem: "unsupported" };
  }
  if (file.size > DOC_FILE_MAX_BYTES) return { ok: false, problem: "too_long" };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    // A dropped folder, or a file that is gone or locked.
    return { ok: false, problem: "unreadable" };
  }
  const content = decodeDocText(bytes);
  if (content === null) return { ok: false, problem: "unreadable" };
  if (isLongerThan(content, DOC_CONTENT_MAX_CHARS)) return { ok: false, problem: "too_long" };
  return { ok: true, title: docTitleFromFileName(file.name), content };
}
