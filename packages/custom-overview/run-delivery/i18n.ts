"use client";

import { invalidateTranslationNamespace, useT } from "@multica/views/i18n";
import en from "./locales/en.json";
import zhHans from "./locales/zh-Hans.json";

declare global {
  interface I18nResources {
    "run-delivery": typeof en;
  }
}

const bundles = { en, "zh-Hans": zhHans };
const registered = new WeakSet<object>();

export function useRunT() {
  const translation = useT("run-delivery");
  const { i18n } = translation;
  if (!i18n.addResourceBundle || registered.has(i18n.store)) return translation;
  const previous = i18n.hasResourceBundle("en", "run-delivery");
  for (const [locale, bundle] of Object.entries(bundles)) {
    i18n.addResourceBundle(locale, "run-delivery", bundle, true, true);
  }
  registered.add(i18n.store);
  if (previous) queueMicrotask(() => invalidateTranslationNamespace(i18n, "run-delivery"));
  return translation;
}
