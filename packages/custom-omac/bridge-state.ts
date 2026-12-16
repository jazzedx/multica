"use client";

import { useEffect, useState } from "react";
import type { OmacBridge } from "./bridge-client";
import type { BridgeState } from "./model";
import { OMAC_COPY } from "./copy";

export type OmacConnectionStatus = "loading" | "connected" | "error";

export interface OmacBridgeStateHandle {
  state: BridgeState;
  setState: (state: BridgeState) => void;
  connection: OmacConnectionStatus;
  connectionError: string | null;
  reconnect: () => void;
}

const EMPTY_STATE: BridgeState = { contracts: [] };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : OMAC_COPY.unknownError;
}

/**
 * The bridge connection every OMAC surface shares: initial state read,
 * WebSocket subscription and reconnect. Keeping it here lets a parent (the
 * dual-cabin cockpit) own the contract state for version badges while the
 * workspace below renders the same studio and board the console page does.
 */
export function useOmacBridgeState(client: OmacBridge): OmacBridgeStateHandle {
  const [state, setState] = useState<BridgeState>(EMPTY_STATE);
  const [connection, setConnection] = useState<OmacConnectionStatus>("loading");
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [connectionAttempt, setConnectionAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    setConnection("loading");
    setConnectionError(null);

    void client.getState().then((nextState) => {
      if (!active) return;
      setState(nextState);
      setConnection("connected");
    }).catch((error: unknown) => {
      if (!active) return;
      setConnection("error");
      setConnectionError(`${OMAC_COPY.connectionFailed} ${errorText(error)}`);
    });

    try {
      unsubscribe = client.subscribe((nextState) => {
        if (!active) return;
        setState(nextState);
        setConnection("connected");
        setConnectionError(null);
      }, (error) => {
        if (!active) return;
        setConnection("error");
        setConnectionError(error.message);
      });
    } catch (error) {
      setConnection("error");
      setConnectionError(errorText(error));
    }

    return () => {
      active = false;
      unsubscribe();
    };
  }, [client, connectionAttempt]);

  return {
    state,
    setState,
    connection,
    connectionError,
    reconnect: () => setConnectionAttempt((attempt) => attempt + 1),
  };
}
