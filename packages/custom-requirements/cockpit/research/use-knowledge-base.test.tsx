// @vitest-environment jsdom

import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
  fetchCatalog: vi.fn(),
  ensureCatalog: vi.fn(),
  fetchChanges: vi.fn(),
}));

vi.mock("./api", () => ({
  fetchProjectKnowledgeBase: (...args: unknown[]) => mocks.fetchCatalog(...args),
  ensureProjectKnowledgeBase: (...args: unknown[]) => mocks.ensureCatalog(...args),
  fetchKnowledgeBaseChanges: (...args: unknown[]) => mocks.fetchChanges(...args),
}));

import type { ProjectKnowledgeBase } from "./model";
import { knowledgeBaseKeys, useProjectKnowledgeBase } from "./use-knowledge-base";

function catalog(projectId: string, exists: boolean): ProjectKnowledgeBase {
  return {
    projectId,
    projectName: projectId,
    rootFolderTitle: "项目知识库",
    exists,
    tree: {
      rootFolder: { id: null, title: "", parentId: null, exists: false },
      projectFolder: { id: null, title: "", parentId: null, exists: false },
      folders: {
        materials: { id: null, title: "", parentId: null, exists: false },
        knowledge: { id: null, title: "", parentId: null, exists: false },
        stages: { id: null, title: "", parentId: null, exists: false },
        archive: { id: null, title: "", parentId: null, exists: false },
      },
      indexDoc: null,
    },
    materials: [],
    knowledge: [],
    archiveDocs: [],
    stageDocs: [],
    validationIssues: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return { client, wrapper };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useProjectKnowledgeBase ensureReady", () => {
  it("scopes the in-flight ensure to its project and never writes A's catalog into B", async () => {
    const pendingA = deferred<ProjectKnowledgeBase>();
    const pendingB = deferred<ProjectKnowledgeBase>();
    const ensured = new Set<string>();
    mocks.fetchCatalog.mockImplementation(async (projectId: string) =>
      catalog(projectId, ensured.has(projectId)),
    );
    mocks.ensureCatalog.mockImplementation((projectId: string) =>
      projectId === "A" ? pendingA.promise : pendingB.promise,
    );
    const { client, wrapper } = setup();

    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: string }) => useProjectKnowledgeBase("ws", projectId),
      { initialProps: { projectId: "A" }, wrapper },
    );

    await waitFor(() =>
      expect(mocks.ensureCatalog.mock.calls.filter(([id]) => id === "A")).toHaveLength(1),
    );

    // A's ensure is still in flight when the user switches to project B.
    rerender({ projectId: "B" });
    await waitFor(() => expect(mocks.fetchCatalog).toHaveBeenCalledWith("B"));

    // B's ensureReady must issue B's own ensure (merged with B's auto ensure),
    // never resolve from A's pending promise.
    let readyB!: Promise<void>;
    act(() => {
      readyB = result.current.ensureReady();
      void result.current.ensureReady();
    });
    await waitFor(() =>
      expect(mocks.ensureCatalog.mock.calls.filter(([id]) => id === "B")).toHaveLength(1),
    );

    await act(async () => {
      ensured.add("B");
      pendingB.resolve(catalog("B", true));
      await readyB;
    });
    expect(client.getQueryData<ProjectKnowledgeBase>(knowledgeBaseKeys.project("ws", "B"))).toMatchObject({
      projectId: "B",
      exists: true,
    });

    // A resolving later lands on A's key only and leaves B untouched.
    await act(async () => {
      ensured.add("A");
      pendingA.resolve(catalog("A", true));
      await pendingA.promise;
    });
    expect(client.getQueryData<ProjectKnowledgeBase>(knowledgeBaseKeys.project("ws", "B"))).toMatchObject({
      projectId: "B",
    });
    expect(client.getQueryData<ProjectKnowledgeBase>(knowledgeBaseKeys.project("ws", "A"))).toMatchObject({
      projectId: "A",
    });
  });

  it("merges concurrent ensureReady calls for the same project", async () => {
    const pending = deferred<ProjectKnowledgeBase>();
    mocks.fetchCatalog.mockResolvedValue(catalog("A", true));
    mocks.ensureCatalog.mockReturnValue(pending.promise);
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useProjectKnowledgeBase("ws", "A"), { wrapper });
    await waitFor(() => expect(result.current.catalog).toBeTruthy());

    // The catalog exists, so ensureReady is a no-op.
    await act(async () => {
      await result.current.ensureReady();
    });
    expect(mocks.ensureCatalog).not.toHaveBeenCalled();

    // Without a cached catalog, concurrent calls share one POST.
    client.removeQueries({ queryKey: knowledgeBaseKeys.project("ws", "A") });
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.ensureReady();
      second = result.current.ensureReady();
    });
    await waitFor(() => expect(mocks.ensureCatalog).toHaveBeenCalledTimes(1));
    await act(async () => {
      pending.resolve(catalog("A", true));
      await Promise.all([first, second]);
    });
    expect(mocks.ensureCatalog).toHaveBeenCalledTimes(1);
  });

  it("rejects ensureReady on failure and allows a later retry", async () => {
    mocks.fetchCatalog.mockResolvedValue(catalog("A", false));
    mocks.ensureCatalog.mockRejectedValue(new Error("boom"));
    const { wrapper } = setup();
    const { result } = renderHook(() => useProjectKnowledgeBase("ws", "A"), { wrapper });

    await waitFor(() => expect(mocks.ensureCatalog).toHaveBeenCalledTimes(1));

    await expect(result.current.ensureReady()).rejects.toThrow("boom");
    expect(mocks.ensureCatalog).toHaveBeenCalledTimes(2);

    mocks.ensureCatalog.mockResolvedValueOnce(catalog("A", true));
    await act(async () => {
      await result.current.ensureReady();
    });
    expect(mocks.ensureCatalog).toHaveBeenCalledTimes(3);
  });
});
