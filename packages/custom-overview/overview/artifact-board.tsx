"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Skeleton } from "@multica/ui/components/ui/skeleton";

interface ArtifactBoardProps {
  /** Same-origin URL of the original HTML artifact. */
  src: string;
  title: string;
}

/**
 * The collaboration boards are standalone HTML documents. They fill the
 * viewport the page gives them; each document lays out inside that frame.
 */
export function ArtifactBoard({ src, title }: ArtifactBoardProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);

  const syncTheme = useCallback(() => {
    const root = frameRef.current?.contentDocument?.documentElement;
    if (!root) return;
    const theme = document.documentElement.classList.contains("dark") ? "dark" : "light";
    if (root.dataset.theme !== theme) root.dataset.theme = theme;
  }, []);

  useEffect(() => {
    setLoaded(false);
  }, [src]);

  useEffect(() => {
    const themeObserver = new MutationObserver(() => syncTheme());
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => themeObserver.disconnect();
  }, [syncTheme]);

  const handleLoad = () => {
    setLoaded(true);
    syncTheme();
  };

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl border bg-card">
      {!loaded && <Skeleton className="absolute inset-0 rounded-none" />}
      <iframe
        ref={frameRef}
        src={src}
        title={title}
        loading="eager"
        onLoad={handleLoad}
        className="block h-full w-full border-0 bg-card"
      />
    </div>
  );
}
