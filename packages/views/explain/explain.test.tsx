import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Server } from "@multica/ui/icons";
import enFeatureMap from "../locales/en/feature-map.json";
import zhFeatureMap from "../locales/zh-Hans/feature-map.json";
import { renderWithI18n } from "../test/i18n";
import { PageIntro } from "./page-intro";
import { TeachingEmptyState } from "./teaching-empty-state";

const access = vi.hoisted(() => ({
  role: "member" as string | null,
  isLoading: false,
}));
vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => access }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));

afterEach(() => {
  access.role = "member";
  access.isLoading = false;
});

describe("PageIntro", () => {
  it("renders the registry purpose as one truncated line (two on phones) with the full text as its title", () => {
    renderWithI18n(<PageIntro feature="boards_pipeline" />);
    const purpose = enFeatureMap.entries.boards_pipeline.purpose;
    const intro = screen.getByText(purpose);
    expect(intro).toHaveAttribute("data-slot", "page-intro");
    expect(intro).toHaveAttribute("title", purpose);
    // From sm up: a fixed one-line height keeps the content below from moving.
    expect(intro.className).toMatch(/(^|\s)sm:h-8\b/);
    expect(intro.className).toMatch(/(^|\s)sm:truncate\b/);
    // Below sm the sentence may wrap to two lines instead of hiding in a tooltip.
    expect(intro.className).toMatch(/(^|\s)line-clamp-2\b/);
    expect(intro.className).toMatch(/(^|\s)min-h-8\b/);
  });

  it("reads in Simplified Chinese", () => {
    renderWithI18n(<PageIntro feature="boards_servers" />, { locale: "zh-Hans" });
    expect(
      screen.getByText(zhFeatureMap.entries.boards_servers.purpose),
    ).toBeInTheDocument();
  });

  it("lets a page add to the purpose", () => {
    renderWithI18n(
      <PageIntro feature="chat_history" format={(purpose) => `${purpose} Admins only.`} />,
    );
    expect(
      screen.getByText(`${enFeatureMap.entries.chat_history.purpose} Admins only.`),
    ).toBeInTheDocument();
  });
});

function State() {
  return (
    <TeachingEmptyState
      icon={Server}
      title="Nothing yet"
      description="What will appear"
      adminAction={<a href="/settings">Set it up</a>}
      adminNote="Admin prerequisite"
      memberNote="Ask an admin"
    />
  );
}

describe("TeachingEmptyState", () => {
  it.each(["owner", "admin"])("gives an %s the action and the prerequisite", (role) => {
    access.role = role;
    renderWithI18n(<State />);
    expect(screen.getByText("What will appear")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Set it up" })).toBeInTheDocument();
    expect(screen.getByText("Admin prerequisite")).toBeInTheDocument();
    expect(screen.queryByText("Ask an admin")).toBeNull();
  });

  it.each(["member", null])("tells a %s whom to ask and links nowhere", (role) => {
    access.role = role;
    renderWithI18n(<State />);
    expect(screen.getByText("Ask an admin")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText("Admin prerequisite")).toBeNull();
  });

  it("holds back both branches while the role loads", () => {
    access.role = null;
    access.isLoading = true;
    renderWithI18n(<State />);
    expect(screen.getByText("Nothing yet")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText("Ask an admin")).toBeNull();
  });
});
