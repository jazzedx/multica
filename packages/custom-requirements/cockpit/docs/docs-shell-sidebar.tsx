"use client";

import type { ReactNode } from "react";
import type { ChatSession } from "@multica/core/types";
import { Plus, Search } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { ChatSessionsRail } from "../../pipeline-console/chat-surface";
import { DOCS_COPY } from "./copy";
import { EpicMetaSummary } from "./epic-selector";

export type DocsShellSection = "history" | "knowledge" | "pending" | "workshop";

export interface DocsShellEpicSummary {
  id: string;
  title: string;
  stageLabel: string;
  gate: { title: string; kind: "next" | "current" } | null;
  nextActionLabel: string | null;
  childCount: number;
}

export interface DocsShellSidebarProps {
  /** 当前高亮的二级入口；null 表示首页/专注审阅主视图不高亮资料项 */
  activeSection: DocsShellSection | null;
  historyCount: number;
  knowledgeCount: number;
  pendingCount: number;
  currentEpic: DocsShellEpicSummary | null;
  /** 旧壳显示「返回对话」；聊天壳不传 */
  onReturnToChat?: () => void;
  onOpenHistory: () => void;
  onOpenKnowledge: () => void;
  onOpenPending: () => void;
  onOpenWorkshop: () => void;
  onOpenSearch: () => void;
  onOpenEpicPicker: () => void;
  onReplayTour: () => void;
  onOpenNewCandidate: () => void;
  /** 旧壳追加 L0→L1 拆分树；聊天壳不传 */
  extra?: ReactNode;
  /** 可选：会话行所属场景标注（如「写需求文档」/「其他」），不传时列表保持原样。 */
  sessionLabel?: (session: ChatSession) => ReactNode;
  /** 移动端抽屉 */
  open?: boolean;
  onClose?: () => void;
}

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

function entryClass(active: boolean) {
  return cn(
    "flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5 text-left text-label transition-colors duration-150",
    "hover:bg-muted/40",
    focusRing(),
    "motion-reduce:transition-none",
    active
      ? "border-primary/40 bg-primary/5 font-medium text-foreground"
      : "border-transparent bg-background text-muted-foreground",
  );
}

