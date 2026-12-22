/**
 * Shared frame of the detail drawers on the boards, so a server, a task and a
 * risk list open at the same width with the same header and padding.
 *
 * Width: the full screen on a phone; from `sm` up 45% of the window but never
 * under 28rem, which the tables inside need. These override the `w-3/4` and
 * `sm:max-w-sm` defaults of `SheetContent` through tailwind-merge, so keep the
 * variants spelled the way that component spells them.
 */
export const boardDrawerClass =
  "flex flex-col gap-0 bg-background p-0 data-[side=right]:w-full data-[side=right]:sm:w-[max(45%,28rem)] data-[side=right]:sm:max-w-full";

/** The header stays in place while the body scrolls. `pr-12` clears the close button. */
export const boardDrawerHeaderClass =
  "shrink-0 gap-2 border-b border-border py-4 pr-12 pl-5";

export const boardDrawerBodyClass = "min-h-0 flex-1 overflow-y-auto px-5 py-4";
