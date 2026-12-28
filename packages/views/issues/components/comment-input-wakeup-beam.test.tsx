import { forwardRef, useEffect, useImperativeHandle, useState, type Ref } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { UploadResult } from "@multica/core/hooks/use-file-upload";
import { renderWithI18n } from "../../test/i18n";
import { CommentInput } from "./comment-input";

const apiUploadFile = vi.hoisted(() => vi.fn());
const apiListWorkspaces = vi.hoisted(() => vi.fn());
const apiListQuickActions = vi.hoisted(() => vi.fn());
const apiGetIssue = vi.hoisted(() => vi.fn());
const apiListAgents = vi.hoisted(() => vi.fn());
const apiListSquads = vi.hoisted(() => vi.fn());
const apiListMembers = vi.hoisted(() => vi.fn());
const apiPreviewCommentTriggers = vi.hoisted(() => vi.fn());
const apiListTasksByIssue = vi.hoisted(() => vi.fn());
const apiCancelTask = vi.hoisted(() => vi.fn());

vi.mock("@multica/core/auth", () => ({
  useAuthStore: { getState: () => ({ user: { id: "user-1" } }) },
}));

vi.mock("@multica/core/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/permissions")>()),
  useIsGuest: () => false,
}));

vi.mock("@multica/core/api", () => ({
  api: {
    getBaseUrl: () => "https://api.example.test",
    uploadFile: apiUploadFile,
    listWorkspaces: apiListWorkspaces,
    listQuickActions: apiListQuickActions,
    getIssue: apiGetIssue,
    listAgents: apiListAgents,
    listSquads: apiListSquads,
    listMembers: apiListMembers,
    previewCommentTriggers: apiPreviewCommentTriggers,
    listTasksByIssue: apiListTasksByIssue,
    cancelTask: apiCancelTask,
  },
}));

vi.mock("../../common/actor-avatar", () => ({
  ActorAvatar: () => <span data-testid="actor-avatar" />,
  AgentStatusDot: () => null,
}));

vi.mock("@multica/core/agents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/agents")>()),
  useAgentPresenceDetail: () => "loading",
}));

vi.mock("../../editor", async () => ({
  ...(await vi.importActual<typeof import("../../editor/use-lazy-editor")>("../../editor/use-lazy-editor")),
  ...(await vi.importActual<typeof import("../../editor/use-upload-gate")>("../../editor/use-upload-gate")),
  ...(await vi.importActual<typeof import("../../editor/use-composer-submit")>("../../editor/use-composer-submit")),
  useEditorUpload: () => ({ uploadWithToast: vi.fn(), upload: vi.fn(), uploading: false }),
  useFileDropZone: () => ({ isDragOver: false, dropZoneProps: {} }),
  FileDropOverlay: () => null,
  ContentEditor: forwardRef(function MockContentEditor(
    { value, onUpdate, placeholder, onReady }: {
      value?: string;
      onUpdate?: (markdown: string) => void;
      placeholder?: string;
      onReady?: () => void;
    },
    ref: Ref<unknown>,
  ) {
    const [editorValue, setEditorValue] = useState(value ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { onReady?.(); }, []);
    useImperativeHandle(ref, () => ({
      getMarkdown: () => editorValue,
      flushPendingUpdate: () => null,
      clearContent: () => setEditorValue(""),
      focus: () => {},
      focusAtCoords: () => {},
      blur: () => {},
      uploadFile: async () => undefined as UploadResult | undefined,
      hasActiveUploads: () => false,
      insertUploadPlaceholder: () => true,
      settleUploadPlaceholder: () => false,
      insertMarkdownAtEnd: () => false,
    }));
    return (
      <textarea
        data-testid="editor"
        value={editorValue}
        placeholder={placeholder}
        onChange={(event) => {
          setEditorValue(event.target.value);
          onUpdate?.(event.target.value);
        }}
      />
    );
  }),
}));

function renderCommentInput(props: Partial<React.ComponentProps<typeof CommentInput>> = {}) {
  const onSubmit = props.onSubmit ?? vi.fn().mockResolvedValue("comment-1");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = renderWithI18n(
    <QueryClientProvider client={queryClient}>
      <CommentInput issueId="issue-1" onSubmit={onSubmit} {...props} />
    </QueryClientProvider>,
  );
  return { ...view, onSubmit };
}

const beamSelector = ".border-beam-ring";

beforeEach(() => {
  apiListQuickActions.mockResolvedValue([]);
  apiListAgents.mockResolvedValue([]);
  apiListSquads.mockResolvedValue([]);
  apiListMembers.mockResolvedValue([]);
  apiPreviewCommentTriggers.mockResolvedValue({ blocked: [], has_all_members_mention: false });
  apiGetIssue.mockResolvedValue(null);
});

describe("CommentInput wakeup beam", () => {
  it("renders the brand beam and dismiss button only when active", () => {
    const { container, unmount } = renderCommentInput({
      wakeupBeam: { active: true, onDismiss: vi.fn() },
    });
    const ring = container.querySelector(beamSelector);
    expect(ring).not.toBeNull();
    expect(ring?.getAttribute("data-variant")).toBe("brand");
    const dismiss = screen.getByRole("button", { name: "Dismiss wakeup highlight" });
    expect(dismiss.tagName).toBe("BUTTON");
    expect(dismiss.getAttribute("tabindex")).not.toBe("-1");
    unmount();

    const inactive = renderCommentInput({ wakeupBeam: { active: false, onDismiss: vi.fn() } });
    expect(inactive.container.querySelector(beamSelector)).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss wakeup highlight" })).toBeNull();
    inactive.unmount();

    const omitted = renderCommentInput();
    expect(omitted.container.querySelector(beamSelector)).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss wakeup highlight" })).toBeNull();
  });

  it("calls onDismiss when the dismiss button is clicked", () => {
    const onDismiss = vi.fn();
    renderCommentInput({ wakeupBeam: { active: true, onDismiss } });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss wakeup highlight" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("calls onAccepted only after the server accepts the comment", async () => {
    const onAccepted = vi.fn();
    const onSubmit = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce("comment-2");
    const { container } = renderCommentInput({
      wakeupBeam: { active: true, onDismiss: vi.fn() },
      onAccepted,
      onSubmit,
    });
    fireEvent.click(screen.getByTestId("comment-composer-shell"));
    const editor = await screen.findByTestId("editor");
    fireEvent.change(editor, { target: { value: "hello" } });
    const send = screen.getByRole("button", { name: "Send" });
    fireEvent.click(send);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onAccepted).not.toHaveBeenCalled();
    expect(container.querySelector(beamSelector)).not.toBeNull();

    fireEvent.change(editor, { target: { value: "hello again" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledWith("comment-2"));
  });
});
