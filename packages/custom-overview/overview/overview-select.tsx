"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { cn } from "@multica/ui/lib/utils";

// Base UI treats an empty string as "no selection", so the "all" option that
// native selects used to express with value="" travels under this sentinel.
const EMPTY = "__all__";

export interface OverviewSelectOption {
  value: string;
  label: string;
}

/** Toolbar dropdown for the overview boards, matching the boards page filters. */
export function OverviewSelect({
  value,
  options,
  onChange,
  className,
  size = "sm",
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: {
  /** `""` selects the option whose value is `""` (usually "all"). */
  value: string;
  options: OverviewSelectOption[];
  onChange: (value: string) => void;
  className?: string;
  size?: "sm" | "default";
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  const items = options.map((option) => ({ value: option.value || EMPTY, label: option.label }));
  const labelOf = (next: unknown) =>
    items.find((item) => item.value === (next || EMPTY))?.label ?? "";
  return (
    <Select
      value={value || EMPTY}
      items={items}
      onValueChange={(next) => {
        if (next == null) return;
        onChange(next === EMPTY ? "" : String(next));
      }}
    >
      <SelectTrigger
        size={size}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className={cn("h-8 min-w-0 max-w-full", className)}
      >
        <SelectValue>
          {(selected) => <span className="truncate text-left">{labelOf(selected)}</span>}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false} side="bottom">
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            <span className="truncate">{item.label}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
