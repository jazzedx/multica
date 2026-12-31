"use client";

import { createContext, useContext, type ComponentType } from "react";
import type { WelinkRecipientGroup } from "@multica/core/welink-notify";

type LogProps = { workspaceId: string; groups: WelinkRecipientGroup[]; simulated?: boolean };
export const WeLinkLogSlot = createContext<ComponentType<LogProps> | null>(null);

export function WelinkLogTab(props: LogProps) {
  const Log = useContext(WeLinkLogSlot);
  return Log ? <Log key={props.workspaceId} {...props} /> : null;
}
