"use client";

import { useCallback } from "react";
import { errorCode } from "@multica/core/api";
import { useSharedAgentsT } from "./i18n";
import en from "./locales/en.json";

/**
 * Words a save the server refuses because of sharing: a shared agent where only
 * a copy can run, or a copy where everybody's work arrives. Returns null for
 * every other error, which the form words itself.
 */
export function useSharedSaveError() {
  const { t } = useSharedAgentsT();
  return useCallback(
    (error: unknown): string | null => {
      const code = errorCode(error);
      if (!code || !Object.hasOwn(en.save_error, code)) return null;
      return t(($) => $.save_error[code as keyof typeof en.save_error]);
    },
    [t],
  );
}
