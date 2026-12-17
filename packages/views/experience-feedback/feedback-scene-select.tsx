"use client";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { cn } from "@multica/ui/lib/utils";
import type { FeedbackSceneGroup } from "./feedback-scene-catalog";

export function FeedbackSceneSelect({
  id,
  groups,
  value,
  onValueChange,
  className,
}: {
  id?: string;
  groups: readonly FeedbackSceneGroup[];
  value: string;
  onValueChange: (key: string) => void;
  className?: string;
}) {
  // The trigger shows only the leaf label; the group it lives under is
  // visible in the dropdown itself, so the trigger never reads like a path.
  const flatItems = groups.flatMap((g) =>
    g.items.map((item) => ({
      value: item.key,
      label: item.label,
    })),
  );

  return (
    <Select items={flatItems} value={value} onValueChange={(v) => v && onValueChange(v)}>
      <SelectTrigger id={id} className={cn("w-full", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-80">
        {groups.map((group) => (
          <SelectGroup key={group.id}>
            <SelectLabel>{group.label}</SelectLabel>
            {group.items.map((item) => (
              <SelectItem key={item.key} value={item.key} className="pl-6">
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}