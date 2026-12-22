"use client";

import { invalidateTranslationNamespace, useT } from "../i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

// Run timing copy is its own namespace in English and Simplified Chinese,
// registered on first use like the boards' (see ../boards/i18n.ts). Every
// other language reads the English through i18next's fallback.

declare global {
  interface I18nResources {
    run_timing: typeof en;
  }
}

export const RUN_TIMING_NAMESPACE = "run_timing";
export const RUN_TIMING_BUNDLES = { en, "zh-Hans": zhHans } as const;

const registered = new WeakSet<object>();

export function useRunTimingT() {
  const translation = useT(RUN_TIMING_NAMESPACE);
  const { i18n } = translation;
  if (typeof i18n.addResourceBundle !== "function") return translation;
  const known = registered.has(i18n.store);
  const enReady = i18n.hasResourceBundle("en", RUN_TIMING_NAMESPACE);
  const zhReady = i18n.hasResourceBundle("zh-Hans", RUN_TIMING_NAMESPACE);
  if (known && enReady && zhReady) return translation;

  if (!known || !enReady) i18n.addResourceBundle("en", RUN_TIMING_NAMESPACE, en, true, true);
  if (!known || !zhReady) i18n.addResourceBundle("zh-Hans", RUN_TIMING_NAMESPACE, zhHans, true, true);
  registered.add(i18n.store);
  if (known || enReady || zhReady) {
    // A hot reload can replace the bundle behind an already memoized lookup.
    queueMicrotask(() => invalidateTranslationNamespace(i18n, RUN_TIMING_NAMESPACE));
  }
  return translation;
}
