import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { FeedbackRichEditorField } from "./feedback-rich-editor-field";

vi.mock("@multica/core/api", () => ({ api: {} }));
vi.mock("@multica/core/hooks/use-file-upload", () => ({
  useFileUpload: () => ({ uploadWithToast: vi.fn(), uploading: false }),
}));
// The real editor root is `flex-1` and `min-h-full`: it only fills a parent
// that is itself a flex column.
vi.mock("../editor", () => ({
  ContentEditor: () => <div data-testid="editor-root" className="flex min-h-full flex-1 flex-col" />,
}));

afterEach(cleanup);

describe("FeedbackRichEditorField", () => {
  // jsdom has no layout, so this pins the one property the fill depends on.
  it("lays the editing surface out as a column so the editor fills the box", () => {
    renderWithI18n(<FeedbackRichEditorField value="" onChange={vi.fn()} className="min-h-40" />, { locale: "en" });
    const surface = screen.getByTestId("feedback-editor-surface");
    expect(surface.contains(screen.getByTestId("editor-root"))).toBe(true);
    expect(surface.className.split(/\s+/)).toEqual(expect.arrayContaining(["flex", "flex-col", "flex-1"]));
  });
});
