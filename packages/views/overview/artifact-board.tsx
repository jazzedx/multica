"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Skeleton } from "@multica/ui/components/ui/skeleton";

interface ArtifactBoardProps {
  /** Same-origin URL of the original HTML artifact. */
  src: string;
  title: string;
}

const MIN_HEIGHT = 640;

/**
 * The DEC-69 boards are standalone HTML documents (inline data + scripts).
 * Render them verbatim in a same-origin iframe, sized to their content, so the
 * workspace sees the original artifact instead of a re-implementation.
 */
export function ArtifactBoard({ src, title }: ArtifactBoardProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const [height, setHeight] = useState(MIN_HEIGHT);
  const [loaded, setLoaded] = useState(false);

  const syncTheme = useCallback(() => {
    const root = frameRef.current?.contentDocument?.documentElement;
    if (!root) return;
    const theme = document.documentElement.classList.contains("dark") ? "dark" : "light";
    if (root.dataset.theme !== theme) root.dataset.theme = theme;
  }, []);

  const measure = useCallback(() => {
    const frame = frameRef.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc?.body) return;
    syncTheme();
    const next = Math.max(doc.body.scrollHeight, doc.documentElement.scrollHeight, MIN_HEIGHT);
    setHeight((current) => (Math.abs(current - next) > 2 ? next : current));
  }, [syncTheme]);

  useEffect(() => {
    setHeight(MIN_HEIGHT);
    setLoaded(false);
  }, [src]);

  useEffect(() => {
    const themeObserver = new MutationObserver(() => syncTheme());
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener("resize", measure);
    return () => {
      observerRef.current?.disconnect();
      themeObserver.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, syncTheme]);

  const handleLoad = () => {
    setLoaded(true);
    syncTheme();
    measure();
    const body = frameRef.current?.contentDocument?.body;
    if (!body || typeof ResizeObserver === "undefined") return;
    observerRef.current?.disconnect();
    observerRef.current = new ResizeObserver(() => measure());
    observerRef.current.observe(body);
  };

  return (
    <div className="relative overflow-hidden rounded-xl border bg-surface">
      {!loaded && <Skeleton className="h-[640px] w-full rounded-none" />}
      <iframe
        ref={frameRef}
        src={src}
        title={title}
        loading="eager"
        onLoad={handleLoad}
        style={{ height: loaded ? height : 0 }}
        className="block w-full border-0"
      />
    </div>
  );
}
