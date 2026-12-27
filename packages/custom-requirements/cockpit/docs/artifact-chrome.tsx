"use client";

import { createContext, useContext } from "react";

export interface ArtifactChromeValue {
  /** Wide artifact column or narrow drawer. */
  surface: "panel" | "drawer";
  shellLabel: string;
  onClose?: () => void;
  closeLabel?: string;
}

export const ArtifactChromeContext = createContext<ArtifactChromeValue | null>(null);

export function useArtifactChrome(): ArtifactChromeValue | null {
  return useContext(ArtifactChromeContext);
}
