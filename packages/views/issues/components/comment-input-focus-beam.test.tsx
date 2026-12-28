import { forwardRef, useEffect, useImperativeHandle, useState, type Ref } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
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
  vi.useFakeTimers({ shouldAdvanceTime: true });
  apiListQuickActions.mockResolvedValue([]);
  apiListAgents.mockResolvedValue([]);
  apiListSquads.mockResolvedValue([]);
  apiListMembers.mockResolvedValue([]);
  apiPreviewCommentTriggers.mockResolvedValue({ blocked: [], has_all_members_mention: false });
  apiGetIssue.mockResolvedValue(null);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("CommentInput focus beam", () => {
  it("does not light before any focus or click", () => {
    const { container } = renderCommentInput({ focusBeam: true });
    expect(container.querySelector(beamSelector)).toBeNull();
  });

  it("does not light when focusBeam is omitted", () => {
    const { container } = renderCommentInput();
    const composer = container.querySelector("[data-mc='comment-composer']")!;
    fireEvent.pointerDown(composer);
    expect(container.querySelector(beamSelector)).toBeNull();
  });

  it("lights on focus and extinguishes after 10 seconds", () => {
    const { container } = renderCommentInput({ focusBeam: true });
    const composer = container.querySelector("[data-mc='comment-composer']")!;
    act(() => {
      fireEvent.pointerDown(composer);
    });
    const ring = container.querySelector(beamSelector);
    expect(ring).not.toBeNull();
    expect(ring?.getAttribute("data-variant")).toBe("brand");

    act(() => { vi.advanceTimersByTime(9999); });
    expect(container.querySelector(beamSelector)).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(container.querySelector(beamSelector)).toBeNull();
  });

  it("restarts the 10 second timer on repeated focus or click", () => {
    const { container } = renderCommentInput({ focusBeam: true });
    const composer = container.querySelector("[data-mc='comment-composer']")!;
    act(() => { fireEvent.pointerDown(composer); });
    act(() => { vi.advanceTimersByTime(6000); });
    act(() => { fireEvent.pointerDown(composer); });
    act(() => { vi.advanceTimersByTime(6000); });
    expect(container.querySelector(beamSelector)).not.toBeNull();
    act(() => { vi.advanceTimersByTime(4000); });
    expect(container.querySelector(beamSelector)).toBeNull();
  });

  it("stays lit after blur until the timer ends", () => {
    const { container } = renderCommentInput({ focusBeam: true });
    const composer = container.querySelector("[data-mc='comment-composer']")!;
    act(() => { fireEvent.pointerDown(composer); });
    act(() => { fireEvent.focusOut(composer); });
    act(() => { vi.advanceTimersByTime(5000); });
    expect(container.querySelector(beamSelector)).not.toBeNull();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(container.querySelector(beamSelector)).toBeNull();
  });

  it("shows no dismiss button for the focus beam", () => {
    const { container } = renderCommentInput({ focusBeam: true });
    const composer = container.querySelector("[data-mc='comment-composer']")!;
    act(() => { fireEvent.pointerDown(composer); });
    expect(container.querySelector(beamSelector)).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss wakeup highlight" })).toBeNull();
  });

  it("keeps the wakeup beam after the focus timer ends", () => {
    const onDismiss = vi.fn();
    const { container } = renderCommentInput({
      focusBeam: true,
      wakeupBeam: { active: true, onDismiss },
    });
    const composer = container.querySelector("[data-mc='comment-composer']")!;
    act(() => { fireEvent.pointerDown(composer); });
    const dismiss = screen.getByRole("button", { name: "Dismiss wakeup highlight" });
    act(() => { vi.advanceTimersByTime(10000); });
    expect(container.querySelector(beamSelector)).not.toBeNull();
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => { fireEvent.click(dismiss); });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("does not light the focus beam when the wakeup dismiss button is clicked", () => {
    const onDismiss = vi.fn();
    function Controlled() {
      const [active, setActive] = useState(true);
      return (
        <CommentInput
          issueId="issue-1"
          onSubmit={vi.fn().mockResolvedValue("comment-1")}
          focusBeam
          wakeupBeam={{
            active,
            onDismiss: () => {
              onDismiss();
              setActive(false);
            },
          }}
        />
      );
    }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = renderWithI18n(
      <QueryClientProvider client={queryClient}>
        <Controlled />
      </QueryClientProvider>,
    );
    const dismiss = screen.getByRole("button", { name: "Dismiss wakeup highlight" });
    act(() => { fireEvent.pointerDown(dismiss); });
    act(() => { fireEvent.click(dismiss); });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(container.querySelector(beamSelector)).toBeNull();
  });
});
