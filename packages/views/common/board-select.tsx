"use client";

import { Fragment } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { cn } from "@multica/ui/lib/utils";

/**
 * Base UI reads an empty string as "no selection", so an option whose value
 * is `""` ("ungrouped", "all projects", "all models") travels under this
 * sentinel.
 */
const UNSET = "__unset__";

export type BoardSelectOption = {
  value: string;
  label: string;
  /**
   * Options that share a group render together; a separator is drawn
   * wherever the group changes, so a toolbar can keep filters of different
   * kinds apart without a heading.
   */
  group?: string;
};

/**
 * The one toolbar dropdown of the boards and overview pages, in the task
 * board's workflow-picker shape: one line high, an optional field name, the
 * current choice, a chevron.
 *
 * The panel opens UNDER the trigger. Base UI's default `alignItemWithTrigger`
 * centres the selected item on the trigger, which puts the popup on top of the
 * control the reader just clicked; every board dropdown opts out here once
 * instead of each board rediscovering it.
 */
export function BoardSelect({
  value,
  options,
  onChange,
  label,
  ariaLabel,
  className,
  matchTriggerWidth = true,
}: {
  /** `""` matches the option whose value is `""` (usually "ungrouped" or "all"). */
  value: string;
  options: BoardSelectOption[];
  onChange: (value: string) => void;
  /** Field name shown before the current choice, e.g. "分组". */
  label?: string;
  ariaLabel: string;
  className?: string;
  /**
   * When false the panel grows from the trigger's width to fit its longest
   * option, capped at the viewport's available width. Use it for filters
   * whose option labels (e.g. workspace names) can outgrow the trigger.
   */
  matchTriggerWidth?: boolean;
}) {
  const items = options.map((option) => ({
    value: option.value === "" ? UNSET : option.value,
    label: option.label,
  }));
  const labelOf = (selected: unknown) =>
    items.find((item) => item.value === (selected === "" ? UNSET : selected))?.label ?? "";

  return (
    <Select
      value={value === "" ? UNSET : value}
      items={items}
      onValueChange={(next) => {
        if (next == null) return;
        onChange(next === UNSET ? "" : String(next));
      }}
    >
      <SelectTrigger
        size="sm"
        className={cn("h-7 min-w-0 gap-1 text-label font-medium", className)}
        aria-label={ariaLabel}
      >
        <SelectValue>
          {(selected) => (
            <span className="flex min-w-0 items-center gap-1">
              {label ? <span className="shrink-0 text-muted-foreground">{label}</span> : null}
              <span className="truncate text-left font-semibold text-foreground">{labelOf(selected)}</span>
            </span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        side="bottom"
        className={cn(
          !matchTriggerWidth &&
            "w-max min-w-(--anchor-width) max-w-(--available-width)",
        )}
      >
        {options.map((option, index) => (
          <Fragment key={option.value === "" ? UNSET : option.value}>
            {index > 0 && option.group !== options[index - 1]?.group ? <SelectSeparator /> : null}
            <SelectItem value={option.value === "" ? UNSET : option.value}>
              <span className="truncate">{option.label}</span>
            </SelectItem>
          </Fragment>
        ))}
      </SelectContent>
    </Select>
  );
}
