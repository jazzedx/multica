// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@multica/ui/components/ui/tooltip";
import { WelinkLogTab } from "./log-tab";

const request = vi.hoisted(() => vi.fn());
vi.mock("@multica/core/api", () => ({ api: { request } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  request.mockReset();
});

const groups = [
  { id: "g-2", name: "Vertex小队", member_ids: ["u-2"] },
];

it("renders the four statuses, full payload and groups and resets cursors on filters", async () => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { common: { loading: "Loading" } } } });
  const today = { sent: 1, queued: 1, failed: 1, expired: 1 };
  const items = ["sent", "pending", "failed", "expired"].map((status, index) => ({
    id: "d-" + (index + 1),
    status,
    recipient_id: "u-2",
    recipient_name: "Li Si",
    event: "ops_alert",
    code: status === "failed" ? "60007" : "",
    content: "cad-parasolid-actor-06 磁盘 99%",
  }));
  request.mockResolvedValueOnce({ today, items, next: "last|id" })
    .mockResolvedValueOnce({ today, items: [], next: "" })
    .mockResolvedValue({ today, items, next: "" });
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TooltipProvider>
          <WelinkLogTab workspaceId="ws-1" groups={groups} />
        </TooltipProvider>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByTestId("welink-log-status-d-1");
  expect(screen.getByTestId("welink-log-kpi-sent").textContent).toContain("1");
  expect(screen.getByTestId("welink-log-kpi-failed").textContent).toContain("1");
  expect(screen.getByTestId("welink-log-kpi-queued").textContent).toContain("1");
  expect(screen.getByTestId("welink-log-kpi-expired").textContent).toContain("1");
  expect(screen.getByTestId("welink-log-status-d-1").textContent).toBe("Sent");
  expect(screen.getByTestId("welink-log-status-d-2").textContent).toBe("Queued");
  expect(screen.getByTestId("welink-log-status-d-3").textContent).toBe("Failed");
  expect(screen.getByTestId("welink-log-status-d-4").textContent).toBe("Expired");
  // Content comes from the queue payload, not the delivery error message.
  expect(screen.getByTestId("welink-log-row-d-1").textContent).toContain("cad-parasolid-actor-06 磁盘 99%");
  expect(screen.getByTestId("welink-log-row-d-3").textContent).toContain("Code 60007");
  // Groups only — never the individual recipient name.
  expect(screen.getByTestId("welink-log-groups-d-1").textContent).toContain("Vertex小队");
  expect(screen.getByTestId("welink-log-groups-d-1").textContent).not.toContain("Li Si");
  expect(request.mock.calls[0]![0]).toContain("log_size=20");
  fireEvent.click(screen.getByLabelText("Next page"));
  await screen.findByTestId("welink-log-empty");
  expect(request.mock.calls[1]![0]).toContain("cursor=last%7Cid");
  fireEvent.change(screen.getByTestId("welink-log-filter-date"), { target: { value: "2026-12-30" } });
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  const params = new URL(request.mock.calls[2]![0], "https://example.test").searchParams;
  expect(params.get("cursor")).toBe("");
  expect(params.has("start")).toBe(true);
  expect(params.get("workspace_id")).toBe("ws-1");
});
