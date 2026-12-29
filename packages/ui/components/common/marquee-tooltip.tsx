"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { cn } from "@multica/ui/lib/utils";
import { DeferredTooltip } from "./deferred-tooltip";
import { isContentTruncated } from "./truncated-tooltip";

const MARQUEE_TITLE_SELECTOR = "[data-marquee-title]";

function titleElement(el: HTMLElement): HTMLElement | null {
  if (el.matches(MARQUEE_TITLE_SELECTOR)) return el;
  return el.querySelector<HTMLElement>(MARQUEE_TITLE_SELECTOR);
}

/**
 * Whether the title inside `el` is cut off. The title may carry decorative
 * copies (the running-agent shimmer), so measure its own text node when the
 * browser can lay it out, and fall back to the element's scroll width.
 */
export function isMarqueeTitleTruncated(el: HTMLElement): boolean {
  const title = titleElement(el);
  if (!title) return isContentTruncated(el);
  const first = title.firstChild;
  if (first && first.nodeType === 3) {
    const range = document.createRange();
    range.selectNode(first);
    // jsdom has no Range geometry; fall through to the element's scroll width.
    const rect = typeof range.getBoundingClientRect === "function" ? range.getBoundingClientRect() : null;
    range.detach?.();
    if (rect && rect.width > 0) return rect.width > title.clientWidth;
  }
  return title.scrollWidth > title.clientWidth;
}

/**
 * One line of text that scrolls to its end and back while it is wider than
 * its viewport, so the whole title can be read without wrapping. Under the
 * system reduced-motion setting the track stops and wraps instead.
 */
export function MarqueeText({ text, className }: { text: string; className?: string }) {
  const viewportRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [shift, setShift] = useState(0);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const measureEl = measureRef.current;
    if (!viewport || !measureEl) return;
    // Measure the title's natural (single-line) width, never the scrolling
    // track: under `prefers-reduced-motion` the track wraps to the bubble's
    // width, so its own scrollWidth shrinks to the viewport and the shift
    // flips between 0 and overflow on every ResizeObserver report — the
    // bubble then jitters between wrapped and clipped forever (VTX-528).
    // The hidden nowrap measure node keeps that width independent of the
    // track's wrapping.
    const measure = () => {
      const next = measureEl.scrollWidth - viewport.clientWidth;
      setShift(next > 0 ? next : 0);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(measureEl);
    return () => observer.disconnect();
  }, [text]);

  const duration = Math.min(14, Math.max(4, 2 + shift / 40));
  return (
    <span
      ref={viewportRef}
      className={cn("relative block max-w-[min(17.5rem,calc(100vw-3rem))] overflow-hidden", className)}
    >
      <span
        ref={measureRef}
        aria-hidden="true"
        data-marquee-measure=""
        className="pointer-events-none invisible absolute top-0 left-0 inline-block whitespace-nowrap"
      >
        {text}
      </span>
      <span
        data-marquee-track=""
        data-marquee-scroll={shift > 0 ? "" : undefined}
        className={cn("inline-block whitespace-nowrap", shift > 0 && "marquee-track")}
        style={
          shift > 0
            ? ({ "--marquee-shift": `-${shift}px`, "--marquee-duration": `${duration}s` } as CSSProperties)
            : undefined
        }
      >
        {text}
      </span>
    </span>
  );
}

/**
 * Hover bubble for a task title that is cut off with an ellipsis: shows the
 * full name in a one-line marquee when it still overflows the bubble. Stays
 * closed when the title fits. The trigger must contain the title marked with
 * `data-marquee-title` and forward its ref and pointer handlers.
 */
export function TruncatedMarqueeTooltip({
  content,
  children,
}: {
  /** Full title shown when the trigger's title is truncated. */
  content: string;
  /** The trigger element, cloned with hover handlers and an anchor ref. */
  children: ReactElement<Record<string, unknown>>;
}) {
  if (!content) return children;
  return (
    <DeferredTooltip
      trigger={children}
      content={<MarqueeText text={content} />}
      side="top"
      shouldOpen={isMarqueeTitleTruncated}
      openOnFocus
      contentClassName="px-3 py-1.5 text-label font-medium"
    />
  );
}
