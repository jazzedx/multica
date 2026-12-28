import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@multica/core/i18n/react";
import type { UploadResult } from "@multica/core/hooks/use-file-upload";
import enCommon from "../../locales/en/common.json";
import enChat from "../../locales/en/chat.json";
import enEditor from "../../locales/en/editor.json";
import enIssues from "../../locales/en/issues.json";

const mockApiUploadFile = vi.hoisted(() => vi.fn());
const mockToastInfo = vi.hoisted(() => vi.fn());
const insertMarkdownSpy = vi.hoisted(() => vi.fn());
const editorState = vi.hoisted(() => ({ cleared: 0 }));

vi.mock("@multica/core/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/platform")>()),
  getCurrentWsId: () => "ws-1",
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { info: mockToastInfo, error: vi.fn(), success: vi.fn() }),
}));

vi.mock("@multica/core/api", () => ({
  api: { uploadFile: mockApiUploadFile },
}));

vi.mock("../../editor", async () => ({
  ...(await vi.importActual<typeof import("../../editor/use-upload-gate")>("../../editor/use-upload-gate")),
  ...(await vi.importActual<typeof import("../../editor/use-composer-submit")>("../../editor/use-composer-submit")),
  useFileDropZone: () => ({ isDragOver: false, dropZoneProps: {} }),
  FileDropOverlay: () => null,
  ContentEditor: forwardRef(function MockContentEditor(
    props: {
      defaultValue?: string;
      value?: string;
      onUpdate?: (md: string) => void;
      placeholder?: string;
      onUploadingChange?: (uploading: boolean) => void;
    },
    ref: React.Ref<unknown>,
  ) {
    const { defaultValue, value, onUpdate, placeholder } = props;
    const valueRef = useRef<string>(value ?? defaultValue ?? "");
    useEffect(() => {
      if (value !== undefined) valueRef.current = value;
    }, [value]);
    useImperativeHandle(ref, () => ({
      getMarkdown: () => valueRef.current,
      clearContent: () => {
        editorState.cleared += 1;
        valueRef.current = "";
      },
      blur: () => {},
      focus: () => {},
      uploadFile: async () => undefined as UploadResult | undefined,
      hasActiveUploads: () => false,
      insertUploadPlaceholder: () => true,
      settleUploadPlaceholder: () => false,
      insertMarkdownAtEnd: (md: string) => {
        insertMarkdownSpy(md);
        valueRef.current = `${valueRef.current}\n\n${md}`.trim();
        onUpdate?.(valueRef.current);
        return true;
      },
      flushPendingUpdate: () => null,
      adoptContent: () => {},
    }));
    return (
      <textarea
        data-testid="editor"
        defaultValue={value ?? defaultValue}
        placeholder={placeholder}
        onChange={(e) => {
          valueRef.current = e.target.value;
          onUpdate?.(e.target.value);
        }}
      />
    );
  }),
}));

vi.mock("../../projects/components/project-picker", () => ({
  ProjectPicker: () => null,
}));

vi.mock("@multica/core/chat", () => {
  const state = {
    activeSessionId: null as string | null,
    selectedAgentId: "agent-1",
    inputDrafts: {} as Record<string, string>,
    inputDraftAttachments: {} as Record<string, unknown[]>,
    setInputDraft: vi.fn(),
    appendToInputDraft: vi.fn(),
    setInputDraftAttachments: vi.fn(),
    addInputDraftAttachment: vi.fn(),
    addInputDraftUpload: vi.fn(),
    settleInputDraftUpload: vi.fn(),
    failInputDraftUpload: vi.fn(),
    removeInputDraftUpload: vi.fn(),
    clearInputDraft: vi.fn(),
  };
  return {
    DRAFT_NEW_SESSION: "__draft_new__",
    useChatStore: Object.assign(
      (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
      { getState: () => state },
    ),
  };
});

import { ChatInput } from "./chat-input";
import { useChatStore } from "@multica/core/chat";

const TEST_RESOURCES = { en: { common: enCommon, chat: enChat, editor: enEditor, issues: enIssues } };
const beamSelector = ".border-beam-ring";

beforeEach(() => {
  editorState.cleared = 0;
  const state = useChatStore.getState() as unknown as {
    activeSessionId: string | null;
    inputDrafts: Record<string, string>;
    inputDraftAttachments: Record<string, unknown[]>;
    setInputDraft: ReturnType<typeof vi.fn>;
    clearInputDraft: ReturnType<typeof vi.fn>;
  };
  state.activeSessionId = null;
  state.inputDrafts = {};
  state.inputDraftAttachments = {};
  state.setInputDraft.mockClear();
  state.setInputDraft.mockImplementation((key: string, value: string) => {
    state.inputDrafts[key] = value;
  });
  state.clearInputDraft.mockClear();
  state.clearInputDraft.mockImplementation((key: string) => {
    delete state.inputDrafts[key];
  });
});

function renderInput(props: Partial<React.ComponentProps<typeof ChatInput>> = {}) {
  const onSend = props.onSend ?? vi.fn(() => true);
  const view = render(
    <I18nProvider locale="en" resources={TEST_RESOURCES}>
      <ChatInput onSend={onSend} uploadEnabled agentName="Multica" {...props} />
    </I18nProvider>,
  );
  return { onSend, ...view };
}

describe("ChatInput wakeup beam", () => {
  it("renders the brand beam and dismiss button only when active", () => {
    const { container, unmount } = renderInput({
      wakeupBeam: { active: true, onDismiss: vi.fn() },
    });
    const ring = container.querySelector(beamSelector);
    expect(ring).not.toBeNull();
    expect(ring?.getAttribute("data-variant")).toBe("brand");
    const dismiss = screen.getByRole("button", { name: "Dismiss wakeup highlight" });
    expect(dismiss.tagName).toBe("BUTTON");
    expect(dismiss.getAttribute("tabindex")).not.toBe("-1");
    unmount();

    const inactive = renderInput({ wakeupBeam: { active: false, onDismiss: vi.fn() } });
    expect(inactive.container.querySelector(beamSelector)).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss wakeup highlight" })).toBeNull();
    inactive.unmount();

    const omitted = renderInput();
    expect(omitted.container.querySelector(beamSelector)).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss wakeup highlight" })).toBeNull();
  });

  it("does not depend on the running state", () => {
    const inactiveRunning = renderInput({ isRunning: true, wakeupBeam: { active: false, onDismiss: vi.fn() } });
    expect(inactiveRunning.container.querySelector(beamSelector)).toBeNull();
    inactiveRunning.unmount();

    const activeIdle = renderInput({ isRunning: false, wakeupBeam: { active: true, onDismiss: vi.fn() } });
    expect(activeIdle.container.querySelector(beamSelector)).not.toBeNull();
  });

  it("calls onDismiss when the dismiss button is clicked", () => {
    const onDismiss = vi.fn();
    renderInput({ wakeupBeam: { active: true, onDismiss } });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss wakeup highlight" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("calls onSendAccepted only when onSend accepts the message", async () => {
    const onSend = vi.fn()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const onSendAccepted = vi.fn();
    renderInput({ onSend, onSendAccepted });
    const editor = screen.getByTestId("editor");
    fireEvent.change(editor, { target: { value: "hello" } });
    const send = screen.getByRole("button", { name: "Send" });
    fireEvent.click(send);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSendAccepted).not.toHaveBeenCalled();

    fireEvent.change(editor, { target: { value: "hello again" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onSendAccepted).toHaveBeenCalledTimes(1));
  });
});
