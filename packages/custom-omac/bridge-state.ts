"use client";

import { useEffect, useRef, useState } from "react";
import { OmacBridgeError, type BridgeSocketStatus, type OmacBridge } from "./bridge-client";
import type { BridgeState } from "./model";
import { OMAC_COPY } from "./copy";

export type OmacConnectionStatus = "loading" | "connected" | "reconnecting" | "error";

export const OMAC_POLL_INTERVAL_MS = 5_000;
export const OMAC_RECONNECT_ERROR_AFTER_MS = 15_000;
export const OMAC_POLL_FAILURE_THRESHOLD = 3;

export interface OmacBridgeStateHandle {
  state: BridgeState;
  setState: (state: BridgeState) => void;
  connection: OmacConnectionStatus;
  connectionError: string | null;
  /** True while the hook is polling `/api/state` because the live socket is down. */
  polling: boolean;
  reconnect: () => void;
}

const EMPTY_STATE: BridgeState = { contracts: [] };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : OMAC_COPY.unknownError;
}

function connectionErrorText(error: unknown): string {
  if (error instanceof OmacBridgeError) return error.message;
  return `${OMAC_COPY.connectionFailed} ${errorText(error)}`;
}

/**
 * The bridge connection every OMAC surface shares: initial state read,
 * WebSocket subscription with automatic reconnect, and HTTP polling while the
 * live socket is unavailable. Keeping it here lets a parent (the dual-cabin
 * cockpit) own the contract state while the workspace below renders the same
 * studio and board the console page does.
 */
export function useOmacBridgeState(client: OmacBridge): OmacBridgeStateHandle {
  const [state, setState] = useState<BridgeState>(EMPTY_STATE);
  const [connection, setConnection] = useState<OmacConnectionStatus>("loading");
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const firstFailureAt = useRef<number | null>(null);
  const pollFailures = useRef(0);
  const wsPhase = useRef<BridgeSocketStatus["phase"]>("connecting");

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    firstFailureAt.current = null;
    pollFailures.current = 0;
    wsPhase.current = "connecting";
    setConnection("loading");
    setConnectionError(null);

    void client.getState().then((nextState) => {
      if (!active) return;
      setState(nextState);
      if (wsPhase.current === "reconnecting") {
        setConnection("reconnecting");
      } else {
        setConnection("connected");
        setConnectionError(null);
      }
    }).catch((error: unknown) => {
      if (!active) return;
      setConnection("error");
      setConnectionError(connectionErrorText(error));
    });

    const handleStatus = (status: BridgeSocketStatus) => {
      if (!active) return;
      wsPhase.current = status.phase;
      if (status.phase !== "reconnecting") return;
      if (firstFailureAt.current === null) firstFailureAt.current = Date.now();
      setConnection("reconnecting");
      setConnectionError(connectionErrorText(status.error ?? new Error(OMAC_COPY.websocketFailed)));
    };

    try {
      unsubscribe = client.subscribe((nextState) => {
        if (!active) return;
        wsPhase.current = "open";
        firstFailureAt.current = null;
        pollFailures.current = 0;
        setState(nextState);
        setConnection("connected");
        setConnectionError(null);
      }, (error) => {
        if (!active) return;
        setConnection("error");
        setConnectionError(connectionErrorText(error));
      }, handleStatus);
    } catch (error) {
      setConnection("error");
      setConnectionError(connectionErrorText(error));
    }

    return () => {
      active = false;
      unsubscribe();
    };
  }, [client, connectionAttempt]);

  // While the live socket is down (or the initial read failed), poll the
  // server snapshot so the view keeps real server state during the outage.
  useEffect(() => {
    if (connection !== "reconnecting" && connection !== "error") return;
    let cancelled = false;
    setPolling(true);

    const poll = async () => {
      if (cancelled) return;
      try {
        const nextState = await client.getState();
        if (cancelled) return;
        pollFailures.current = 0;
        firstFailureAt.current = Date.now();
        setState(nextState);
        if (wsPhase.current === "open") {
          setConnection("connected");
          setConnectionError(null);
        } else {
          setConnection("reconnecting");
        }
      } catch (error) {
        if (cancelled) return;
        pollFailures.current += 1;
        const elapsed = firstFailureAt.current === null ? 0 : Date.now() - firstFailureAt.current;
        if (
          pollFailures.current >= OMAC_POLL_FAILURE_THRESHOLD ||
          (elapsed >= OMAC_RECONNECT_ERROR_AFTER_MS && pollFailures.current >= 1)
        ) {
          setConnection("error");
        }
        setConnectionError(connectionErrorText(error));
      }
    };

    const timer = setInterval(() => {
      void poll();
    }, OMAC_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
      setPolling(false);
    };
  }, [client, connection]);

  return {
    state,
    setState,
    connection,
    connectionError,
    polling,
    reconnect: () => setConnectionAttempt((attempt) => attempt + 1),
  };
}
