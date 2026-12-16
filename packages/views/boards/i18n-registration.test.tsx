// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { invalidateTranslationNamespace } from "../i18n";
import { BOARDS_BUNDLES, BOARDS_NAMESPACE, useBoardsT } from "./i18n";

function Wrapper({ children }: { children: ReactNode }) {
  const [resources] = useState(() => ({ en: {}, "zh-Hans": {} }));
  return <I18nProvider locale="en" resources={resources as never}>{children}</I18nProvider>;
}

it("registers each bundle once per store and restores only a removed language", async () => {
  const { result, rerender } = renderHook(useBoardsT, { wrapper: Wrapper });
  const first = result.current.i18n;
  const add = vi.spyOn(first, "addResourceBundle");
  expect(result.current.t(($) => $.error)).toBe(BOARDS_BUNDLES.en.error);
  for (let i = 0; i < 10; i++) rerender();
  expect(add).not.toHaveBeenCalled();
  await act(async () => {
    first.removeResourceBundle("zh-Hans", BOARDS_NAMESPACE);
    rerender();
  });
  expect(add).toHaveBeenCalledTimes(1);
  expect(add.mock.calls[0]?.[0]).toBe("zh-Hans");
  await act(async () => { await first.changeLanguage("zh-Hans"); });
  expect(result.current.t(($) => $.error)).toBe(BOARDS_BUNDLES["zh-Hans"].error);
  const other = renderHook(useBoardsT, { wrapper: Wrapper });
  expect(other.result.current.i18n.store).not.toBe(first.store);
  expect(other.result.current.t(($) => $.error)).toBe(BOARDS_BUNDLES.en.error);
});

it("invalidates cached selectors even when called from a view after a language switch", async () => {
  const { result } = renderHook(useBoardsT, { wrapper: Wrapper });
  await act(async () => { await result.current.i18n.changeLanguage("zh-Hans"); });
  expect(result.current.t(($) => $.error)).toBe(BOARDS_BUNDLES["zh-Hans"].error);
  act(() => {
    const { i18n } = result.current;
    i18n.addResourceBundle("zh-Hans", BOARDS_NAMESPACE, { error: "Updated" }, true, true);
    invalidateTranslationNamespace(i18n, BOARDS_NAMESPACE);
  });
  expect(result.current.t(($) => $.error)).toBe("Updated");
});
