"use client";

import { useContext, useEffect, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useConfigStore } from "@multica/core/config";
import { platformAdminAccessOptions } from "@multica/core/company-usage";
import { PLATFORM_ADMIN_GATE_FLAG } from "@multica/core/feature-flags";

export interface PlatformBoardAccess {
  /** Whether platform_admin_gate is on. Off means the board is open to everyone. */
  gateOn: boolean;
  /** False while the gate is on and the platform administrator check is pending. */
  ready: boolean;
  /** Whether the viewer may stay on the board. */
  allowed: boolean;
}

/**
 * The route layer of the platform management board's gate (VTX-380).
 * With platform_admin_gate off anyone signed in may open the board; with it
 * on only a platform administrator may. A failed check counts as "no".
 */
export function usePlatformBoardAccess(): PlatformBoardAccess {
  const gateOn = useConfigStore((state) => state.featureFlags?.[PLATFORM_ADMIN_GATE_FLAG] ?? false);
  const client = useContext(QueryClientContext);
  const [state, setState] = useState<{ gateOn: boolean; ready: boolean; isAdmin: boolean }>({
    gateOn,
    ready: !gateOn,
    isAdmin: false,
  });

  useEffect(() => {
    if (!gateOn) {
      setState({ gateOn: false, ready: true, isAdmin: false });
      return;
    }
    if (!client) {
      setState({ gateOn: true, ready: true, isAdmin: false });
      return;
    }
    let alive = true;
    setState((prev) => (prev.gateOn ? { ...prev, ready: false } : { gateOn: true, ready: false, isAdmin: false }));
    client
      .fetchQuery(platformAdminAccessOptions())
      .then((data) => {
        if (alive) setState({ gateOn: true, ready: true, isAdmin: data.is_platform_admin });
      })
      .catch(() => {
        if (alive) setState({ gateOn: true, ready: true, isAdmin: false });
      });
    return () => {
      alive = false;
    };
  }, [gateOn, client]);

  if (state.gateOn !== gateOn) {
    return { gateOn, ready: !gateOn, allowed: !gateOn };
  }
  return {
    gateOn,
    ready: state.ready,
    allowed: !gateOn || (state.ready && state.isAdmin),
  };
}
