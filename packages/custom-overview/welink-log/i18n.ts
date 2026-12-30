"use client";

import { invalidateTranslationNamespace, useT } from "@multica/views/i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// One registration per resource store. Changing languages creates a new
// useT view of the same store, while a module reload resets this set.
const registered = new WeakSet<object>();

// Fork-owned copy kept beside the page, in English and Simplified Chinese;
// every other language reads the English. Same registration as company
// usage.

declare global {
  interface I18nResources {
    "welink-log": typeof en;
  }
}

export const WELINK_LOG_NAMESPACE = "welink-log";
export const WELINK_LOG_BUNDLES = { en, "zh-Hans": zhHans } as const;

/** `useT` for the WeLink notification settings page's own namespace. */
export function useWelinkLogT() {
  const translation = useT(WELINK_LOG_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const resources = i18n.store;
  const known = registered.has(resources);
  const enReady = i18n.hasResourceBundle("en", WELINK_LOG_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", WELINK_LOG_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", WELINK_LOG_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", WELINK_LOG_NAMESPACE, zhHans, true, true);
  registered.add(resources);
  if (known || enReady || zhReady) {
    queueMicrotask(() => invalidateTranslationNamespace(i18n, WELINK_LOG_NAMESPACE));
  }
  return translation;
}
