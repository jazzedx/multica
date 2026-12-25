"use client";

import { useT } from "../i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// Copy for what the fork adds to the knowledge base. It is its own namespace,
// kept beside the feature instead of in the shared locale files, and written in
// English and Simplified Chinese; every other language reads the English
// through i18next's fallback.

declare global {
  interface I18nResources {
    docs_fork: typeof en;
  }
}

export const DOCS_FORK_NAMESPACE = "docs_fork";
export const DOCS_FORK_BUNDLES = { en, "zh-Hans": zhHans } as const;

/**
 * `useT` for the fork's knowledge base namespace. The bundles join the i18next
 * instance the first time a component renders, before its first lookup, so the
 * app's locale entries do not have to know about them.
 */
export function useDocsForkT() {
  const translation = useT(DOCS_FORK_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  for (const [language, bundle] of Object.entries(DOCS_FORK_BUNDLES)) {
    if (!i18n.hasResourceBundle(language, DOCS_FORK_NAMESPACE)) {
      i18n.addResourceBundle(language, DOCS_FORK_NAMESPACE, bundle, true, true);
    }
  }
  return translation;
}
