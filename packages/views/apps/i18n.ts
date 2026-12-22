"use client";

import { invalidateTranslationNamespace, useT } from "../i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// One registration per resource store. Changing languages creates a new
// useT view of the same store, while a module reload resets this set.
const registered = new WeakSet<object>();

// The fork's copy for connected apps is its own namespace, kept beside the module instead of in
// the shared locale files. It is written in English and Simplified Chinese;
// every other language reads the English through i18next's fallback.

declare global {
  interface I18nResources {
    fork_apps: typeof en;
  }
}

export const FORK_APPS_NAMESPACE = "fork_apps";
export const FORK_APPS_BUNDLES = { en, "zh-Hans": zhHans } as const;

/**
 * `useT` for the fork's connected apps namespace. The bundles join the i18next instance the
 * first time an app component renders, before its first lookup, so the app's
 * locale entries do not have to know about them.
 */
export function useForkAppsT() {
  const translation = useT(FORK_APPS_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const resources = i18n.store;
  const known = registered.has(resources);
  const enReady = i18n.hasResourceBundle("en", FORK_APPS_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", FORK_APPS_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", FORK_APPS_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", FORK_APPS_NAMESPACE, zhHans, true, true);
  registered.add(resources);
  if (known || enReady || zhReady) {
    // A hot reload can replace the bundle behind an already memoized lookup.
    // Notify the shared subscribers after the current render completes.
    queueMicrotask(() => invalidateTranslationNamespace(i18n, FORK_APPS_NAMESPACE));
  }
  return translation;
}
