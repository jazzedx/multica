import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import { assessOpsServer, type OpsServerInput } from "./ops-board-model";
import { OpsServerDrawer } from "./ops-server-drawer";

const access = vi.hoisted(() => ({ role: "member" }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("../../common/use-viewing-timezone", () => ({ useViewingTimezone: () => "UTC" }));
vi.mock("../../i18n/use-locale", () => ({ useLocale: () => "en" }));
vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => access }));
vi.mock("@multica/core/api", () => ({ api: { request: vi.fn(async () => null) } }));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({
    settings: () => "/acme/settings",
    serverDetail: (id: string) => `/acme/servers/${id}`,
  }),
}));
vi.mock("../../navigation", () => ({
  AppLink: ({ href, children, className }: { href: string; children: ReactNode; className?: string }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

const failed: OpsServerInput = {
  id: "srv-1",
  name: "build-host",
  relay: false,
  sample: {
    status: "unavailable",
    sampled_at: new Date().toISOString(),
    last_success_at: null,
    cpu_percent: null,
    load_average: null,
    memory: null,
    storage: [],
    containers: [],
    services: [],
    ports: [],
    reason: "auth_failed",
  },
};

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithI18n(
    <QueryClientProvider client={client}>
      <OpsServerDrawer server={assessOpsServer(failed, Date.now())} open onOpenChange={() => {}} />
    </QueryClientProvider>,
  );
}

describe("ops server drawer", () => {
  afterEach(() => {
    access.role = "member";
  });

  it("links to the server's detail page", () => {
    open();
    expect(screen.getByRole("link", { name: "Server details" })).toHaveAttribute(
      "href",
      "/acme/servers/srv-1",
    );
    expect(screen.getByText("Authentication failed")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Test the connection in settings" })).toBeNull();
  });

  it("sends an admin to test the failing connection", () => {
    access.role = "admin";
    open();
    expect(
      screen.getByRole("link", { name: "Test the connection in settings" }),
    ).toHaveAttribute("href", "/acme/settings?tab=servers");
  });

  it("shows containers and every service carried over from the servers page", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const server = assessOpsServer(
      {
        ...failed,
        sample: {
          ...failed.sample,
          status: "available",
          containers: [
            { id: "c1", name: "web", image: "nginx:latest", state: "running", status: "" },
          ],
          containers_available: true,
          services: [
            { name: "nginx.service", state: "active", health: "healthy", ports: [] },
            { name: "cron.service", state: "failed", health: "unknown", ports: [] },
          ],
          services_available: true,
        },
      },
      Date.now(),
    );
    renderWithI18n(
      <QueryClientProvider client={client}>
        <OpsServerDrawer server={server} open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Containers")).toBeInTheDocument();
    expect(screen.getByText("web")).toBeInTheDocument();
    expect(screen.getByText("All services (2)")).toBeInTheDocument();
    expect(screen.getAllByText("cron.service").length).toBeGreaterThan(0);
  });

  it("opens at the shared board drawer width, full screen on a phone", () => {
    open();
    expect(screen.getByRole("dialog", { name: "build-host" })).toHaveClass(
      "data-[side=right]:w-full",
      "data-[side=right]:sm:w-[max(45%,28rem)]",
    );
  });
});
