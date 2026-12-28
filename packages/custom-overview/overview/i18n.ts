"use client";

import { invalidateTranslationNamespace, useT } from "@multica/views/i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// One registration per resource store. Changing languages creates a new
// useT view of the same store, while a module reload resets this set.
const registered = new WeakSet<object>();

// Fork-owned copy kept beside the overview usage board, in English and
// Simplified Chinese; every other language reads the English. Same
// registration as the platform management board.

declare global {
  interface I18nResources {
    "overview-usage": typeof en;
  }
}

export const OVERVIEW_USAGE_NAMESPACE = "overview-usage";
export const OVERVIEW_USAGE_BUNDLES = { en, "zh-Hans": zhHans } as const;

/** `useT` for the overview usage board's own namespace. */
export function useOverviewUsageT() {
  const translation = useT(OVERVIEW_USAGE_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const resources = i18n.store;
  const known = registered.has(resources);
  const enReady = i18n.hasResourceBundle("en", OVERVIEW_USAGE_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", OVERVIEW_USAGE_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", OVERVIEW_USAGE_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", OVERVIEW_USAGE_NAMESPACE, zhHans, true, true);
  registered.add(resources);
  if (known || enReady || zhReady) {
    queueMicrotask(() => invalidateTranslationNamespace(i18n, OVERVIEW_USAGE_NAMESPACE));
  }
  return translation;
}
