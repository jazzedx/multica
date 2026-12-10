"use client";

import { invalidateTranslationNamespace, useT } from "../i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

let boardsBundlesDigest = "";
function boardsBundlesSignature() {
  return JSON.stringify(BOARDS_BUNDLES);
}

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
  // Outside an I18nProvider there is no instance to add to. Asked per
  // language: instances can share one language's resources and not another's.
  if (typeof i18n.addResourceBundle === "function") {
    const signature = boardsBundlesSignature();
    const bundleChanged = signature !== boardsBundlesDigest;
    for (const [language, bundle] of Object.entries(BOARDS_BUNDLES)) {
      i18n.addResourceBundle(language, BOARDS_NAMESPACE, bundle, true, true);
    }
    if (bundleChanged) {
      boardsBundlesDigest = signature;
      invalidateTranslationNamespace(i18n, BOARDS_NAMESPACE);
    }
  }
  return translation;
}
