"use client";

import { useT } from "../i18n";
import { useEffect, useRef } from "react";
import { Plus, Search } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@multica/ui/components/ui/input-group";
import { BoardSelect } from "../boards/board-select";
import type { ExperienceFeedbackViewFilter } from "@multica/core/experience-feedback/types";
import { isEditableShortcutTarget } from "@multica/core/shortcuts";

export type FeedbackView = ExperienceFeedbackViewFilter | "pending_admin";

const VIEW_OPTIONS: { value: FeedbackView; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "mine_submitted", label: "我提交的" },
  { value: "pending_admin", label: "待受理" },
  { value: "pending", label: "待我处理" },
  { value: "needs_verify", label: "待我验证" },
  { value: "closed", label: "已闭环" },
];

const TYPE_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "problem", label: "问题单" },
  { value: "optimization", label: "优化单" },
  { value: "requirement", label: "需求单" },
];

export function FeedbackToolbar({
  view,
  isAdmin,
  typeKey,
  titleSearch,
  onViewChange,
  onTypeChange,
  onTitleSearchChange,
  onCreate,
}: {
  view: FeedbackView;
  isAdmin: boolean;
  typeKey: string;
  titleSearch: string;
  onViewChange: (view: FeedbackView) => void;
  onTypeChange: (typeKey: string) => void;
  onTitleSearchChange: (value: string) => void;
  onCreate: () => void;
}) {
  const { t } = useT("issues");
  const searchRef = useRef<HTMLInputElement>(null);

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
          label="只看"
          ariaLabel="只看"
          value={view}
          options={isAdmin ? VIEW_OPTIONS : VIEW_OPTIONS.filter((option) => option.value !== "pending_admin")}
          onChange={(v) => onViewChange(v as FeedbackView)}
        />
        <BoardSelect
          label="反馈类型"
          ariaLabel="反馈类型"
          value={typeKey}
          options={TYPE_OPTIONS}
          onChange={onTypeChange}
        />
        <div className="min-w-[12rem] max-w-xs flex-1 sm:min-w-[14rem]">
          <InputGroup className="h-7 w-full">
            <InputGroupAddon>
              <Search aria-hidden className="size-3.5 text-muted-foreground" />
            </InputGroupAddon>
            <InputGroupInput
              ref={searchRef}
              value={titleSearch}
              onChange={(event) => onTitleSearchChange(event.target.value)}
              aria-label="搜索标题"
              aria-keyshortcuts="/"
              placeholder="搜索标题"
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