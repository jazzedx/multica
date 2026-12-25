// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  DOC_CONTENT_MAX_CHARS,
  decodeDocText,
  docTitleFromFileName,
  readDocFile,
} from "./read-doc-file";

const utf8 = (text: string) => new TextEncoder().encode(text);

describe("decodeDocText", () => {
  it("reads UTF-8 with or without a byte order mark", () => {
    expect(decodeDocText(utf8("# 发布手册"))).toBe("# 发布手册");
    expect(decodeDocText(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8("hi")]))).toBe("hi");
  });

  it("reads UTF-16 in the byte order its mark names", () => {
    expect(decodeDocText(new Uint8Array([0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65]))).toBe("中文");
    expect(decodeDocText(new Uint8Array([0xfe, 0xff, 0x4e, 0x2d, 0x65, 0x87]))).toBe("中文");
  });

  it("falls back to GB18030 for text that is not UTF-8", () => {
    expect(decodeDocText(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]))).toBe("中文");
  });

  it("refuses bytes that are not text", () => {
    expect(decodeDocText(new Uint8Array([0xff, 0xff, 0xff]))).toBeNull();
    expect(decodeDocText(new Uint8Array([0x50, 0x4b, 0x00, 0x00]))).toBeNull();
  });
});

describe("docTitleFromFileName", () => {
  it("drops only the last extension", () => {
    expect(docTitleFromFileName("release.v2.md")).toBe("release.v2");
    expect(docTitleFromFileName(".md")).toBe(".md");
  });

  it("cuts to 300 code points without splitting a character", () => {
    expect(docTitleFromFileName(`${"🙂".repeat(301)}.md`)).toBe("🙂".repeat(300));
  });
});

describe("readDocFile", () => {
  it("accepts the three extensions in any case and nothing else", async () => {
    for (const name of ["a.md", "a.markdown", "A.TXT"]) {
      expect(await readDocFile(new File(["x"], name))).toMatchObject({ ok: true, content: "x" });
    }
    expect(await readDocFile(new File(["x"], "a.docx"))).toEqual({ ok: false, problem: "unsupported" });
  });

  it("counts the content limit in code points, as the server does", async () => {
    expect((await readDocFile(new File(["🙂".repeat(DOC_CONTENT_MAX_CHARS)], "a.md"))).ok).toBe(true);
    expect(await readDocFile(new File(["a".repeat(DOC_CONTENT_MAX_CHARS + 1)], "a.md"))).toEqual({
      ok: false, problem: "too_long",
    });
  });

  it("does not read a file that is too large in any encoding", async () => {
    const file = new File([], "a.md");
    Object.defineProperty(file, "size", { value: 4 * DOC_CONTENT_MAX_CHARS + 5 });
    file.arrayBuffer = () => { throw new Error("read"); };
    expect(await readDocFile(file)).toEqual({ ok: false, problem: "too_long" });
  });

  it("reports a file that cannot be opened", async () => {
    const file = new File(["x"], "folder.md");
    file.arrayBuffer = () => Promise.reject(new DOMException("gone", "NotFoundError"));
    expect(await readDocFile(file)).toEqual({ ok: false, problem: "unreadable" });
  });
});
