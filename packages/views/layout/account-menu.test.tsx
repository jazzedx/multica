import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { AccountMenu } from "./account-menu";

const logout = vi.hoisted(() => vi.fn());
const platformAdmin = vi.hoisted(() => ({ value: false }));

vi.mock("@multica/core/welink-notify", () => ({
  globalAdminsOptions: () => ({
    queryKey: ["global-admins", platformAdmin.value] as const,
    queryFn: async () => ({
      global_admin_user_ids: [],
      can_manage: false,
      is_platform_admin: platformAdmin.value,
    }),
    staleTime: 30_000,
    retry: false,
  }),
}));

vi.mock("@multica/core/auth", () => {
  const state = { user: { id: "user-1", name: "Jiayuan", email: "jiayuan@example.com", avatar_url: null } };
  return {
    useAuthStore: Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
      getState: () => state,
    }),
  };
});
vi.mock("@multica/core/workspace/avatar-url", () => ({ resolvePublicFileUrl: () => undefined }));
vi.mock("@multica/ui/components/common/tooltip-hint", () => ({
  TooltipHint: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("../navigation", () => ({
  AppLink: ({ children, href, ...props }: { children: ReactNode; href: string } & React.ComponentProps<"a">) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return { ...actual, useWorkspacePaths: () => actual.paths.workspace("acme") };
});
vi.mock("../auth", () => ({ useLogout: () => logout }));

function renderMenu(options?: Parameters<typeof renderWithI18n>[1]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithI18n(
    <QueryClientProvider client={client}>
      <AccountMenu />
    </QueryClientProvider>,
    options,
  );
}

describe("AccountMenu", () => {
  it.each([
    ["en", "Account", "Personal settings"],
    ["zh-Hans", "账号", "个人设置"],
  ] as const)("links to one personal settings page in %s", (locale, trigger, settings) => {
    renderMenu({ locale });
    fireEvent.click(screen.getByRole("button", { name: trigger }));

    const menu = within(screen.getByRole("menu"));
    const links = menu.getAllByRole("menuitem").filter((item) => item.getAttribute("href")?.startsWith("/"));
    expect(links).toEqual([menu.getByRole("menuitem", { name: settings })]);
    expect(links[0]).toHaveAttribute("href", "/acme/settings?tab=profile");
    expect(menu.queryByRole("menuitem", { name: /Theme|Language|主题|语言/ })).toBeNull();
  });

  it("keeps identity, help and sign out available without opening settings", () => {
    renderMenu();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));

    const menu = within(screen.getByRole("menu"));
    expect(menu.getByText("Jiayuan")).toBeInTheDocument();
    expect(menu.getByText("jiayuan@example.com")).toBeInTheDocument();
    expect(menu.getByRole("menuitem", { name: "Documentation" })).toHaveAttribute("target", "_blank");
    fireEvent.click(menu.getByRole("menuitem", { name: "Sign out" }));
    expect(logout).toHaveBeenCalledOnce();
  });

  it("hides the platform administrators entry from a plain member", () => {
    platformAdmin.value = false;
    renderMenu();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    expect(within(screen.getByRole("menu")).queryByRole("menuitem", { name: "Platform admins" })).toBeNull();
  });

  it("shows the platform administrators entry to a platform administrator", async () => {
    platformAdmin.value = true;
    renderMenu();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    const entry = await within(screen.getByRole("menu")).findByRole("menuitem", {
      name: "Platform admins",
    });
    expect(entry).toHaveAttribute("href", "/acme/platform/admins");
  });
});