/** Shared 264px docs workbench sidebar: 最近对话 / 资料 / bottom 当前 Epic. */
export function DocsShellSidebar({
  activeSection,
  historyCount,
  knowledgeCount,
  pendingCount,
  currentEpic,
  onReturnToChat,
  onOpenHistory,
  onOpenKnowledge,
  onOpenPending,
  onOpenWorkshop,
  onOpenSearch,
  onOpenEpicPicker,
  onReplayTour,
  onOpenNewCandidate,
  extra,
  sessionLabel,
  open = false,
  onClose,
}: DocsShellSidebarProps) {
  return (
    <aside
      aria-label={DOCS_COPY.shell.shellNavLabel}
      data-docs-shell-sidebar
      className={cn(
        "min-h-0 w-[264px] shrink-0 flex-col border-r border-border bg-muted/30",
        open
          ? "fixed inset-y-0 left-0 z-40 flex shadow-xl min-[960px]:static min-[960px]:z-auto min-[960px]:shadow-none"
          : "hidden min-[960px]:flex",
      )}
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <p data-shell-sidebar-title className="truncate text-title-sm font-semibold">
          {DOCS_COPY.shell.sidebarTitle}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            data-open-search
            aria-label={DOCS_COPY.shell.quickSearch}
            onClick={onOpenSearch}
            className={cn("text-muted-foreground", focusRing())}
          >
            <Search aria-hidden="true" />
          </Button>
          {onClose ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-sidebar-close
              onClick={onClose}
              className={cn("min-[960px]:hidden", focusRing())}
            >
              {DOCS_COPY.shell.closeSidebar}
            </Button>
          ) : null}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {onReturnToChat ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-return-to-chat
            onClick={onReturnToChat}
            className={cn("mb-2 w-full justify-center", focusRing())}
          >
            {DOCS_COPY.shell.returnToChat}
          </Button>
        ) : null}
        <section aria-label={DOCS_COPY.shell.recentChatsTitle} className="grid gap-1">
          <ChatSessionsRail renderSessionMeta={sessionLabel} />
        </section>

        <section aria-label={DOCS_COPY.shell.resourcesTitle} className="mt-3 grid gap-0.5">
          <p className="px-2 pb-1 text-caption font-medium text-muted-foreground">
            {DOCS_COPY.shell.resourcesTitle}
          </p>
          <button
            type="button"
            data-secondary-entry="history"
            aria-current={activeSection === "history" ? "page" : undefined}
            onClick={onOpenHistory}
            className={entryClass(activeSection === "history")}
          >
            <span className="min-w-0 flex-1 truncate">{DOCS_COPY.shell.historyDocsEntry}</span>
            <span
              data-secondary-count="history"
              className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-muted px-1 text-caption tabular-nums"
            >
              {historyCount}
            </span>
          </button>
          <button
            type="button"
            data-secondary-entry="knowledge"
            aria-current={activeSection === "knowledge" ? "page" : undefined}
            onClick={onOpenKnowledge}
            className={entryClass(activeSection === "knowledge")}
          >
            <span className="min-w-0 flex-1 truncate">
              {DOCS_COPY.shell.knowledgeBaseEntry}
            </span>
            <span
              data-secondary-count="knowledge"
              className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-muted px-1 text-caption tabular-nums"
            >
              {knowledgeCount}
            </span>
          </button>
          <button
            type="button"
            data-secondary-entry="pending"
            aria-current={activeSection === "pending" ? "page" : undefined}
            onClick={onOpenPending}
            className={entryClass(activeSection === "pending")}
          >
            <span className="min-w-0 flex-1 truncate">
              {DOCS_COPY.shell.pendingDecisionsEntry}
            </span>
            <span
              data-secondary-count="pending"
              data-pending-badge
              className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 px-1 text-caption tabular-nums text-primary"
            >
              {pendingCount}
            </span>
          </button>
          <button
            type="button"
            data-secondary-entry="workshop"
            data-quick-action="workshop"
            aria-current={activeSection === "workshop" ? "page" : undefined}
            onClick={onOpenWorkshop}
            className={cn(entryClass(activeSection === "workshop"), "flex-col items-stretch gap-0.5")}
          >
            <span className="min-w-0 flex-1 truncate">{DOCS_COPY.shell.workshopEntry}</span>
            <span data-workshop-entry-hint className="text-caption text-muted-foreground">
              {DOCS_COPY.shell.workshopEntryHint}
            </span>
          </button>
        </section>

        {extra}
      </div>

      <div className="grid shrink-0 gap-1.5 border-t border-border p-2">
        <section
          aria-label={DOCS_COPY.shell.epicSectionTitle}
          data-current-epic-section
          className="grid gap-1"
        >
          <p className="px-2 text-caption font-medium text-muted-foreground">
            {DOCS_COPY.shell.epicSectionTitle}
          </p>
          <button
            type="button"
            data-current-epic
            data-current-epic-id={currentEpic?.id}
            aria-label={
              currentEpic
                ? DOCS_COPY.shell.currentEpicSwitchAria(currentEpic.title)
                : DOCS_COPY.shell.epicSectionTitle
            }
            onClick={onOpenEpicPicker}
            className={cn(
              "grid w-full min-w-0 gap-1 rounded-lg border bg-background px-2 py-1.5 text-left transition-colors duration-150",
              "hover:bg-muted/40",
              focusRing(),
              "motion-reduce:transition-none",
            )}
          >
            {currentEpic ? (
              <>
                <span className="break-words text-label font-medium text-foreground">
                  {currentEpic.title}
                </span>
                <EpicMetaSummary
                  id={currentEpic.id}
                  stageLabel={currentEpic.stageLabel}
                  gate={currentEpic.gate}
                  nextActionLabel={currentEpic.nextActionLabel}
                  childCount={currentEpic.childCount}
                />
                <span
                  data-current-epic-switch
                  className="text-caption font-medium text-primary"
                >
                  {DOCS_COPY.shell.currentEpicSwitch}
                </span>
              </>
            ) : (
              <span data-current-epic-empty className="text-caption text-muted-foreground">
                {DOCS_COPY.shell.epicEmpty}
              </span>
            )}
          </button>
        </section>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          data-replay-tour
          onClick={onReplayTour}
          className={cn("justify-start text-muted-foreground", focusRing())}
        >
          {DOCS_COPY.guidance.tourReplay}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-action="new-candidate"
          title={DOCS_COPY.shell.newCandidateHint}
          onClick={onOpenNewCandidate}
          className={cn(focusRing())}
        >
          <Plus aria-hidden="true" />
          {DOCS_COPY.shell.newCandidateAction}
        </Button>
      </div>
    </aside>
  );
}
