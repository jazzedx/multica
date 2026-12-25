"use client";

import type { CSSProperties } from "react";
import type { Label } from "@multica/core/types";
import { labelTextColor, paletteColor, paletteSlot } from "@multica/core/appearance";
import { X } from "@multica/ui/icons";
import { TooltipHint } from "@multica/ui/components/common/tooltip-hint";
import { useT } from "../i18n";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";

/**
 * How a chip paints. `color` (default) is the label's own palette color;
 * `neutral` and the two semantic tones drop the palette so the chip does not
 * compete with the surrounding hierarchy — board cards use them.
 */
export type LabelChipTone = "color" | "neutral" | "destructive" | "warning";

const TONE_CLASS: Record<Exclude<LabelChipTone, "color">, string> = {
  neutral: "bg-muted text-muted-foreground",
  destructive: "bg-destructive-soft text-destructive",
  warning: "bg-warning-soft text-warning",
};

interface LabelChipProps {
  label: Label;
  onRemove?: () => void;
  className?: string;
  /** @default "color" */
  tone?: LabelChipTone;
  /**
   * When true, show the full label name without truncation. Use this in
   * management/edit surfaces where users need to see or verify the exact
   * name. The default (false) truncates at 12rem to keep chips compact in
   * the issue sidebar and future board/list card rows.
   */
  fullName?: boolean;
}

/**
 * Renders a single label as a colored pill. If `onRemove` is provided, shows
 * an × button that calls it. Used in the issue-detail sidebar, the picker,
 * and the management dialog.
 *
 * SECURITY INVARIANT: `LabelChip` sets the color as the `--label-color`
 * custom property (`paletteColor` passes anything that is not a hex through)
 * and paints with `var(--label-color)`, trusting the backend's color format.
 * The backend's `normalizeColor` regex pins the value to
 * `^#?[0-9a-fA-F]{6}$`. A custom property is substituted wherever a theme's
 * CSS reads it, not only in this chip's background, so if that regex ever
 * loosens (named colors, `url(...)`, etc.) this becomes an injection vector
 * into every rule that uses the variable.
 */
export function LabelChip({ label, onRemove, className, fullName, tone = "color" }: LabelChipProps) {
  const { t } = useT("labels");
  const usesPalette = tone === "color";
  const textColor = usesPalette ? labelTextColor(label.color) : null;
  const nameClass = fullName ? "break-all" : "truncate max-w-48";
  const paintClass = usesPalette
    ? "bg-(--label-color) text-(--label-foreground)"
    : TONE_CLASS[tone];
  return (
    <span
      data-slot="label-chip"
      data-mc="label-chip"
      data-tone={tone}
      data-color={usesPalette ? label.color : undefined}
      data-palette={usesPalette ? (paletteSlot(label.color) ?? undefined) : undefined}
      // `min-w-0` lets the chip shrink when it is a flex item in a width-capped
      // container (the create toolbar's label pill). Without it the chip keeps
      // its content width and the parent clips it mid-shape; with it the inner
      // name truncates and the chip keeps its rounded ends.
      // Custom properties rather than inline colors, so a theme can restyle the
      // chip from `var(--label-color)` without `!important`.
      className={`inline-flex min-w-0 items-center gap-1 rounded-label px-2 py-0.5 text-caption font-medium ${paintClass} ${className ?? ""}`}
      style={
        usesPalette
          ? ({
              "--label-color": paletteColor(label.color),
              "--label-foreground": `var(--label-chip-color, ${textColor})`,
            } as CSSProperties)
          : undefined
      }
      // aria-label exposes the full name to screen readers when the span
      // visually truncates; sighted users get it from the hover tooltip,
      // which only opens when the name is actually cut off.
      aria-label={label.name}
    >
      <TruncatedTooltip content={fullName ? null : label.name}>
        <span className={nameClass}>{label.name}</span>
      </TruncatedTooltip>
      {onRemove && (
        <TooltipHint label={t(($) => $.remove_label, { name: label.name })}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            // bg-current/20 uses the computed text color so the hover state is
            // visible on both light and dark chip backgrounds. hover:bg-black/10
            // was invisible on darker chips (anything requiring light text).
            // eslint-disable-next-line no-restricted-syntax -- clear button inside a round label tag
            className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full hover:bg-current/20 focus:outline-none focus:ring-1 focus:ring-current"
            aria-label={t(($) => $.remove_label, { name: label.name })}
          >
            <X className="h-2.5 w-2.5" strokeWidth={2.5} />
          </button>
        </TooltipHint>
      )}
    </span>
  );
}
