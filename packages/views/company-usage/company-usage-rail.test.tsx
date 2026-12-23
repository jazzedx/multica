import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";

const state = vi.hoisted(() => ({ data: undefined as { available: boolean } | undefined }));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: state.data }),
}));
vi.mock("@multica/core/company-usage", () => ({
  companyAccessOptions: () => ({}),
}));
vi.mock("@multica/core/paths", () => ({
  useCurrentWorkspace: () => ({ id: "ws-1", slug: "vertex-ai" }),
  useWorkspacePaths: () => ({ companyUsage: () => "/vertex-ai/company-usage" }),
}));
vi.mock("../navigation", () => ({
  AppLink: ({ href, children, ...rest }: { href: string; children: React.ReactNode } & Record<string, unknown>) => (
    <a href={href} {...rest}>{children}</a>
  ),
  useNavigation: () => ({ pathname: "/vertex-ai/agents" }),
}));
vi.mock("@multica/ui/components/common/tooltip-hint", () => ({
  TooltipHint: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { CompanyUsageRailEntry } from "./company-usage-rail";

afterEach(() => {
  cleanup();
  state.data = undefined;
});

it("shows the entry when the server says the viewer may see it", () => {
  state.data = { available: true };
  renderWithI18n(<CompanyUsageRailEntry />, { locale: "zh-Hans" });
  const link = screen.getByRole("link", { name: "公司使用" });
  expect(link.getAttribute("href")).toBe("/vertex-ai/company-usage");
});

it("hides the entry when the server says no", () => {
  state.data = { available: false };
  const { container } = renderWithI18n(<CompanyUsageRailEntry />);
  expect(container.querySelector("a")).toBeNull();
});

it("hides the entry until the answer arrives", () => {
  state.data = undefined;
  const { container } = renderWithI18n(<CompanyUsageRailEntry />);
  expect(container.querySelector("a")).toBeNull();
});
