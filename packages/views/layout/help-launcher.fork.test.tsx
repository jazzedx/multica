import { cloneElement, type ReactElement, type ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configStore } from "@multica/core/config";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { useModalStore } from "@multica/core/modals";
import enLayout from "../locales/en/layout.json";
import { HelpLauncher } from "./help-launcher";

vi.mock("../platform/local-directory", () => ({ isDesktopShell: () => false }));

const viewer = vi.hoisted(() => ({ guest: false }));
vi.mock("@multica/core/permissions", () => ({ useIsGuest: () => viewer.guest }));
vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/paths")>()),
  useCurrentWorkspace: () => ({ id: "ws-1", slug: "acme", name: "Acme" }),
}));
vi.mock("../feature-map/feature-map-dialog", () => ({
  FeatureMapDialog: ({ open, onNavigate }: { open: boolean; onNavigate?: () => void }) =>
    open ? (
      <div role="dialog" aria-label="feature-map">
        <button type="button" onClick={onNavigate}>
          pick-row
        </button>
      </div>
    ) : null,
}));

const sidebar = vi.hoisted(() => ({ value: null as null | { setOpenMobile: (open: boolean) => void } }));
vi.mock("@multica/ui/components/ui/sidebar", () => ({ useSidebarSafe: () => sidebar.value }));

const authStore = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { create } = require("zustand") as typeof import("zustand");
  return create<{ user: { id: string; star_prompt_starred_at: string | null } | null }>(() => ({
    user: { id: "u1", star_prompt_starred_at: null },
  }));
});
vi.mock("@multica/core/auth", () => ({ useAuthStore: authStore }));

vi.mock("../whats-new/whats-new-menu-panel", () => ({
  useWhatsNewMenuPanel: () => ({ available: false }),
  WhatsNewMenuPanel: () => null,
}));

vi.mock("../i18n", () => ({
  useT: () => ({
    i18n: { language: "en" },
    t: (sel: (r: typeof enLayout) => string) => sel(enLayout),
  }),
}));

// Flattened menu: items without a `render` slot become buttons so clicks reach
// their handlers.
vi.mock("@multica/ui/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div data-testid="help-menu">{children}</div>,
  DropdownMenuItem: ({
    children,
    render: slot,
    onClick,
  }: {
    children: ReactNode;
    render?: ReactElement;
    onClick?: () => void;
  }) => (slot ? cloneElement(slot, {}, children) : <button type="button" onClick={onClick}>{children}</button>),
  DropdownMenuGroup: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuLabel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => null,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

function renderLauncher() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <HelpLauncher />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  configStore.getState().setFeatureFlags({});
  useModalStore.getState().close();
  viewer.guest = false;
  sidebar.value = null;
});

describe("HelpLauncher feature map item", () => {
  it("sits above Documentation near the top of the Help menu and opens the feature map", () => {
    renderLauncher();
    const items = Array.from(screen.getByTestId("help-menu").querySelectorAll("button, a")).map(
      (node) => node.textContent ?? "",
    );
    const mapIndex = items.indexOf("Feature map");
    expect(mapIndex).toBeGreaterThanOrEqual(0);
    expect(mapIndex).toBeLessThan(items.findIndex((text) => text.startsWith("Documentation")));
    expect(mapIndex).toBeLessThanOrEqual(1);
    expect(screen.queryByRole("dialog", { name: "feature-map" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Feature map" }));
    expect(screen.getByRole("dialog", { name: "feature-map" })).toBeInTheDocument();
  });

  it("closes the compact nav sheet when a feature-map row is chosen", () => {
    // The sheet closes itself only on a pathname change; a same-path row
    // (/settings?tab=x) would otherwise leave it over the new page.
    const setOpenMobile = vi.fn();
    sidebar.value = { setOpenMobile };
    renderLauncher();
    fireEvent.click(screen.getByRole("button", { name: "Feature map" }));
    fireEvent.click(screen.getByRole("button", { name: "pick-row" }));
    expect(setOpenMobile).toHaveBeenCalledWith(false);
  });

  it("works without a sidebar provider", () => {
    renderLauncher();
    fireEvent.click(screen.getByRole("button", { name: "Feature map" }));
    expect(() => fireEvent.click(screen.getByRole("button", { name: "pick-row" }))).not.toThrow();
  });
});

describe("HelpLauncher feedback item", () => {
  it("keeps the upstream feedback item when the feedback hub is off", () => {
    renderLauncher();
    expect(iconOf("Feedback")).toMatch(/message-circle/);
    fireEvent.click(screen.getByRole("button", { name: "Feedback" }));
    expect(screen.queryByRole("button", { name: "Send to Feedback hub" })).not.toBeInTheDocument();
    expect(useModalStore.getState()).toMatchObject({ modal: "feedback", data: null });
  });

  it("names the item after the feedback hub when it is on, and opens the same modal slot", () => {
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    renderLauncher();
    expect(screen.queryByRole("button", { name: "Feedback" })).not.toBeInTheDocument();
    // The same icon as the rail footer's feedback hub entry.
    expect(iconOf("Send to Feedback hub")).toMatch(/megaphone/);
    fireEvent.click(screen.getByRole("button", { name: "Send to Feedback hub" }));
    // A plain open with no data: the modal registry routes it to the hub.
    expect(useModalStore.getState()).toMatchObject({ modal: "feedback", data: null });
  });

  it("keeps the upstream item for a guest, who has no feedback hub", () => {
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    viewer.guest = true;
    renderLauncher();
    expect(screen.getByRole("button", { name: "Feedback" })).toBeInTheDocument();
    expect(iconOf("Feedback")).toMatch(/message-circle/);
    expect(screen.queryByRole("button", { name: "Send to Feedback hub" })).not.toBeInTheDocument();
  });
});

function iconOf(name: string): string {
  return screen.getByRole("button", { name }).querySelector("svg")?.getAttribute("class") ?? "";
}
