"use client";

import { useEffect, useRef, useState } from "react";
import type { Agent } from "@multica/core/types";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@multica/ui/components/ui/alert-dialog";
import { Button } from "@multica/ui/components/ui/button";
import { useT } from "../../i18n";
import { useSharedAgentsT } from "./i18n";

/**
 * The author's sharing switch. Sharing and Access are separate settings: a
 * shared agent whose Access is still "Only me" reaches nobody, so that state is
 * named here instead of being changed for the author.
 */
export function SharedAgentOwnerControls({
  agent,
  onUpdate,
  onOpenAccess,
}: {
  agent: Agent;
  /** Reports its own errors and rejects when the update failed. */
  onUpdate: (id: string, data: Record<string, unknown>) => Promise<void>;
  onOpenAccess: () => void;
}) {
  const { t } = useT("agents");
  const { t: sharedT } = useSharedAgentsT();
  const [confirmStop, setConfirmStop] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const share = async () => {
    const reachesNobody = agent.permission_mode !== "public_to";
    try {
      await onUpdate(agent.id, { share_definition: true });
    } catch {
      return;
    }
    // Opening Access rewrites the URL, so skip it once the author has left.
    if (reachesNobody && mounted.current) onOpenAccess();
  };
  const stop = () => {
    setConfirmStop(false);
    void onUpdate(agent.id, {
      share_definition: false,
      permission_mode: "private",
      invocation_targets: [],
    }).catch(() => {});
  };

  return (
    <div className="space-y-2">
      <p className="text-body text-muted-foreground">{t(($) => $.definition.help)}</p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => (agent.share_definition ? setConfirmStop(true) : void share())}
      >
        {agent.share_definition ? t(($) => $.definition.stop) : t(($) => $.definition.share)}
      </Button>
      {agent.share_definition && agent.permission_mode !== "public_to" && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-body text-warning">
          <span>{sharedT(($) => $.access.nobody)}</span>
          <Button variant="outline" size="xs" onClick={onOpenAccess}>
            {sharedT(($) => $.access.open)}
          </Button>
        </div>
      )}
      <AlertDialog open={confirmStop} onOpenChange={setConfirmStop}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="break-all">
              {sharedT(($) => $.stop.title, { name: agent.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>{sharedT(($) => $.stop.description)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.detail.archive_dialog_cancel)}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={stop}>
              {t(($) => $.definition.stop)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
