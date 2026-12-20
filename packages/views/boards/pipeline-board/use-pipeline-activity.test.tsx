import { describe, expect, it } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQueries } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { RepositoryActivity } from "@multica/core/resources";
import {
  combineActivity,
  pipelineUnreadable,
  unreadableRepositories,
} from "./use-pipeline-activity";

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

describe("partial repository failures", () => {
  const repos = [{ name: "api" }, { name: "relay-gitlab" }, { name: "web" }];
  const loaded = {} as RepositoryActivity;

  it("names only the repositories that failed without earlier data", () => {
    const failed = unreadableRepositories(repos, {
      data: [loaded, undefined, loaded],
      isError: [false, true, true],
    });
    expect(failed.map((repo) => repo.name)).toEqual(["relay-gitlab"]);
    expect(pipelineUnreadable(false, repos.length, failed.length)).toBe(false);
  });

  it("fails the board only when no scoped repository can be read", () => {
    const failed = unreadableRepositories(repos, {
      data: [undefined, undefined, undefined],
      isError: [true, true, true],
    });
    expect(pipelineUnreadable(false, repos.length, failed.length)).toBe(true);
    expect(pipelineUnreadable(true, repos.length, 0)).toBe(true);
    expect(pipelineUnreadable(false, 0, 0)).toBe(false);
  });
});
