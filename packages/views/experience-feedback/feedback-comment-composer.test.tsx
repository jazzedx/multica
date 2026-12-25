import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { FeedbackCommentComposer } from "./feedback-comment-composer";

const editorProps = vi.fn();

vi.mock("@multica/core/paths", () => ({
  useCurrentWorkspace: () => ({ id: "ws-1" }),
}));
vi.mock("../editor", () => ({
  ContentEditor: (props: {
    value: string;
    onUpdate: (next: string) => void;
    onSubmit: () => void;
    mentionMembersOnly?: boolean;
  }) => {
    editorProps(props);
    return (
      <textarea
        aria-label="feedback-comment-editor"
        value={props.value}
        onChange={(e) => props.onUpdate(e.target.value)}
      />
    );
  },
}));

afterEach(() => {
  cleanup();
  editorProps.mockClear();
});

function renderComposer(props: Partial<React.ComponentProps<typeof FeedbackCommentComposer>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const all = {
    value: "",
    onChange: vi.fn(),
    onSubmit: vi.fn(),
    ...props,
  };
  function Host() {
    const [value, setValue] = useState(all.value);
    return (
      <FeedbackCommentComposer
        {...all}
        value={value}
        onChange={(next) => {
          setValue(next);
          all.onChange(next);
        }}
      />
    );
  }
  renderWithI18n(
    <QueryClientProvider client={client}>
      <Host />
    </QueryClientProvider>,
    { locale: "en" },
  );
  return all;
}

describe("FeedbackCommentComposer", () => {
  it("mounts the rich editor with a people-only mention picker", () => {
    renderComposer();
    expect(screen.getByLabelText("feedback-comment-editor")).toBeInTheDocument();
    expect(editorProps).toHaveBeenCalledWith(
      expect.objectContaining({ mentionMembersOnly: true, mentionHideGuests: true }),
    );
  });

  it("sends the typed markdown and ignores an empty draft", () => {
    const all = renderComposer();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(all.onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("feedback-comment-editor"), {
      target: { value: "[@Li Ran](mention://member/u-1) please follow" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(all.onSubmit).toHaveBeenCalledWith("[@Li Ran](mention://member/u-1) please follow");
  });
});
