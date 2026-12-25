import type { Editor } from "@tiptap/core";

/**
 * Make sure a document that ends in a non-text block (an image, a file card,
 * a horizontal rule, …) has an empty paragraph after it.
 *
 * A block atom at the very end leaves no position for a text caret: clicking
 * below it resolves to a NodeSelection on the node, and the next keystroke
 * replaces the whole image. That was the second half of VTX-377 — a handover
 * description ended with a pasted screenshot, and pressing Enter/typing at the
 * end wiped it instead of appending a line.
 *
 * Only appends a paragraph when the last top-level child cannot hold a text
 * cursor, so ordinary content is untouched. Kept off the undo stack (this is
 * parsed-content normalization, not a user edit).
 *
 * Returns true when a paragraph was appended.
 */
export function ensureTrailingParagraph(editor: Editor): boolean {
  if (editor.isDestroyed) return false;

  const { state } = editor;
  const { doc, schema } = state ?? {};
  const last = doc?.lastChild;
  const paragraph = schema?.nodes?.paragraph;
  if (!last || !paragraph || last.isTextblock) return false;

  const tr = state.tr
    .insert(doc.content.size, paragraph.create())
    .setMeta("addToHistory", false);
  editor.view.dispatch(tr);
  return true;
}
