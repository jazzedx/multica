"use client";

import { invalidateTranslationNamespace, useT } from "@multica/views/i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// One registration per resource store. Changing languages creates a new
// useT view of the same store, while a module reload resets this set.
const registered = new WeakSet<object>();

// Fork-owned copy kept beside the platform management board, in English and
// Simplified Chinese; every other language reads the English. Same
// registration as the platform administrators page.

declare global {
  interface I18nResources {
    "platform-board": typeof en;
  }
}

export const PLATFORM_BOARD_NAMESPACE = "platform-board";
export const PLATFORM_BOARD_BUNDLES = { en, "zh-Hans": zhHans } as const;

/** `useT` for the platform management board's own namespace. */
export function usePlatformBoardT() {
  const translation = useT(PLATFORM_BOARD_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const resources = i18n.store;
  const known = registered.has(resources);
  const enReady = i18n.hasResourceBundle("en", PLATFORM_BOARD_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", PLATFORM_BOARD_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", PLATFORM_BOARD_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", PLATFORM_BOARD_NAMESPACE, zhHans, true, true);
  registered.add(resources);
  if (known || enReady || zhReady) {
    queueMicrotask(() => invalidateTranslationNamespace(i18n, PLATFORM_BOARD_NAMESPACE));
  }
  return translation;
}
