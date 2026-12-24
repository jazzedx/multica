import { afterEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import { createEditorExtensions } from "../extensions";
import { ensureTrailingParagraph } from "./trailing-paragraph";

const editors: Editor[] = [];

afterEach(() => {
  for (const e of editors.splice(0)) e.destroy();
  document.body.innerHTML = "";
});

function mount(markdown: string) {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    content: markdown,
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
  return editor;
}

describe("ensureTrailingParagraph", () => {
  it("appends a paragraph when the document ends with an image", () => {
    const editor = mount(
      ["【反馈说明】", "", "![image.png](https://example.com/a.png)"].join("\n"),
    );
    expect(editor.state.doc.lastChild?.type.name).toBe("image");

    expect(ensureTrailingParagraph(editor)).toBe(true);

    const { doc } = editor.state;
    expect(doc.lastChild?.type.name).toBe("paragraph");
    expect(doc.childCount).toBe(3);
    expect(doc.child(1).type.name).toBe("image");
    expect(() => doc.check()).not.toThrow();
  });

  it("lets text be appended after the image without touching it", () => {
    const editor = mount(
      ["【反馈说明】", "", "![image.png](https://example.com/a.png)"].join("\n"),
    );
    ensureTrailingParagraph(editor);

    const end = editor.state.doc.content.size;
    editor.commands.setTextSelection(end - 1);
    editor.commands.insertContent("新内容");

    const { doc } = editor.state;
    expect(doc.child(1).type.name).toBe("image");
    expect(doc.child(1).attrs.src).toBe("https://example.com/a.png");
    expect(doc.lastChild?.textContent).toBe("新内容");
    expect(editor.getMarkdown()).toContain("![image.png](https://example.com/a.png)");
    expect(editor.getMarkdown()).toContain("新内容");
  });

  it("lets Enter split the trailing paragraph", () => {
    const editor = mount(
      ["【反馈说明】", "", "![image.png](https://example.com/a.png)"].join("\n"),
    );
    ensureTrailingParagraph(editor);
    const end = editor.state.doc.content.size;
    editor.commands.setTextSelection(end - 1);
    expect(editor.commands.splitBlock()).toBe(true);
    expect(editor.state.doc.lastChild?.type.name).toBe("paragraph");
    expect(editor.state.doc.child(1).type.name).toBe("image");
  });

  it("is a no-op for documents that already end with a textblock", () => {
    const editor = mount("hello");
    const before = editor.state.doc;
    expect(ensureTrailingParagraph(editor)).toBe(false);
    expect(editor.state.doc.eq(before)).toBe(true);
  });

  it("does not add anything to an empty document", () => {
    const editor = mount("");
    expect(ensureTrailingParagraph(editor)).toBe(false);
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.firstChild?.type.name).toBe("paragraph");
  });
});
