import type { ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { getTestResources } from "../../test/i18n";
import { searchSettings } from "./settings-search";
import { useSettingsPageKeywords } from "./use-settings-page-keywords";
import { useSettingsSearchIndex } from "./use-settings-search-index";

vi.mock("@multica/core/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/paths")>()),
  useCurrentWorkspace: () => ({ id: "ws-a", name: "Acme" }),
}));

it.each(["en", "zh-Hans"] as const)("finds the send shortcut by what people call it (%s)", (locale) => {
  const client = new QueryClient();
  const resources = getTestResources(locale);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <I18nProvider locale={locale} resources={resources}>{children}</I18nProvider>
    </QueryClientProvider>
  );
  const { result } = renderHook(() => {
    const keywords = useSettingsPageKeywords();
    return useSettingsSearchIndex([{ value: "shortcuts", label: "Page", keywords: keywords("shortcuts") }]);
  }, { wrapper });
  for (const query of ["发送", "回车", "换行", "Enter", "send"]) {
    expect(searchSettings(result.current, query), query).toContainEqual(expect.objectContaining({ tab: "shortcuts" }));
  }
});
