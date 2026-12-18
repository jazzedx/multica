import { describe, expect, it } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQueries } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { RepositoryActivity } from "@multica/core/resources";
import { combineActivity } from "./use-pipeline-activity";

describe("combineActivity", () => {
  it("keeps the combined data array stable across renders", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result, rerender } = renderHook(
      () =>
        useQueries({
          queries: ["a", "b"].map((id) => ({
            queryKey: ["activity", id],
            queryFn: async () => ({ id }) as unknown as RepositoryActivity,
          })),
          combine: combineActivity,
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.isPending).toEqual([false, false]));
    const first = result.current;
    rerender();
    expect(result.current.data).toBe(first.data);
    expect(result.current.data.map((data) => (data as unknown as { id: string }).id)).toEqual(["a", "b"]);
    expect(result.current.refetch).toHaveLength(2);
  });
});
