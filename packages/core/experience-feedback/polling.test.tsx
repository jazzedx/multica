/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  EXPERIENCE_FEEDBACK_POLL_MS,
  experienceFeedbackKeys,
  useExperienceFeedbackPolling,
} from "./queries";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setup(poll: boolean) {
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  let calls = 0;
  const stop = new QueryObserver(client, {
    queryKey: experienceFeedbackKeys.summary("ws-1"),
    queryFn: () => ++calls,
  }).subscribe(() => {});
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useExperienceFeedbackPolling("ws-1", poll), { wrapper });
  return { calls: () => calls, stop, hook };
}

// A reporter viewing from a workspace no feedback:changed reaches must still
// see a status change made in the hub.
it("refreshes active feedback queries on a timer when the summary asks for it", async () => {
  const { calls, stop, hook } = setup(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls()).toBe(1);
  await vi.advanceTimersByTimeAsync(EXPERIENCE_FEEDBACK_POLL_MS);
  expect(calls()).toBe(2);
  hook.unmount();
  await vi.advanceTimersByTimeAsync(EXPERIENCE_FEEDBACK_POLL_MS);
  expect(calls()).toBe(2);
  stop();
});

it("does not poll where change events reach every visible feedback", async () => {
  const { calls, stop } = setup(false);
  await vi.advanceTimersByTimeAsync(EXPERIENCE_FEEDBACK_POLL_MS * 3);
  expect(calls()).toBe(1);
  stop();
});
