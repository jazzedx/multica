/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { RESOURCES } from "../locales";

vi.mock("@multica/core/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/permissions")>()),
  useCurrentMember: () => ({ userId: "u1", role: "admin", member: null, isLoading: false }),
}));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return {
    ...actual,
    // Like the real hook: a new builder object on every call.
    useWorkspacePaths: () => actual.paths.workspace("acme"),
    useWorkspaceSlug: () => "acme",
    useCurrentWorkspace: () => ({ id: "ws-1", slug: "acme", name: "Acme" }),
  };
});
vi.mock("../common/use-composio-available", () => ({ useComposioAvailable: () => true }));

import { useFeatureEntries, useFeatureSections } from "./use-feature-entries";

// One resources object, so a re-render does not reload the translations.
const resources = { en: RESOURCES.en };
const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider locale="en" resources={resources}>
    {children}
  </I18nProvider>
);

describe("registry hooks", () => {
  it("keep their results between renders of the same workspace", () => {
    const entries = renderHook(() => useFeatureEntries(), { wrapper });
    const first = entries.result.current;
    entries.rerender();
    expect(entries.result.current).toBe(first);

    const sections = renderHook(() => useFeatureSections("boards"), { wrapper });
    const firstSections = sections.result.current;
    sections.rerender();
    expect(sections.result.current).toBe(firstSections);
  });
});
