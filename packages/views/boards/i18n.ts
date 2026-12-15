"use client";

import { invalidateTranslationNamespace, useT } from "../i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// One registration per resource store. Changing languages creates a new
// useT view of the same store, while a module reload resets this set.
const registered = new WeakSet<object>();

// The boards' copy is its own namespace, kept beside the module instead of in
// the shared locale files. It is written in English and Simplified Chinese;
// every other language reads the English through i18next's fallback.

declare global {
  interface I18nResources {
    boards: typeof en;
  }
}

export const BOARDS_NAMESPACE = "boards";
export const BOARDS_BUNDLES = { en, "zh-Hans": zhHans } as const;

/**
 * `useT` for the boards' namespace. The bundles join the i18next instance the
 * first time a board component renders, before its first lookup, so the app's
 * locale entries do not have to know about them.
 */
export function useBoardsT() {
  const translation = useT(BOARDS_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const resources = i18n.store;
  const known = registered.has(resources);
  const enReady = i18n.hasResourceBundle("en", BOARDS_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", BOARDS_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", BOARDS_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", BOARDS_NAMESPACE, zhHans, true, true);
  registered.add(resources);
  if (known || enReady || zhReady) {
    // A hot reload can replace the bundle behind an already memoized lookup.
    // Notify the shared subscribers after the current render completes.
    queueMicrotask(() => invalidateTranslationNamespace(i18n, BOARDS_NAMESPACE));
  }
  return translation;
}
