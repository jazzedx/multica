"use client";

import { useMemo } from "react";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import { Filter } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { DELIVERED_COLUMN_ID } from "./task-board-data";
import { TASK_BOARD_COLUMNS } from "./columns";

const STAGE_OPTION_IDS = [
  ...TASK_BOARD_COLUMNS.map((col) => col.id),
  DELIVERED_COLUMN_ID,
] as const;

export function TaskListStageFilter({
  stageFilter,
  stageName,
  onChange,
}: {
  stageFilter: ReadonlySet<string> | null;
  stageName: (columnId: string) => string;
  onChange: (next: ReadonlySet<string> | null) => void;
}) {
  const { t } = useBoardsT();
  const active = stageFilter != null && stageFilter.size > 0;
  const allIds = useMemo(() => new Set<string>(STAGE_OPTION_IDS), []);

  return (
    <span className="inline-flex items-center gap-1">
      {t(($) => $.task.list.col_stage)}
      <Popover>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className={cn(
                "size-7 shrink-0 text-muted-foreground",
                active && "text-brand",
              )}
              aria-label={t(($) => $.task.list.stage_filter)}
            >
              <Filter className="size-3.5" aria-hidden />
            </Button>
          }
        />
        <PopoverContent align="start" className="w-56 gap-0 p-1">
          <div className="flex items-center justify-between gap-2 px-2 py-1.5">
            <span className="text-label font-semibold">{t(($) => $.task.list.stage_filter)}</span>
            {active ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-caption"
                onClick={() => onChange(null)}
              >
                {t(($) => $.task.list.stage_filter_clear)}
              </Button>
            ) : null}
          </div>
          <ul className="m-0 max-h-64 list-none overflow-y-auto p-0">
            {STAGE_OPTION_IDS.map((columnId) => {
              const checked = !active || stageFilter!.has(columnId);
              return (
                <li key={columnId}>
                  <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-caption hover:bg-surface-hover">
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(next) => {
                        const on = next === true;
                        const base = stageFilter ? new Set(stageFilter) : new Set(allIds);
                        if (on) base.add(columnId);
                        else base.delete(columnId);
                        if (base.size === 0 || base.size === allIds.size) {
                          onChange(null);
                          return;
                        }
                        onChange(base);
                      }}
                    />
                    <span className="min-w-0 flex-1 truncate">{stageName(columnId)}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </PopoverContent>
      </Popover>
    </span>
  );
}