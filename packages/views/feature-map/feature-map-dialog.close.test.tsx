import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { RESOURCES } from "../locales";
import { FeatureMapDialog } from "./feature-map-dialog";

// jsdom runs no exit animation, so the real popup unmounts the moment it
// closes. This stand-in keeps the popup mounted until the test completes the
// close, as a browser does while the popup fades out.
const dialog = vi.hoisted(() => ({ complete: null as ((open: boolean) => void) | null }));
vi.mock("@multica/ui/components/ui/dialog", () => ({
  Dialog: ({ children, onOpenChangeComplete }: { children: ReactNode; onOpenChangeComplete?: (open: boolean) => void }) => {
    dialog.complete = onOpenChangeComplete ?? null;
    return <>{children}</>;
  },
  DialogContent: ({ children }: { children: ReactNode }) => <div data-testid="feature-map-dialog">{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  DialogClose: ({ children }: { children?: ReactNode }) => <button type="button">{children}</button>,
}));
vi.mock("@multica/core/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/permissions")>()),
  useCurrentMember: () => ({ userId: "u1", role: "member", member: null, isLoading: false }),
  useIsGuest: () => false,
}));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return {
    ...actual,
    useWorkspacePaths: () => actual.paths.workspace("acme"),
    useCurrentWorkspace: () => ({ id: "ws-1", slug: "acme", name: "Acme" }),
  };
});
vi.mock("../common/use-composio-available", () => ({ useComposioAvailable: () => true }));
vi.mock("../navigation/context", () => {
  const adapter = () => ({ push: vi.fn(), pathname: "/acme/issues", getShareableUrl: (path: string) => path });
  return { useNavigation: adapter, useOptionalNavigation: adapter };
});

const view = (open: boolean) => (
  <I18nProvider locale="en" resources={{ en: RESOURCES.en }}>
    <FeatureMapDialog open={open} onOpenChange={vi.fn()} />
  </I18nProvider>
);
const filter = () => screen.queryByRole("textbox", { name: "Filter features" });

describe("FeatureMapDialog close", () => {
  it("keeps the body through the close animation and drops it once the close completes", () => {
    const { rerender } = render(view(true));
    fireEvent.change(filter()!, { target: { value: "usage" } });
    rerender(view(false));
    // The popup does not collapse to its header while it animates out.
    expect(filter()).toHaveValue("usage");
    act(() => dialog.complete?.(false));
    expect(filter()).toBeNull();
    // The next open starts from a fresh body.
    rerender(view(true));
    expect(filter()).toHaveValue("");
  });
});
