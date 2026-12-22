// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import type { Agent } from "@multica/core/types";
import { NavigationProvider, type NavigationAdapter } from "@multica/views/navigation";
import overview from "../../views/locales/en/overview.json";
import { CollaborationNetwork } from "./collaboration-network";
import type { AgentExecution } from "./model";

vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return { ...actual, useWorkspacePaths: () => actual.paths.workspace("acme") };
});

const execution = (name: string): AgentExecution => ({
  agent: { id: name, name, description: "", avatar_url: null } as unknown as Agent,
  issueCount: 1,
  activeCount: 0,
  doneCount: 0,
  squadIds: [],
  handoffCount: 0,
  partnerCount: 0,
});

const adapter = {
  pathname: "/acme/overview",
  searchParams: new URLSearchParams(),
  push: () => {},
  replace: () => {},
  back: () => {},
  getShareableUrl: (path: string) => path,
} as unknown as NavigationAdapter;

describe("CollaborationNetwork", () => {
  afterEach(cleanup);

  it("selects a node from the keyboard and draws a ring on the focused one", () => {
    render(
      <I18nProvider locale="en" resources={{ en: { overview } }}>
        <NavigationProvider value={adapter}>
          <CollaborationNetwork
            agents={[execution("Ada"), execution("Builder")]}
            edges={[]}
            squads={[]}
            squadFilter={null}
            onlineAgentIds={new Set()}
          />
        </NavigationProvider>
      </I18nProvider>,
    );
    const node = screen.getByRole("button", { name: /^Builder/, pressed: false });
    // A node without a link to the selected one is dimmed, but not while focused.
    expect(node.getAttribute("opacity")).toBe("0.3");
    expect(node.getAttribute("class")).toContain("focus-visible:opacity-100");
    const ring = node.querySelector('[data-slot="focus-ring"]');
    expect(ring?.getAttribute("class")).toContain("group-focus-visible/node:opacity-100");
    fireEvent.keyDown(node, { key: "Enter" });
    expect(node.getAttribute("aria-pressed")).toBe("true");
  });
});
