"use client";

import { AlertCircle } from "@multica/ui/icons";
import { useT } from "../../i18n";
import { useSharedAgentsT } from "./i18n";

/** Agents list status that sharing decides, whatever the runtime's presence is. */
export function SharedStatus({ state }: { state: "choose_computer" | "unavailable" }) {
  const { t } = useT("agents");
  const { t: sharedT } = useSharedAgentsT();
  if (state === "choose_computer") {
    return (
      <span className="truncate text-muted-foreground" title={sharedT(($) => $.list.choose_computer_hint)}>
        {sharedT(($) => $.list.choose_computer)}
      </span>
    );
  }
  return (
    <>
      <AlertCircle className="size-3.5 shrink-0 text-warning" />
      <span className="truncate text-warning" title={t(($) => $.definition.revoked)}>
        {sharedT(($) => $.list.unavailable)}
      </span>
    </>
  );
}
