"use client";

import type { CSSProperties } from "react";
import { Bot } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";

/** Multica's Bot icon in a soft robot tile, used where the reference shows a robot illustration. */
export function BotGlyph({
  size = 64,
  tone = "blue",
  className,
}: {
  size?: number;
  tone?: "blue" | "purple" | "teal" | "red" | "green" | "cyan";
  className?: string;
}) {
  return (
    <span
      className={cn("bot-glyph", `bot-tone-${tone}`, className)}
      style={{ "--bot-size": `${size}px` } as CSSProperties}
      aria-hidden="true"
    >
      <Bot />
    </span>
  );
}
