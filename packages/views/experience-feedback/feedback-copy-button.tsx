"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Check, Copy, ChevronDown } from "@multica/ui/icons";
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
 * link in the dropdown for other contexts. Clicks never open the row.
 */
export function FeedbackCopyButton({
  target,
  className,
  size = "sm",
}: {
  target: FeedbackCopyTarget;
  className?: string;
  size?: "sm" | "xs";
}) {
  const [copied, setCopied] = useState(false);

  const copy = async (text: string, label: string) => {
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
      toast.success(`已复制：${label}`);
    } else {
      toast.error("复制失败，请手动选择");
    }
  };

  const fullRef = [target.display_id, target.title].filter(Boolean).join(" ");
  const markdownLink = target.url
    ? `[${fullRef}](${target.url})`
    : `[${fullRef}]`;

  const stop = (event: React.MouseEvent) => event.stopPropagation();

  return (
    <span
      className={cn("inline-flex items-center gap-0.5", className)}
      onClick={stop}
    >
      <button
        type="button"
        aria-label="复制单号和标题"
        title="复制单号和标题"
        onClick={(event) => {
          event.stopPropagation();
          void copy(fullRef, "单号 + 标题");
        }}
        className={cn(
          "inline-flex items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          size === "xs" ? "size-4" : "size-5",
        )}
      >
        {copied ? (
          <Check className={size === "xs" ? "size-3" : "size-3.5"} aria-hidden />
        ) : (
          <Copy className={size === "xs" ? "size-3" : "size-3.5"} aria-hidden />
        )}
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label="更多复制格式"
              title="更多复制格式"
              onClick={(event) => event.stopPropagation()}
              className={cn(
                "inline-flex items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                size === "xs" ? "size-4" : "size-5",
              )}
            />
          }
        >
          <ChevronDown className={size === "xs" ? "size-3" : "size-3.5"} aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" onClick={stop}>
          <DropdownMenuItem onClick={() => void copy(fullRef, "单号 + 标题")}>
            复制单号 + 标题
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void copy(target.display_id, "单号")}>
            仅复制单号
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void copy(markdownLink, "Markdown 链接")}>
            复制为 Markdown 链接
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}
