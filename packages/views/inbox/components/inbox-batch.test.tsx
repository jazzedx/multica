import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { renderWithI18n } from "../../test/i18n";
import { InboxBatchBar, useInboxBatchSelection } from "./inbox-batch";

const mutateAsync = vi.hoisted(() =>
  vi.fn(async () => ({ count: 1, items: [{ id: "i1", count: 1 }], failed: [] })),
);
const undoArchiveInboxBatch = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("@multica/core/inbox/mutations", () => ({
  useBatchInbox: () => ({ mutateAsync }),
  undoArchiveInboxBatch,
}));

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ setQueryData: vi.fn(), getQueryData: vi.fn(), getQueriesData: () => [] }),
}));

function SelectionHarness({ keys }: { keys: string[] }) {
  const selection = useInboxBatchSelection(keys, "inbox");
  return (
    <div>
      <output data-testid="selected">{[...selection.selected].sort().join(",")}</output>
      {keys.map((key) => (
        <button key={key} type="button" onClick={(event) => selection.toggle(key, event.shiftKey)}>
          {key}
        </button>
      ))}
      <button type="button" onClick={selection.selectAll}>
        all
      </button>
      <button type="button" onClick={selection.clear}>
        clear
      </button>
    </div>
  );
}

describe("useInboxBatchSelection", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("toggles rows, extends with Shift, selects all and clears on Escape", () => {
    render(<SelectionHarness keys={["a", "b", "c", "d"]} />);
    const selected = () => screen.getByTestId("selected").textContent;

    fireEvent.click(screen.getByRole("button", { name: "a" }));
    expect(selected()).toBe("a");
    fireEvent.click(screen.getByRole("button", { name: "c" }), { shiftKey: true });
    expect(selected()).toBe("a,b,c");
    fireEvent.click(screen.getByRole("button", { name: "b" }));
    expect(selected()).toBe("a,c");
    fireEvent.click(screen.getByRole("button", { name: "all" }));
    expect(selected()).toBe("a,b,c,d");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(selected()).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "b" }));
    fireEvent.click(screen.getByRole("button", { name: "clear" }));
    expect(selected()).toBe("");
  });
});

describe("InboxBatchBar", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("runs the inbox actions on the selected item ids", async () => {
    renderWithI18n(
      <InboxBatchBar
        tab="inbox"
        targets={[
          { id: "i1", key: "issue-1", issueId: "issue-1", read: false },
          { id: "i2", key: "issue-2", issueId: "issue-2", read: true },
        ]}
        onClear={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Mark as read/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ action: "read", ids: ["i1", "i2"], until: undefined }));
    expect(toast.success).toHaveBeenCalled();
  });

  it("offers restore and delete on the archived tab", async () => {
    renderWithI18n(
      <InboxBatchBar
        tab="archived"
        targets={[{ id: "i1", key: "issue-1", issueId: "issue-1", read: true }]}
        onClear={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: /Move back to Inbox/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Move back to Inbox/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ action: "unarchive", ids: ["i1"], until: undefined }));
  });

  it("opens the delete confirmation when the actions menu asks for it", () => {
    const { rerender } = renderWithI18n(
      <InboxBatchBar
        tab="inbox"
        targets={[{ id: "i1", key: "issue-1", issueId: "issue-1", read: false }]}
        onClear={() => {}}
        deleteSignal={0}
      />,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    rerender(
      <InboxBatchBar
        tab="inbox"
        targets={[{ id: "i1", key: "issue-1", issueId: "issue-1", read: false }]}
        onClear={() => {}}
        deleteSignal={1}
      />,
    );
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("offers bring back and change time on the snoozed tab", () => {
    renderWithI18n(
      <InboxBatchBar
        tab="snoozed"
        targets={[{ id: "i1", key: "issue-1", issueId: "issue-1" }]}
        onClear={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: /Bring back now/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Change time/i })).toBeInTheDocument();
  });
});
