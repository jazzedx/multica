"use client";

import type { useT } from "../i18n";
import { invalidateTranslationNamespace } from "../i18n";

type I18n = ReturnType<typeof useT>["i18n"];

const registered = new WeakMap<object, Set<string>>();

/**
 * Adds a small fork-owned namespace to the running i18next instance, before its
 * first lookup. Such copy exists in English and Simplified Chinese only; every
 * other language reads the English through i18next's fallback. Works like
 * `useBoardsT`, for features too small to carry their own loader.
 */
export function registerForkCopy(
  i18n: I18n,
  namespace: string,
  bundles: { en: object; "zh-Hans": object },
) {
  if (typeof i18n.addResourceBundle !== "function") return;
  const known = registered.get(i18n.store) ?? new Set<string>();
  const missing = (["en", "zh-Hans"] as const).filter(
    (locale) => !known.has(namespace) || !i18n.hasResourceBundle(locale, namespace),
  );
  if (!missing.length) return;
  const replacing = missing.some((locale) => i18n.hasResourceBundle(locale, namespace));
  for (const locale of missing) i18n.addResourceBundle(locale, namespace, bundles[locale], true, true);
  const reload = replacing || known.has(namespace);
  registered.set(i18n.store, known.add(namespace));
  // Only a hot reload or a removed bundle leaves an older lookup behind.
  if (reload) queueMicrotask(() => invalidateTranslationNamespace(i18n, namespace));
}
