"use client";

import { useT } from "../../i18n";
import type { DocImportDestination } from "./use-doc-import";

/** Names a destination the way the move dialog does. */
export function useDocDestinationLabel() {
  const { t } = useT("docs");
  return (destination: DocImportDestination): string => {
    if (destination.folderId !== null) return destination.title;
    return destination.visibility === "private"
      ? t(($) => $.move.private_root)
      : t(($) => $.move.workspace_root);
  };
}
