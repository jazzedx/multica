import { afterEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import { createEditorExtensions } from ".";

/**
 * VTX-158: text copied from another page or app is pasted in the editor's
 * plain input format. Source HTML formatting (headings, bold, lists, inline
 * code, ...) and Markdown source syntax are not applied on paste.
 *
 * These tests drive the production extension list and the real `paste` event,
 * so extension ordering (file upload → plain text paste → markdown paste) is
 * covered too.
 */

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
  document.body.innerHTML = "";
});

function makeProductionEditor(): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);

  return new Editor({
    element,
    extensions: createEditorExtensions({
      placeholder: "",
      disableMentions: true,
      enableSlashCommands: false,
      onUploadFileRef: { current: undefined },
    }),
  });
}

/** Dispatch the real DOM paste so the production event path runs. */
function pasteThroughDom(ed: Editor, text: string, html = ""): void {
  const event = new Event("paste", { bubbles: false, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      files: [],
      getData: (type: string) =>
        type === "text/plain" ? text : type === "text/html" ? html : "",
    },
  });
  ed.view.dom.dispatchEvent(event);
}

interface JsonNode {
  type: string;
  text?: string;
  marks?: { type: string }[];
  content?: JsonNode[];
}

function collect(json: JsonNode, out: JsonNode[] = []): JsonNode[] {
  out.push(json);
  for (const child of json.content ?? []) collect(child, out);
  return out;
}

function collectMarks(json: JsonNode): string[] {
  return collect(json).flatMap((node) =>
    (node.marks ?? []).map((mark) => mark.type),
  );
}

function findFirst(json: JsonNode, type: string): JsonNode | undefined {
  return collect(json).find((node) => node.type === type);
}

describe("plain paste", () => {
  it("pastes rendered heading and bold HTML as plain text", () => {
    editor = makeProductionEditor();
    editor.commands.focus("start");

    const text = "增加功能，打开运行中的任务，自动跳转到当前最新的工作状态位置。";
    const html =
      '<meta charset="utf-8"><h2>增加功能，打开运行中的任务，' +
      "<strong>自动跳转到当前最新的工作状态位置。</strong></h2>";

    pasteThroughDom(editor, text, html);

    const json = editor.getJSON() as JsonNode;
    expect(json.content?.map((node) => node.type)).toEqual(["paragraph"]);
    expect(findFirst(json, "heading")).toBeUndefined();
    expect(collectMarks(json)).toEqual([]);
    expect(editor.getText()).toBe(text);
    expect(editor.getMarkdown().trim()).toBe(text);
  });

  it("flattens list, emphasis and inline code HTML into plain text", () => {
    editor = makeProductionEditor();
    editor.commands.focus("start");

    const text = "Done\nCreated filters.ts\nrun pnpm test";
    const html =
      "<ul>" +
      "<li><strong>Done</strong></li>" +
      "<li>Created <em>filters.ts</em></li>" +
      "</ul>" +
      "<p>run <code>pnpm test</code></p>";

    pasteThroughDom(editor, text, html);

    const json = editor.getJSON() as JsonNode;
    expect(collect(json).filter((node) => node.type === "bulletList")).toEqual([]);
    expect(collect(json).filter((node) => node.type === "listItem")).toEqual([]);
    expect(collectMarks(json)).toEqual([]);
    expect(editor.getText()).toBe(text);
    const markdown = editor.getMarkdown().trim();
    expect(markdown).not.toContain("- ");
    expect(markdown).not.toContain("**");
    expect(markdown).not.toContain("`");
  });

  it("pastes Markdown-looking plain text literally instead of parsing it", () => {
    editor = makeProductionEditor();
    editor.commands.focus("start");

    const text = "# Heading\n\n**bold** and `code`\n\n1. item\n\n| a | b |\n| - | - |";
    pasteThroughDom(editor, text);

    const json = editor.getJSON() as JsonNode;
    expect(findFirst(json, "heading")).toBeUndefined();
    expect(findFirst(json, "orderedList")).toBeUndefined();
    expect(findFirst(json, "table")).toBeUndefined();
    expect(collectMarks(json)).toEqual([]);
    expect(editor.getText()).toBe(text);
    expect(editor.getJSON().content?.every((node) => node.type === "paragraph")).toBe(true);

    // Saved Markdown reopens as the same plain text instead of turning the
    // pasted markers into headings, emphasis, lists or a table.
    const reopened = makeProductionEditor();
    reopened.commands.setContent(editor.getMarkdown(), { contentType: "markdown" });
    expect(reopened.getText()).toBe(text);
    expect(collectMarks(reopened.getJSON() as JsonNode)).toEqual([]);
    expect(findFirst(reopened.getJSON() as JsonNode, "heading")).toBeUndefined();
    expect(findFirst(reopened.getJSON() as JsonNode, "orderedList")).toBeUndefined();
    expect(findFirst(reopened.getJSON() as JsonNode, "table")).toBeUndefined();
    reopened.destroy();
  });

  it("keeps ProseMirror-owned clipboard slices on the native structured path", () => {
    editor = makeProductionEditor();
    editor.commands.focus("start");

    pasteThroughDom(
      editor,
      "**Bold**",
      '<div data-pm-slice="0 0 []"><p><strong>Bold</strong></p></div>',
    );

    expect(editor.getMarkdown().trim()).toBe("**Bold**");
  });

  it("inserts exact text into a code block, including blank lines and fences", () => {
    editor = makeProductionEditor();
    editor.commands.setContent({
      type: "doc",
      content: [{ type: "codeBlock", content: [{ type: "text", text: "x" }] }],
    });
    editor.commands.setTextSelection(2);

    pasteThroughDom(editor, "line1\n\n```\nline2\n```", "<strong>ignored</strong>");

    const json = editor.getJSON() as JsonNode;
    const codeBlock = findFirst(json, "codeBlock");
    expect(codeBlock).toBeDefined();
    const codeText = collect(codeBlock!)
      .map((node) => node.text ?? "")
      .join("");
    expect(codeText).toBe("xline1\n\n```\nline2\n```");
  });

  it("replaces a selection with unmarked plain text", () => {
    editor = makeProductionEditor();
    editor.commands.setContent("**hello** world", { contentType: "markdown" });
    editor.commands.setTextSelection({ from: 1, to: 6 });

    pasteThroughDom(editor, "replaced");

    const json = editor.getJSON() as JsonNode;
    expect(editor.getText()).toBe("replaced world");
    expect(collectMarks(json)).toEqual([]);
  });

  it("does not inherit bold marks when pasting inside formatted text", () => {
    editor = makeProductionEditor();
    editor.commands.setContent("**ab**", { contentType: "markdown" });
    editor.commands.setTextSelection(2);

    pasteThroughDom(editor, "X");

    expect(editor.getText()).toBe("aXb");
    expect(collectMarks(editor.getJSON() as JsonNode)).toEqual(["bold", "bold"]);
  });

  it("keeps URLs inside pasted plain text as plain text", () => {
    editor = makeProductionEditor();
    editor.commands.focus("start");

    pasteThroughDom(editor, "See https://4399.com now");

    expect(editor.getMarkdown().trim()).toBe("See https://4399.com now");
    expect(collectMarks(editor.getJSON() as JsonNode)).toEqual([]);
  });
});
