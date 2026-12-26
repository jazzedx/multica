"use client";

import { useT } from "../i18n";
import { useEffect, useRef, type ReactNode } from "react";
import { Plus, Search } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@multica/ui/components/ui/input-group";
import { BoardSelect } from "../common/board-select";
import { experienceFeedbackTypeOptions } from "./feedback-labels";
import { isEditableShortcutTarget } from "@multica/core/shortcuts";

export function FeedbackToolbar({
  typeKey,
  sourceWorkspaceId = "",
  sourceOptions = [],
  titleSearch,
  onTypeChange,
  onSourceChange,
  onTitleSearchChange,
  onCreate,
  filterControl,
}: {
  typeKey: string;
  /** Selected source workspace id, or "" for all. */
  sourceWorkspaceId?: string;
  /** Workspaces that submitted feedback; empty hides the source filter. */
  sourceOptions?: { value: string; label: string }[];
  titleSearch: string;
  onTypeChange: (typeKey: string) => void;
  onSourceChange?: (sourceWorkspaceId: string) => void;
  onTitleSearchChange: (value: string) => void;
  onCreate: () => void;
  /** Advanced filter trigger, rendered next to the type picker. */
  filterControl?: ReactNode;
}) {
  const { t } = useT("issues");
  const searchRef = useRef<HTMLInputElement>(null);
  const typeOptions = [{ value: "all", label: t(($) => $.feedback_ui.view.all) }, ...experienceFeedbackTypeOptions(t)];
  const typeLabel = t(($) => $.feedback_board.type);
  const searchLabel = t(($) => $.feedback_ui.search_title);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableShortcutTarget(event.target)) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
      <Button type="button" size="sm" onClick={onCreate}>
        <Plus className="size-3.5" aria-hidden />
        {t(($) => $.feedback_board.new)}
      </Button>
      <span className="hidden h-5 w-px bg-border sm:block" aria-hidden />
      <div className="flex flex-wrap items-center gap-2">
        <BoardSelect
          label={typeLabel}
          ariaLabel={typeLabel}
          value={typeKey}
          options={typeOptions}
          onChange={onTypeChange}
        />
        {sourceOptions.length > 0 && onSourceChange ? (
          <BoardSelect
            label={t(($) => $.feedback_board.source)}
            ariaLabel={t(($) => $.feedback_board.source)}
            value={sourceWorkspaceId}
            options={sourceOptions}
            onChange={onSourceChange}
            matchTriggerWidth={false}
            className="max-w-56"
          />
        ) : null}
        {filterControl}
        <div className="min-w-48 max-w-xs flex-1 sm:min-w-56">
          <InputGroup className="h-7 w-full">
            <InputGroupAddon>
              <Search aria-hidden className="size-3.5 text-muted-foreground" />
            </InputGroupAddon>
            <InputGroupInput
              ref={searchRef}
              value={titleSearch}
              onChange={(event) => onTitleSearchChange(event.target.value)}
              aria-label={searchLabel}
              aria-keyshortcuts="/"
              placeholder={searchLabel}
              autoComplete="off"
              spellCheck={false}
              className="h-full"
            />
          </InputGroup>
        </div>
      </div>
    </div>
  );
}
