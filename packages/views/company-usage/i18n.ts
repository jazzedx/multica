"use client";

import { invalidateTranslationNamespace, useT } from "../i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// One registration per resource store. Changing languages creates a new
// useT view of the same store, while a module reload resets this set.
const registered = new WeakSet<object>();

// Fork-owned copy kept beside the page, in English and Simplified Chinese;
// every other language reads the English. Same registration as member-activity.

declare global {
  interface I18nResources {
    "company-usage": typeof en;
  }
}

export const COMPANY_USAGE_NAMESPACE = "company-usage";
export const COMPANY_USAGE_BUNDLES = { en, "zh-Hans": zhHans } as const;

/** `useT` for the company usage page's own namespace. */
export function useCompanyUsageT() {
  const translation = useT(COMPANY_USAGE_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const resources = i18n.store;
  const known = registered.has(resources);
  const enReady = i18n.hasResourceBundle("en", COMPANY_USAGE_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", COMPANY_USAGE_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", COMPANY_USAGE_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", COMPANY_USAGE_NAMESPACE, zhHans, true, true);
  registered.add(resources);
  if (known || enReady || zhReady) {
    queueMicrotask(() => invalidateTranslationNamespace(i18n, COMPANY_USAGE_NAMESPACE));
  }
  return translation;
}
