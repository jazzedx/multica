import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { CompactNavSheet } from "./compact-nav-sheet";

const state = vi.hoisted(() => ({
  pathname: "/acme/issues",
  isCompact: true,
  openMobile: false,
  setOpenMobile: vi.fn(),
}));

vi.mock("../navigation", () => ({
  useNavigation: () => ({ pathname: state.pathname }),
}));
vi.mock("@multica/ui/components/ui/sidebar", () => ({
  useSidebar: () => ({
    isCompact: state.isCompact,
    openMobile: state.openMobile,
    setOpenMobile: state.setOpenMobile,
  }),
}));
vi.mock("./app-rail", () => ({
  AppRail: ({ footerSlot, resizable }: { footerSlot?: React.ReactNode; resizable?: boolean }) => (
    <nav data-testid="rail" data-resizable={String(resizable)}>
      {footerSlot}
    </nav>
  ),
}));
vi.mock("./space-panel", async () => {
  const { useContext } = await import("react");
  const { PanelScrollFadeContext } = await import("./panel-nav");
  return {
    SpacePanelContent: ({ space }: { space: string | null }) => (
      <div data-testid={`panel-${space}`} data-fade={String(useContext(PanelScrollFadeContext))} />
    ),
  };
});
vi.mock("./app-shell-context", () => ({
  useAppShell: () => ({ space: "work", hasPanel: true }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  state.pathname = "/acme/issues";
  state.isCompact = true;
  state.openMobile = false;
  state.setOpenMobile.mockClear();
});

// The sheet covers the page on a phone: a tap that navigates but leaves it
// open renders the destination underneath and reads as a dead tap.
describe("CompactNavSheet dismissal", () => {
  it("dismisses the sheet once the route changes", () => {
    const { rerender } = renderWithI18n(<CompactNavSheet />);
    state.setOpenMobile.mockClear();

    state.pathname = "/acme/inbox";
    rerender(<CompactNavSheet />);
    expect(state.setOpenMobile).toHaveBeenCalledWith(false);
  });

  it("does not re-dismiss while the route holds still", () => {
    const { rerender } = renderWithI18n(<CompactNavSheet />);
    state.setOpenMobile.mockClear();

    rerender(<CompactNavSheet />);
    expect(state.setOpenMobile).not.toHaveBeenCalled();
  });
});

describe("CompactNavSheet content", () => {
  it("holds the rail with visible labels and the current space's panel", () => {
    state.openMobile = true;
    const { getByTestId } = renderWithI18n(<CompactNavSheet />);
    expect(getByTestId("rail")).toBeInTheDocument();
    // The drawer has no space for a wider rail: its rail keeps the fixed width.
    expect(getByTestId("rail")).toHaveAttribute("data-resizable", "false");
    expect(getByTestId("panel-work")).toBeInTheDocument();
  });

  it("forwards railFooterSlot into the embedded AppRail", () => {
    state.openMobile = true;
    const { getByTestId } = renderWithI18n(
      <CompactNavSheet railFooterSlot={<button type="button" data-testid="drawer-footer-slot" />} />,
    );
    expect(getByTestId("drawer-footer-slot")).toBeInTheDocument();
  });

  it("renders nothing above the compact breakpoint and drops an open sheet", () => {
    state.isCompact = false;
    state.openMobile = true;
    const { queryByTestId } = renderWithI18n(<CompactNavSheet />);
    expect(queryByTestId("rail")).toBeNull();
    expect(state.setOpenMobile).toHaveBeenCalledWith(false);
  });

  // Some mobile WebViews composite the scroll-fade mask as an opaque black
  // block over the panel rows, so the sheet drops it for every pointer type.
  it.each(["coarse", "fine"])("turns the panel scroll fade off on a %s pointer", (pointer) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === `(pointer: ${pointer})`,
    }));
    state.openMobile = true;
    const { getByTestId } = renderWithI18n(<CompactNavSheet />);
    expect(getByTestId("panel-work")).toHaveAttribute("data-fade", "false");
  });
});
