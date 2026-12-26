"use client";

import { useRef } from "react";
import type { IssueWorkflow } from "@multica/core/types";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@multica/ui/components/ui/sheet";
import { MANAGEMENT_COPY as COPY } from "./copy";
import type { ManagedRequirementNode } from "./model";
import { RequirementDetailPanel } from "./requirement-detail-panel";

export interface RequirementSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  node: ManagedRequirementNode | null;
  epic: ManagedRequirementNode | null;
  workflows: readonly IssueWorkflow[];
  statusNames: Readonly<Record<string, string>>;
  projectTitles: ReadonlyMap<string, string>;
  hiddenNotice: boolean;
  onClearFilters: () => void;
  onOpenResearch: (epic: ManagedRequirementNode | null) => void;
  onOpenDocs: (node: ManagedRequirementNode) => void;
  onOpenDev: (node: ManagedRequirementNode) => void;
}

/**
 * On-demand right-hand sheet for the selected requirement. The sheet only
 * exists while a node is selected, so the ledger keeps the full content width
 * when nothing is selected. The last rendered node is kept during the closing
 * animation so the body does not flash empty.
 */
export function RequirementSheet({
  open,
  onOpenChange,
  node,
  epic,
  workflows,
  statusNames,
  projectTitles,
  hiddenNotice,
  onClearFilters,
  onOpenResearch,
  onOpenDocs,
  onOpenDev,
}: RequirementSheetProps) {
  const lastNodeRef = useRef<ManagedRequirementNode | null>(null);
  const lastEpicRef = useRef<ManagedRequirementNode | null>(null);
  const lastHiddenNoticeRef = useRef(false);

  if (node) {
    lastNodeRef.current = node;
    lastEpicRef.current = epic;
    lastHiddenNoticeRef.current = hiddenNotice;
  }

  const shown = node ?? lastNodeRef.current;
  const shownEpic = node ? epic : lastEpicRef.current;
  const shownHiddenNotice = node ? hiddenNotice : lastHiddenNoticeRef.current;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:w-[480px] data-[side=right]:sm:max-w-[92vw]"
      >
        <SheetHeader className="shrink-0 border-b border-border px-4 py-3 pr-12">
          <SheetTitle className="text-title-sm font-semibold">{COPY.detail.title}</SheetTitle>
        </SheetHeader>
        {shown ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <RequirementDetailPanel
              node={shown}
              epic={shownEpic}
              workflows={workflows}
              statusNames={statusNames}
              projectTitles={projectTitles}
              hiddenNotice={shownHiddenNotice}
              onClearFilters={onClearFilters}
              onOpenResearch={onOpenResearch}
              onOpenDocs={onOpenDocs}
              onOpenDev={onOpenDev}
            />
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
