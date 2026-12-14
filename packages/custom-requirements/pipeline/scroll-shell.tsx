import type { ReactNode } from "react";

/**
 * Single scroll container for a requirement pipeline page. The dashboard shell
 * clips whatever overflows the content area, so the page has to own its
 * vertical scrollbar; diagram and form then travel together while the left
 * navigation stays put. The content column is centred inside the full-width
 * scroller so the bar sits on the content area's right edge, not next to the
 * card.
 */
export function PipelineScrollArea({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 sm:p-6">{children}</div>
    </div>
  );
}
