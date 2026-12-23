"use client";

import { useState } from "react";
import { AlertCircle, LoaderCircle, RefreshCw } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { PageHeader } from "@multica/views/layout/page-header";
import { OmacBridgeClient, type OmacBridge } from "./bridge-client";
import { useOmacBridgeState } from "./bridge-state";
import { OMAC_COPY } from "./copy";
import { OmacWorkspace, type OmacLinkedRequirement } from "./workspace";

export interface OmacConsolePageProps {
  bridge?: OmacBridge;
  /** Prefilled parent Epic for the first blueprint the studio plans. */
  initialParentIssueId?: string;
  linkedRequirement?: OmacLinkedRequirement | null;
}

export function OmacConsolePage({
  bridge,
  initialParentIssueId,
  linkedRequirement = null,
}: OmacConsolePageProps = {}) {
  const [ownedBridge] = useState(() => new OmacBridgeClient());
  const client = bridge ?? ownedBridge;
  const { state, setState, connection, connectionError, reconnect } = useOmacBridgeState(client);

  const connectionLabel = connection === "connected"
    ? OMAC_COPY.connected
    : connection === "loading"
      ? OMAC_COPY.connecting
      : connection === "reconnecting"
        ? OMAC_COPY.reconnecting
        : OMAC_COPY.disconnected;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <PageHeader className="bg-background">
        <h1 className="min-w-0 flex-1 truncate text-title-sm font-semibold max-sm:hidden">{OMAC_COPY.product}</h1>
        <div className="flex-1 sm:hidden" />
        <Badge variant={connection === "error" ? "destructive" : "outline"} className="max-lg:hidden">
          {connection === "loading" || connection === "reconnecting" ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
          {connectionLabel}
        </Badge>
        {connection === "error" ? (
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={OMAC_COPY.reconnect}
            onClick={reconnect}
          >
            <RefreshCw aria-hidden="true" />
          </Button>
        ) : null}
      </PageHeader>

      {connection === "reconnecting" ? (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2 text-label text-muted-foreground">
          <LoaderCircle className="size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{OMAC_COPY.reconnectingNotice}</span>
          <Button type="button" variant="outline" size="sm" onClick={reconnect}>
            <RefreshCw aria-hidden="true" />
            {OMAC_COPY.reconnect}
          </Button>
        </div>
      ) : null}

      {connection === "error" ? (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-destructive/10 px-4 py-2 text-label text-destructive">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span className="font-medium">{OMAC_COPY.disconnected}</span>
          <span className="min-w-0 flex-1 break-words">{connectionError ?? OMAC_COPY.connectionFailed}</span>
          <Button type="button" variant="outline" size="sm" onClick={reconnect}>
            <RefreshCw aria-hidden="true" />
            {OMAC_COPY.reconnect}
          </Button>
        </div>
      ) : null}

      <main className="min-h-0 flex-1">
        <OmacWorkspace
          bridge={client}
          state={state}
          onState={setState}
          initialParentIssueId={initialParentIssueId}
          linkedRequirement={linkedRequirement}
          serverAvailable={connection === "connected"}
        />
      </main>
    </div>
  );
}
