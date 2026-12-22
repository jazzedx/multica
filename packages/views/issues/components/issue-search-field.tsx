"use client";

import { isImeComposing } from "@multica/core/utils";
import { Search, X } from "@multica/ui/icons";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { Input } from "@multica/ui/components/ui/input";
import { cn } from "@multica/ui/lib/utils";

export function IssueSearchField({
  value,
  onChange,
  placeholder,
  clearLabel,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  clearLabel: string;
  className?: string;
}) {
  return (
    <div className={cn("relative w-64 max-w-[calc(100vw-3rem)] shrink-0", className)}>
      <Search
        aria-hidden
        className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="text"
        role="searchbox"
        inputMode="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if (event.key === "Escape" && value) {
            event.preventDefault();
            event.stopPropagation();
            onChange("");
          }
        }}
        aria-label={placeholder}
        placeholder={placeholder}
        className={cn("h-7 pl-7 text-caption", value ? "pr-7" : "pr-2")}
      />
      {value && (
        <IconButton
          type="button"
          variant="ghost"
          size="icon-xs"
          label={clearLabel}
          tooltipSide="bottom"
          onClick={() => onChange("")}
          className="absolute right-0.5 top-0.5 text-muted-foreground"
        >
          <X className="size-3" />
        </IconButton>
      )}
    </div>
  );
}
