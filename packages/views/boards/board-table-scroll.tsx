"use client";

import {
  useRef,
  type ReactNode,
  type RefObject,
  type UIEventHandler,
} from "react";
import { cn } from "@multica/ui/lib/utils";

/** Matches collab-board-style-guide §10 — body scroll cap, header stays put. */
export const BOARD_TABLE_BODY_MAX_CLASS = "max-h-[min(620px,62vh)]";

export function BoardTableScroll({
  tableClassName,
  colGroup,
  headerRow,
  children,
  bodyRef,
  footer,
  size = "default",
  headerClassName,
}: {
  tableClassName: string;
  colGroup: ReactNode;
  headerRow: ReactNode;
  children: ReactNode;
  bodyRef?: RefObject<HTMLDivElement | null>;
  footer?: ReactNode;
  /** `fill` grows with a flex parent (full-height lists); default caps body height for board panels. */
  size?: "default" | "fill";
  headerClassName?: string;
}) {
  const headerScrollRef = useRef<HTMLDivElement>(null);

  const onBodyScroll: UIEventHandler<HTMLDivElement> = (event) => {
    const left = event.currentTarget.scrollLeft;
    if (headerScrollRef.current && headerScrollRef.current.scrollLeft !== left) {
      headerScrollRef.current.scrollLeft = left;
    }
  };

  const tableClass = cn("w-full table-fixed border-collapse text-caption", tableClassName);

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden",
        size === "fill" ? "min-h-0 flex-1" : BOARD_TABLE_BODY_MAX_CLASS,
      )}
    >
      <div
        ref={headerScrollRef}
        className={cn(
          "shrink-0 overflow-x-auto overflow-y-hidden border-b text-muted-foreground shadow-[0_1px_0_0_var(--border)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          headerClassName ?? "bg-card",
        )}
      >
        <table className={tableClass}>
          {colGroup}
          <thead>
            <tr>{headerRow}</tr>
          </thead>
        </table>
      </div>
      <div
        ref={bodyRef}
        className="min-h-0 flex-1 overflow-auto"
        onScroll={onBodyScroll}
      >
        <table className={tableClass}>
          {colGroup}
          <tbody>{children}</tbody>
        </table>
        {footer}
      </div>
    </div>
  );
}