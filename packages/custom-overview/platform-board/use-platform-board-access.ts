"use client";

import { useContext, useEffect, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useConfigStore } from "@multica/core/config";
import { platformAdminAccessOptions } from "@multica/core/company-usage";
import { PLATFORM_ADMIN_GATE_FLAG } from "@multica/core/feature-flags";

export interface PlatformBoardAccess {
  /** Whether platform_admin_gate is on (kept for callers that display the flag). */
  gateOn: boolean;
  /** False while the platform administrator check is pending. */
  ready: boolean;
  /** Whether the viewer is a platform administrator and may see every workspace. */
  isAdmin: boolean;
  /** Every workspace member may open the platform-group boards (VTX-586). */
  allowed: boolean;
}

/**
 * The access layer of the platform-group boards (platform management, AI
 * delivery, silicon; VTX-586). Every signed-in workspace member may open them;
 * the platform administrator check only decides whether the board covers every
 * workspace or just the current one. A failed check counts as "not an
 * administrator", which keeps the viewer scoped to their own workspace.
 */
export function usePlatformBoardAccess(): PlatformBoardAccess {
  const gateOn = useConfigStore((state) => state.featureFlags?.[PLATFORM_ADMIN_GATE_FLAG] ?? false);
  const client = useContext(QueryClientContext);
  const [state, setState] = useState<{ ready: boolean; isAdmin: boolean }>({
    ready: !client,
    isAdmin: false,
  });

  useEffect(() => {
    if (!client) {
      setState({ ready: true, isAdmin: false });
      return;
    }
    let alive = true;
    setState((prev) => (prev.ready ? { ...prev, ready: false } : prev));
    client
      .fetchQuery(platformAdminAccessOptions())
      .then((data) => {
        if (alive) setState({ ready: true, isAdmin: data.is_platform_admin });
      })
      .catch(() => {
        if (alive) setState({ ready: true, isAdmin: false });
      });
    return () => {
      alive = false;
    };
  }, [client]);

  return {
    gateOn,
    ready: state.ready,
    isAdmin: state.isAdmin,
    allowed: true,
  };
}
