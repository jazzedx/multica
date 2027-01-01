"use client";

import { invalidateTranslationNamespace, useT } from "@multica/views/i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// One registration per resource store. Changing languages creates a new
// useT view of the same store, while a module reload resets this set.
const registered = new WeakSet<object>();

// Fork-owned copy for the reference rate table, in English and Simplified
// Chinese; every other language reads the English.

declare global {
  interface I18nResources {
    "reference-rates": typeof en;
  }
}

export const REFERENCE_RATES_NAMESPACE = "reference-rates";
export const REFERENCE_RATES_BUNDLES = { en, "zh-Hans": zhHans } as const;

/** `useT` for the reference rate table's own namespace. */
export function useReferenceRatesT() {
  const translation = useT(REFERENCE_RATES_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const resources = i18n.store;
  const known = registered.has(resources);
  const enReady = i18n.hasResourceBundle("en", REFERENCE_RATES_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", REFERENCE_RATES_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", REFERENCE_RATES_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", REFERENCE_RATES_NAMESPACE, zhHans, true, true);
  registered.add(resources);
  if (known || enReady || zhReady) {
    queueMicrotask(() => invalidateTranslationNamespace(i18n, REFERENCE_RATES_NAMESPACE));
  }
  return translation;
}
