"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { toast } from "sonner";
import { Check, Copy } from "@multica/ui/icons";
import { copyText } from "@multica/ui/lib/clipboard";
import { cn } from "@multica/ui/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";

export interface FeedbackCopyTarget {
  display_id: string;
  title: string;
  url?: string;
}

/**
 * Copies a feedback reference in the shape readers paste into chat or docs:
 * `单号 标题` by default (Ones' behaviour), with the bare id and a Markdown
 * link in the dropdown for other contexts. The button stays hidden until the
 * row is hovered (`revealOnHover`), and hovering it highlights it and opens
 * the format menu straight away. Clicks never open the row.
 */
export function FeedbackCopyButton({
  target,
  className,
  size = "sm",
  revealOnHover = false,
}: {
  target: FeedbackCopyTarget;
  className?: string;
  size?: "sm" | "xs";
  /** Hidden until the surrounding `group` row is hovered. */
  revealOnHover?: boolean;
}) {
  const { t } = useT("issues");
  const referenceLabel = t(($) => $.feedback_board.copy_ref);
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<number | null>(null);

  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setOpen(false);
    }, 150);
  }, [cancelClose]);

  useEffect(() => cancelClose, [cancelClose]);

  const copy = async (text: string) => {
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
      toast.success(t(($) => $.feedback_board.copied));
    } else {
      toast.error(t(($) => $.feedback_board.copy_failed));
    }
  };

  const fullRef = [target.display_id, target.title].filter(Boolean).join(" ");
  const markdownLink = target.url
    ? `[${fullRef}](${target.url})`
    : `[${fullRef}]`;

  const stop = (event: React.MouseEvent) => event.stopPropagation();

  return (
    <span
      className={cn(
        "inline-flex items-center",
        revealOnHover &&
          "opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100",
        open && "opacity-100",
        className,
      )}
      onClick={stop}
      onPointerEnter={() => {
        cancelClose();
        setOpen(true);
      }}
      onPointerLeave={scheduleClose}
    >
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          cancelClose();
          setOpen(next);
        }}
      >
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={referenceLabel}
              title={referenceLabel}
              onClick={(event) => {
                event.stopPropagation();
                void copy(fullRef);
              }}
              className={cn(
                "inline-flex items-center justify-center rounded-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                open
                  ? "bg-primary/10 text-primary ring-1 ring-primary/40"
                  : "text-muted-foreground hover:bg-primary/10 hover:text-primary hover:ring-1 hover:ring-primary/40",
                size === "xs" ? "size-4" : "size-5",
              )}
            />
          }
        >
          {copied ? (
            <Check className={size === "xs" ? "size-3" : "size-3.5"} aria-hidden />
          ) : (
            <Copy className={size === "xs" ? "size-3" : "size-3.5"} aria-hidden />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          sideOffset={2}
          onClick={stop}
          onPointerEnter={cancelClose}
          onPointerLeave={scheduleClose}
          className="min-w-44"
        >
          <DropdownMenuItem
            onClick={() => {
              void copy(fullRef);
              setOpen(false);
            }}
          >
            {referenceLabel}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              void copy(target.display_id);
              setOpen(false);
            }}
          >
            {t(($) => $.feedback_board.copy_id)}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              void copy(markdownLink);
              setOpen(false);
            }}
          >
            {t(($) => $.feedback_board.copy_link)}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}
