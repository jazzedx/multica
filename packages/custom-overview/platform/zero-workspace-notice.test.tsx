// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const admins = vi.hoisted(() => ({ value: { is_platform_admin: true } as { is_platform_admin: boolean }, calls: 0 }));

vi.mock("@multica/core/welink-notify", () => ({
  globalAdminsOptions: () => ({
    queryKey: ["global-admins"] as const,
    queryFn: async () => {
      admins.calls += 1;
      return admins.value;
    },
    staleTime: 30_000,
    retry: false,
  }),
}));
vi.mock("@multica/views/i18n", () => ({
  useT: () => ({
    t: (selector: (s: unknown) => string) =>
      selector(new Proxy({}, { get: (_, key) => String(key) })),
    i18n: {},
  }),
}));

import { ZeroWorkspaceNotice } from "./zero-workspace-notice";

function show(hasWorkspaces: boolean) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ZeroWorkspaceNotice hasWorkspaces={hasWorkspaces} />
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

it("tells a platform administrator with no workspace who they are", async () => {
  admins.value = { is_platform_admin: true };
  show(false);
  await waitFor(() => expect(document.querySelector('[data-testid="platform-admin-zero-workspace"]')).toBeTruthy());
});

it("stays hidden when the user already has a workspace", async () => {
  admins.value = { is_platform_admin: true };
  admins.calls = 0;
  show(true);
  await waitFor(() => expect(admins.calls).toBe(1));
  await act(async () => {});
  expect(document.querySelector('[data-testid="platform-admin-zero-workspace"]')).toBeNull();
});

it("stays hidden for someone who is not a platform administrator", async () => {
  admins.value = { is_platform_admin: false };
  admins.calls = 0;
  show(false);
  await waitFor(() => expect(admins.calls).toBe(1));
  await act(async () => {});
  expect(document.querySelector('[data-testid="platform-admin-zero-workspace"]')).toBeNull();
});
