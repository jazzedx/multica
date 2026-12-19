import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configStore } from "@multica/core/config";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { FeedbackEntryModal } from "./feedback-entry";
import { opensFeedbackHub } from "./feedback-hub-entry";

const push = vi.hoisted(() => vi.fn());
const viewer = vi.hoisted(() => ({ guest: false }));
vi.mock("@multica/core/permissions", () => ({ useIsGuest: () => viewer.guest }));
vi.mock("../navigation", () => ({ useOptionalNavigation: () => ({ push }) }));
vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/paths")>()),
  useCurrentWorkspace: () => ({ id: "ws-1", slug: "acme" }),
  useWorkspacePaths: () => ({ feedback: () => "/acme/feedback" }),
}));
vi.mock("./feedback", () => ({
  FeedbackModal: ({ data }: { data: Record<string, unknown> | null }) => (
    <div role="dialog">upstream-feedback {data ? JSON.stringify(data) : ""}</div>
  ),
}));
vi.mock("../experience-feedback/feedback-create-dialog", () => ({
  FeedbackCreateDialog: ({
    open,
    workspaceId,
    onOpenChange,
    onExisting,
    onOpenChangeComplete,
  }: {
    open: boolean;
    workspaceId: string;
    onOpenChange: (open: boolean) => void;
    onExisting: (ref: string) => void;
    onOpenChangeComplete?: (open: boolean) => void;
  }) =>
    open ? (
      <div role="dialog">
        hub-create {workspaceId}
        <button onClick={() => onOpenChange(false)}>cancel</button>
        <button onClick={() => onExisting("VERT-BUG-3")}>open-existing</button>
        <button onClick={() => onOpenChangeComplete?.(false)}>close-done</button>
      </div>
    ) : null,
}));

afterEach(() => {
  configStore.getState().setFeatureFlags({});
  push.mockReset();
  viewer.guest = false;
});

describe("opensFeedbackHub", () => {
  it("routes only plain opens to the hub, and only with the flag on", () => {
    expect(opensFeedbackHub(false, null)).toBe(false);
    expect(opensFeedbackHub(true, null)).toBe(true);
    expect(opensFeedbackHub(true, undefined)).toBe(true);
    expect(opensFeedbackHub(true, { kind: "bug", context: {} })).toBe(false);
  });
});

describe("FeedbackEntryModal", () => {
  it("is the upstream feedback modal when the feedback hub is off", () => {
    render(<FeedbackEntryModal open onClose={() => {}} data={null} />);
    expect(screen.getByRole("dialog")).toHaveTextContent("upstream-feedback");
  });

  it("opens the hub's create dialog when the feedback hub is on", () => {
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    const onClose = vi.fn();
    render(<FeedbackEntryModal open onClose={onClose} data={null} />);
    expect(screen.getByRole("dialog")).toHaveTextContent("hub-create ws-1");
    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("tells the modal registry when the hub dialog has finished closing", () => {
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    const onOpenChangeComplete = vi.fn();
    render(
      <FeedbackEntryModal open onClose={() => {}} onOpenChangeComplete={onOpenChangeComplete} data={null} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "close-done" }));
    expect(onOpenChangeComplete).toHaveBeenCalledWith(false);
  });

  it("opens a similar item the user picks in the hub", () => {
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    render(<FeedbackEntryModal open onClose={() => {}} data={null} />);
    fireEvent.click(screen.getByRole("button", { name: "open-existing" }));
    expect(push).toHaveBeenCalledWith("/acme/feedback?ref=VERT-BUG-3");
  });

  it("keeps the upstream modal for a guest, who has no feedback hub", () => {
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    viewer.guest = true;
    render(<FeedbackEntryModal open onClose={() => {}} data={null} />);
    expect(screen.getByRole("dialog")).toHaveTextContent("upstream-feedback");
  });

  it("keeps a prefilled report (a crash page's context) in the upstream modal", () => {
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    render(<FeedbackEntryModal open onClose={() => {}} data={{ kind: "bug" }} />);
    expect(screen.getByRole("dialog")).toHaveTextContent("upstream-feedback");
  });
});
