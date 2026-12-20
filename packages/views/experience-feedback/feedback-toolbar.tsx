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
import type { ExperienceFeedbackViewFilter } from "@multica/core/experience-feedback/types";
import { isEditableShortcutTarget } from "@multica/core/shortcuts";

export type FeedbackView = ExperienceFeedbackViewFilter | "pending_admin";

// Two kinds of view, kept apart by a separator: the first group is scoped to
// the viewer (全部 / 我提交的 / 待我处理 = 当前处理人是我 / 待我验证), the last
// is the admins' intake queue — every feedback still awaiting acceptance,
// whoever handles it.
// "open" is a server view the toolbar does not offer.
type ToolbarView = Exclude<FeedbackView, "open">;

export const VIEW_OPTIONS: { value: ToolbarView; group: string }[] = [
  { value: "all", group: "mine" },
  { value: "mine_submitted", group: "mine" },
  { value: "pending", group: "mine" },
  { value: "needs_verify", group: "mine" },
  { value: "closed", group: "mine" },
  { value: "pending_admin", group: "queue" },
];

export function FeedbackToolbar({
  view,
  isAdmin,
  typeKey,
  sourceWorkspaceId = "",
  sourceOptions = [],
  titleSearch,
  onViewChange,
  onTypeChange,
  onSourceChange,
  onTitleSearchChange,
  onCreate,
  filterControl,
}: {
  view: FeedbackView;
  isAdmin: boolean;
  typeKey: string;
  /** Selected source workspace id, or "" for all. */
  sourceWorkspaceId?: string;
  /** Workspaces that submitted feedback; empty hides the source filter. */
  sourceOptions?: { value: string; label: string }[];
  titleSearch: string;
  onViewChange: (view: FeedbackView) => void;
  onTypeChange: (typeKey: string) => void;
  onSourceChange?: (sourceWorkspaceId: string) => void;
  onTitleSearchChange: (value: string) => void;
  onCreate: () => void;
  /** Advanced filter trigger, rendered next to the type picker. */
  filterControl?: ReactNode;
}) {
  const { t } = useT("issues");
  const searchRef = useRef<HTMLInputElement>(null);
  const viewOptions = VIEW_OPTIONS.filter((option) => isAdmin || option.value !== "pending_admin").map(
    (option) => ({ ...option, label: t(($) => $.feedback_ui.view[option.value]) }),
  );
  const typeOptions = [{ value: "all", label: t(($) => $.feedback_ui.view.all) }, ...experienceFeedbackTypeOptions(t)];
  const viewLabel = t(($) => $.feedback_ui.view.label);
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
          label={viewLabel}
          ariaLabel={viewLabel}
          value={view}
          options={viewOptions}
          onChange={(v) => onViewChange(v as FeedbackView)}
        />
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
        <div className="min-w-[12rem] max-w-xs flex-1 sm:min-w-[14rem]">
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
