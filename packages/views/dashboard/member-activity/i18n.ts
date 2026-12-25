"use client";

import { invalidateTranslationNamespace, useT } from "../../i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// One registration per resource store. Changing languages creates a new
// useT view of the same store, while a module reload resets this set.
const registered = new WeakSet<object>();

// Fork-owned copy kept beside the tab, in English and Simplified Chinese; every
// other language reads the English. Same registration as boards/i18n.ts.

declare global {
  interface I18nResources {
    "member-activity": typeof en;
  }
}

export const MEMBER_ACTIVITY_NAMESPACE = "member-activity";
export const MEMBER_ACTIVITY_BUNDLES = { en, "zh-Hans": zhHans } as const;

/** `useT` for the Member activity tab's own namespace. */
export function useMemberActivityT() {
  const translation = useT(MEMBER_ACTIVITY_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const resources = i18n.store;
  const known = registered.has(resources);
  const enReady = i18n.hasResourceBundle("en", MEMBER_ACTIVITY_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", MEMBER_ACTIVITY_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", MEMBER_ACTIVITY_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", MEMBER_ACTIVITY_NAMESPACE, zhHans, true, true);
  registered.add(resources);
  if (known || enReady || zhReady) {
    // A hot reload can replace the bundle behind an already memoized lookup.
    // Notify the shared subscribers after the current render completes.
    queueMicrotask(() => invalidateTranslationNamespace(i18n, MEMBER_ACTIVITY_NAMESPACE));
  }
  return translation;
}
