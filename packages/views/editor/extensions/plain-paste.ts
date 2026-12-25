/**
 * Plain text paste extension — pasted text enters the editor in its uniform
 * input format instead of keeping the source's formatting.
 *
 * External clipboard content (web pages, rendered comments, other apps) often
 * ships rich `text/html` next to `text/plain`. ProseMirror would normally
 * parse that HTML — or markdownPaste would parse the plain text as Markdown —
 * turning copied headings, bold runs, lists, and code into formatted blocks.
 * Instead this extension claims the paste and inserts `text/plain` verbatim:
 * no marks, no block conversion, no Markdown parsing.
 *
 * Contexts it leaves alone:
 * - files (images, dropped attachments) and over-threshold paste-as-file:
 *   the file-upload extension runs first and claims them;
 * - clipboard HTML produced by a ProseMirror editor (`data-pm-slice`): an
 *   in-app copy keeps its structure, so mentions, images and file cards
 *   survive a paste between editors;
 * - code blocks keep exact text verbatim, including blank lines and fences.
 *
 * Ordering matters in `createEditorExtensions`: Tiptap consults extensions
 * from the end of the array, so this sits before `createFileUploadExtension`
 * (file upload still wins) and after `createMarkdownPasteExtension` (this
 * extension runs first for plain text, so markdownPaste sees only what is
 * left).
 */
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

function normalizePastedText(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/**
 * Mark the transaction as the commit of a paste. `paste: true` is what
 * downstream plugins read to tell pasted text from typing (issue identifier
 * autolink, for one). `uiEvent: "paste"` is deliberately NOT set: Tiptap's
 * paste rules key off it and would turn Markdown syntax inside the pasted text
 * (`**bold**`, `` `code` ``, URLs, ...) back into marks — exactly the source
 * formatting this extension exists to drop.
 */
function dispatchPaste(view: EditorView, tr: Transaction): void {
  view.dispatch(tr.setMeta("paste", true));
}

function insertPlainText(view: EditorView, text: string): void {
  const { state } = view;
  const node = state.schema.text(text);
  // `inheritMarks = false`: the pasted text must not pick up bold/italic or
  // stored marks from where the caret happens to sit.
  dispatchPaste(view, state.tr.replaceSelectionWith(node, false));
}

/**
 * Escape Markdown block syntax at the start of every line of a text node.
 *
 * Tiptap's Markdown serializer escapes inline syntax (`*`, `` ` ``, `[`, ...)
 * but leaves block-leading markers alone: a plain-text paragraph reading
 * `# Heading` or `1. item` would serialize as a heading or list and change
 * shape the next time the content loads. Escaping those leading markers (and
 * table pipes) keeps pasted plain text literal across save / reopen. Real
 * headings and lists are node types and render their markers themselves, so
 * they are unaffected.
 */
function escapeBlockMarkdownAtLineStarts(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      let out = line.replace(
        /^([ \t]{0,3})(#{1,6})(?=[ \t]|$)/,
        "$1\\$2",
      );
      // Bullet list and thematic break (`-`, `---`, `- - -`).
      out = out.replace(
        /^([ \t]{0,3})(-)(?=[ \t]|$|-|[ \t]*-[ \t]*-)/,
        "$1\\$2",
      );
      out = out.replace(/^([ \t]{0,3})(\+)(?=[ \t]|$)/, "$1\\$2");
      // Ordered list (`1. item`, `1) item`).
      out = out.replace(
        /^([ \t]{0,3}\d{1,9})([.)])(?=[ \t]|$)/,
        "$1\\$2",
      );
      // Setext heading underline.
      out = out.replace(/^([ \t]{0,3})(=+)([ \t]*)$/, "$1\\$2$3");
      return out;
    })
    .join("\n")
    .replace(/\|/g, "\\|");
}

type MarkdownEscaper = {
  escapeMarkdownSyntax?: (text: string) => string;
};

function installPlainTextEscaping(editor: Editor): void {
  const manager = (editor as unknown as { markdown?: MarkdownEscaper }).markdown;
  if (!manager || typeof manager.escapeMarkdownSyntax !== "function") return;
  const original = manager.escapeMarkdownSyntax.bind(manager);
  manager.escapeMarkdownSyntax = (text: string) =>
    escapeBlockMarkdownAtLineStarts(original(text));
}

export function createPlainPasteExtension() {
  return Extension.create({
    name: "plainPaste",
    onBeforeCreate() {
      // Markdown's own onBeforeCreate has already installed `editor.markdown`
      // by the time this listener runs (Markdown precedes plainPaste in
      // createEditorExtensions).
      installPlainTextEscaping(this.editor);
    },
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey("plainPaste"),
          props: {
            handlePaste(view, event) {
              const clipboard = event.clipboardData;
              if (!clipboard) return false;

              // Clipboard files (screenshots, copied images/files) belong to
              // the file-upload extension, which runs before this one.
              if (clipboard.files?.length) return false;

              const text = clipboard.getData("text/plain");
              if (!text) return false;

              const html = clipboard.getData("text/html");
              if (html && html.includes("data-pm-slice")) return false;

              insertPlainText(view, normalizePastedText(text));
              return true;
            },
          },
        }),
      ];
    },
  });
}
