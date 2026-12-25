"use client";

import { useWorkspacePaths } from "@multica/core/paths";
import { AppLink } from "../../navigation";
import { useSharedAgentsT } from "./i18n";

/**
 * Stands in for the computer picker when the member has no computer of their
 * own. `newTab` keeps the current page, for a caller holding unsaved input.
 */
export function OwnComputerRequired({ newTab, onNavigate }: { newTab?: boolean; onNavigate?: () => void }) {
  const { t } = useSharedAgentsT();
  const paths = useWorkspacePaths();
  return (
    <p className="text-body text-muted-foreground">
      {t(($) => $.own_computer.required)}{" "}
      <AppLink
        className="text-foreground underline"
        href={paths.runtimes()}
        target={newTab ? "_blank" : undefined}
        onNavigateInPlace={onNavigate}
      >
        {t(($) => $.own_computer.connect)}
      </AppLink>
    </p>
  );
}
