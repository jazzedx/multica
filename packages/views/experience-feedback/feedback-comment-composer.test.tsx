import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { FeedbackCommentComposer } from "./feedback-comment-composer";
import { FEEDBACK_COMMENT_MAX_IMAGE_BYTES } from "./feedback-errors";

const editorProps = vi.fn();
const upload = vi.fn();
const deleteAttachment = vi.fn();

vi.mock("@multica/core/paths", () => ({
  useCurrentWorkspace: () => ({ id: "ws-1" }),
}));
vi.mock("@multica/core/api", () => ({
  api: {
    deleteAttachment: (...args: unknown[]) => deleteAttachment(...args),
  },
}));
vi.mock("@multica/core/hooks/use-file-upload", () => ({
  useFileUpload: () => ({ upload, uploadWithToast: upload, uploading: false }),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("../editor", () => ({
  ContentEditor: (props: {
    value: string;
    onUpdate: (next: string) => void;
    onSubmit: () => void;
    onUploadFile?: (file: File) => Promise<unknown>;
    onUploadingChange?: (uploading: boolean) => void;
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
  upload.mockReset();
  deleteAttachment.mockReset();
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

function uploadedImage(id: string, filename = "shot.png") {
  return {
    id,
    workspace_id: "ws-1",
    issue_id: null,
    comment_id: null,
    chat_session_id: null,
    chat_message_id: null,
    uploader_type: "member",
    uploader_id: "u-1",
    filename,
    url: `/api/attachments/${id}/download`,
    download_url: `/api/attachments/${id}/download`,
    markdown_url: `/api/attachments/${id}/download`,
    link: `/api/attachments/${id}/download`,
    markdownLink: `/api/attachments/${id}/download`,
    content_type: "image/png",
    size_bytes: 4,
    created_at: "2026-01-01T00:00:00Z",
  };
}

describe("FeedbackCommentComposer", () => {
  it("mounts the rich editor with a people-only mention picker and image upload wiring", () => {
    renderComposer();
    expect(screen.getByLabelText("feedback-comment-editor")).toBeInTheDocument();
    expect(editorProps).toHaveBeenCalledWith(
      expect.objectContaining({
        mentionMembersOnly: true,
        mentionHideGuests: true,
        onUploadFile: expect.any(Function),
      }),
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

  it("binds the uploaded image id to the comment and renders its markdown", async () => {
    upload.mockResolvedValue(uploadedImage("att-1"));
    const all = renderComposer();
    const props = editorProps.mock.calls.at(-1)![0] as {
      onUploadFile: (file: File) => Promise<unknown>;
    };
    let result: unknown;
    await act(async () => {
      result = await props.onUploadFile(new File(["png"], "shot.png", { type: "image/png" }));
    });
    expect(result).toMatchObject({ id: "att-1" });

    fireEvent.change(screen.getByLabelText("feedback-comment-editor"), {
      target: { value: "see ![shot](/api/attachments/att-1/download)" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(all.onSubmit).toHaveBeenCalledWith("see ![shot](/api/attachments/att-1/download)", ["att-1"]);
  });

  it("rejects non-images and oversized images before uploading", async () => {
    renderComposer();
    const props = editorProps.mock.calls.at(-1)![0] as {
      onUploadFile: (file: File) => Promise<unknown>;
    };
    expect(await props.onUploadFile(new File(["x"], "note.txt", { type: "text/plain" }))).toBeNull();
    expect(
      await props.onUploadFile(
        { name: "big.png", type: "image/png", size: FEEDBACK_COMMENT_MAX_IMAGE_BYTES + 1 } as File,
      ),
    ).toBeNull();
    expect(upload).not.toHaveBeenCalled();
  });
});
