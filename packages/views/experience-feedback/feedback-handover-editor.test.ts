import { afterEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import { createI18n } from "@multica/core/i18n/react";
import enIssues from "../locales/en/issues.json";
import { buildFeedbackHandoverDescription } from "./feedback-handover";
import type { FeedbackT } from "./feedback-labels";
import { createEditorExtensions } from "../editor/extensions";
import { preprocessMarkdown } from "../editor/utils/preprocess";
import { ensureTrailingParagraph } from "../editor/utils/trailing-paragraph";

// The same i18n shape the handover itself uses.
const t = createI18n("en", { en: { issues: enIssues } }).getFixedT("en", "issues") as FeedbackT;

const IMAGE_URL = "https://example.com/feedback-shot.png";
const IMAGE_MD = `![image.png](${IMAGE_URL})`;

const editors: Editor[] = [];

afterEach(() => {
  for (const e of editors.splice(0)) e.destroy();
  document.body.innerHTML = "";
});

/** Mirrors what the manual-create modal does: preprocess the draft, mount it,
 *  then add the trailing caret paragraph. */
function mountHandover(body: string) {
  const markdown = buildFeedbackHandoverDescription(t, {
    typeKey: "problem",
    sceneLine: "Experience feedback / Experience feedback",
    title: "Configured git token",
    body,
  });
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    content: preprocessMarkdown(markdown, { cdnDomain: "" }),
    contentType: "markdown",
    extensions: createEditorExtensions({
      placeholder: "",
      disableMentions: true,
      enableSlashCommands: false,
      onUploadFileRef: { current: undefined },
      onEnterRef: { current: undefined },
      onSubmitRef: { current: undefined },
    }),
  });
  editors.push(editor);
  ensureTrailingParagraph(editor);
  return editor;
}

describe("feedback handover description with an image body", () => {
  it("parses into a schema-valid document whose image is a top-level block", () => {
    const editor = mountHandover(IMAGE_MD);
    expect(() => editor.state.doc.check()).not.toThrow();

    const images = editor.state.doc.content.content.filter((n) => n.type.name === "image");
    expect(images).toHaveLength(1);
    expect(images[0]!.attrs.src).toBe(IMAGE_URL);
    // Nothing is nested inside a paragraph.
    editor.state.doc.descendants((node) => {
      if (node.type.name === "paragraph") {
        expect(node.content.content.some((c) => c.type.name === "image")).toBe(false);
      }
    });
  });

  it("keeps the image when text is appended at the end", () => {
    const editor = mountHandover(IMAGE_MD);
    const end = editor.state.doc.content.size;
    editor.commands.setTextSelection(end - 1);
    expect(editor.commands.insertContent("新的说明")).toBe(true);

    expect(() => editor.state.doc.check()).not.toThrow();
    const md = editor.getMarkdown();
    expect(md).toContain(IMAGE_MD);
    expect(md).toContain("新的说明");
    const srcs = editor.state.doc.content.content
      .filter((n) => n.type.name === "image")
      .map((n) => n.attrs.src);
    expect(srcs).toEqual([IMAGE_URL]);
  });

  it("allows Enter at the end to start a new line", () => {
    const editor = mountHandover(IMAGE_MD);
    const end = editor.state.doc.content.size;
    editor.commands.setTextSelection(end - 1);
    expect(editor.commands.splitBlock()).toBe(true);
    expect(editor.state.doc.lastChild?.type.name).toBe("paragraph");

    editor.commands.insertContent("second line");
    expect(editor.getMarkdown()).toContain(IMAGE_MD);
    expect(editor.getMarkdown()).toContain("second line");
  });

  it("keeps the image when the body has text followed by an image line", () => {
    // The feedback form's paste handler appends `\n![alt](url)\n` after text.
    const editor = mountHandover(`【反馈说明】文字内容\n${IMAGE_MD}\n`);
    expect(() => editor.state.doc.check()).not.toThrow();
    const srcs = editor.state.doc.content.content
      .filter((n) => n.type.name === "image")
      .map((n) => n.attrs.src);
    expect(srcs).toEqual([IMAGE_URL]);
  });
});
