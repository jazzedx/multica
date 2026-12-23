"use client";

import { useState } from "react";
import { ChevronRight } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { DOCS_COPY } from "./copy";
import type { RequirementSplitNode } from "./split-tree-model";

export type SplitChildrenLoadState = "loading" | "error" | "ready";

export interface SplitTreeSectionProps {
  trees: readonly RequirementSplitNode[];
  selectedId: string | null;
  onSelect: (requirementId: string) => void;
  onOpenDoc: (docId: string, category: "PRD" | "UED") => void;
  onRequestArtifact: (node: RequirementSplitNode, kind: "prd" | "ued") => void;
  onOpenTrace: (requirementId: string) => void;
  /** Per-L0 state for real child issue loading so empty state is never fabricated. */
  childrenLoadState?: Readonly<Record<string, SplitChildrenLoadState>>;
}

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

export function NodeMeta({ node }: { node: RequirementSplitNode }) {
  const id = node.requirement.id;
  const { presentation } = node;
  return (
    <div
      data-split-meta={id}
      className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground"
    >
      {presentation.gate ? (
        <span data-split-gate={id}>
          {DOCS_COPY.splitTreeGate(presentation.gate.title, presentation.gate.kind)}
        </span>
      ) : null}
      {presentation.prdApplicable || node.prd ? (
        <Badge
          variant={node.prd ? "secondary" : "outline"}
          data-split-prd={id}
          data-split-doc-state={node.prd ? "present" : "missing"}
        >
          {node.prd ? DOCS_COPY.splitTreePrdPresent : DOCS_COPY.splitTreePrdMissing}
        </Badge>
      ) : null}
      {presentation.uedApplicable || node.ued ? (
        <Badge
          variant={node.ued ? "secondary" : "outline"}
          data-split-ued={id}
          data-split-doc-state={node.ued ? "present" : "missing"}
        >
          {node.ued ? DOCS_COPY.splitTreeUedPresent : DOCS_COPY.splitTreeUedMissing}
        </Badge>
      ) : null}
      {node.pendingCount > 0 ? (
        <Badge variant="outline" data-split-pending={id}>
          {DOCS_COPY.splitTreePending(node.pendingCount)}
        </Badge>
      ) : null}
      <Badge variant="outline" data-split-status={id}>
        {presentation.stageLabel}
      </Badge>
      {presentation.nextActionLabel ? (
        <span data-split-next-action={id}>
          {DOCS_COPY.splitTreeNextAction(presentation.nextActionLabel)}
        </span>
      ) : null}
    </div>
  );
}

function LevelBadge({ level }: { level: RequirementSplitNode["level"] }) {
  return (
    <Badge variant="outline" className="shrink-0 font-mono">
      {DOCS_COPY.splitTreeLevelLabels[level]}
    </Badge>
  );
}

export function SplitNodeActions({
  node,
  onSelect,
  onOpenDoc,
  onRequestArtifact,
  onOpenTrace,
}: {
  node: RequirementSplitNode;
  onSelect: (requirementId: string) => void;
  onOpenDoc: (docId: string, category: "PRD" | "UED") => void;
  onRequestArtifact: (node: RequirementSplitNode, kind: "prd" | "ued") => void;
  onOpenTrace: (requirementId: string) => void;
}) {
  const id = node.requirement.id;
  const prdLabel = node.prd ? DOCS_COPY.splitTreeOpenPrd : DOCS_COPY.splitTreeGeneratePrd;
  const uedLabel = node.ued ? DOCS_COPY.splitTreeOpenUed : DOCS_COPY.splitTreeGenerateUed;
  const isChildIssue = node.presentation.nodeKind === "child_issue";
  const showPrd = !isChildIssue && (node.presentation.prdApplicable || Boolean(node.prd));
  const showUed = !isChildIssue && (node.presentation.uedApplicable || Boolean(node.ued));
  return (
    <div className="flex flex-wrap items-center gap-1">
      {showPrd ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-split-action="prd"
          data-split-action-requirement={id}
          aria-label={`${prdLabel} ${id}`}
          onClick={() => {
            if (node.prd?.docId) onOpenDoc(node.prd.docId, "PRD");
            else onRequestArtifact(node, "prd");
          }}
        >
          {prdLabel}
        </Button>
      ) : null}
      {showUed ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-split-action="ued"
          data-split-action-requirement={id}
          aria-label={`${uedLabel} ${id}`}
          onClick={() => {
            if (node.ued?.docId) onOpenDoc(node.ued.docId, "UED");
            else onRequestArtifact(node, "ued");
          }}
        >
          {uedLabel}
        </Button>
      ) : null}
      <Button
        type="button"
        size="xs"
        variant="outline"
        data-split-action="studio"
        data-split-action-requirement={id}
        aria-label={`${DOCS_COPY.splitTreeOpenStudio} ${id}`}
        onClick={() => onSelect(id)}
      >
        {DOCS_COPY.splitTreeOpenStudio}
      </Button>
      <Button
        type="button"
        size="xs"
        variant="outline"
        data-split-action="trace"
        data-split-action-requirement={id}
        aria-label={`${DOCS_COPY.splitTreeOpenTrace} ${id}`}
        onClick={() => onOpenTrace(id)}
      >
        {DOCS_COPY.splitTreeOpenTrace}
      </Button>
    </div>
  );
}

/**
 * MULT-160 collapsible L0→L1 split tree in the docs workbench sidebar. Each L0
 * root expands its direct L1 children; per-L1 actions open or generate that
 * child's own PRD/UED without touching the L0 or sibling nodes.
 */
export function SplitTreeSection({
  trees,
  selectedId,
  onSelect,
  onOpenDoc,
  onRequestArtifact,
  onOpenTrace,
  childrenLoadState,
}: SplitTreeSectionProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [hintOpen, setHintOpen] = useState(false);
  const toggle = (id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const itemClass = cn(
    "flex min-w-0 flex-1 flex-col gap-1 rounded-lg border bg-background px-2 py-1.5 text-left transition-colors duration-150",
    "hover:bg-muted/40",
    focusRing(),
    "motion-reduce:transition-none",
  );

  return (
    <section
      aria-label={DOCS_COPY.splitTreeTitle}
      data-split-tree
      className="grid min-w-0 gap-2 border-t pt-3"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 className="text-label font-semibold">{DOCS_COPY.splitTreeTitle}</h3>
        <button
          type="button"
          data-split-tree-hint-toggle
          aria-label={DOCS_COPY.splitTreeHint}
          aria-expanded={hintOpen}
          onClick={() => setHintOpen((value) => !value)}
          className={cn(
            "inline-flex size-5 shrink-0 items-center justify-center rounded-md border text-caption text-muted-foreground transition-colors duration-150",
            "hover:bg-muted/40",
            focusRing(),
            "motion-reduce:transition-none",
          )}
        >
          ?
        </button>
      </div>
      {hintOpen ? (
        <p data-split-tree-hint className="text-caption text-muted-foreground">
          {DOCS_COPY.splitTreeHint}
        </p>
      ) : null}
      {trees.length === 0 ? (
        <p className="text-caption text-muted-foreground">{DOCS_COPY.splitTreeEmpty}</p>
      ) : (
        <ul className="grid min-w-0 gap-2">
          {trees.map((root) => {
            const rootId = root.requirement.id;
            const expanded = !collapsed.has(rootId);
            const rootSelected = selectedId === rootId;
            const loadState = childrenLoadState?.[rootId] ?? "ready";
            return (
              <li
                key={rootId}
                data-split-root={rootId}
                data-split-level="L0"
                className="grid min-w-0 gap-1.5"
              >
                <div className="flex min-w-0 items-start gap-1">
                  <button
                    type="button"
                    data-split-root-toggle={rootId}
                    aria-expanded={expanded}
                    aria-label={DOCS_COPY.splitTreeToggleLabel(root.requirement.title, expanded)}
                    onClick={() => toggle(rootId)}
                    className={cn(
                      "mt-1 grid size-5 shrink-0 place-items-center rounded-md border bg-background text-muted-foreground transition-colors duration-150",
                      "hover:bg-muted/40",
                      focusRing(),
                      "motion-reduce:transition-none",
                    )}
                  >
                    <ChevronRight
                      className={cn(
                        "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                        expanded && "rotate-90",
                      )}
                      aria-hidden="true"
                    />
                  </button>
                  <button
                    type="button"
                    data-split-select={rootId}
                    data-split-node={rootId}
                    data-split-level="L0"
                    aria-pressed={rootSelected}
                    onClick={() => onSelect(rootId)}
                    className={cn(itemClass, rootSelected && "border-primary/40 bg-primary/5")}
                  >
                    <span className="flex min-w-0 items-start gap-1.5">
                      <LevelBadge level={root.level} />
                      <span className="min-w-0 flex-1">
                        <span className="block font-mono text-caption text-muted-foreground">
                          {rootId}
                        </span>
                        <span className="block break-words text-label font-medium leading-snug">
                          {root.requirement.title}
                        </span>
                      </span>
                    </span>
                    <NodeMeta node={root} />
                  </button>
                </div>
                {expanded ? (
                  <div data-split-children={rootId} className="grid min-w-0 gap-1.5 pl-6">
                    {root.children.length === 0 ? (
                      <p
                        data-split-children-state={rootId}
                        className="text-caption text-muted-foreground"
                      >
                        {loadState === "loading"
                          ? DOCS_COPY.splitTreeChildrenLoading
                          : loadState === "error"
                            ? DOCS_COPY.splitTreeChildrenError
                            : DOCS_COPY.splitTreeChildrenEmpty}
                      </p>
                    ) : (
                      <ul className="grid min-w-0 gap-1.5">
                        {root.children.map((child) => {
                          const childId = child.requirement.id;
                          const childSelected = selectedId === childId;
                          const childKind = child.presentation.nodeKind;
                          return (
                            <li
                              key={childId}
                              data-split-node={childId}
                              data-split-level="L1"
                              data-split-node-kind={childKind}
                              className="grid min-w-0 gap-1.5"
                            >
                              <button
                                type="button"
                                data-split-select={childId}
                                aria-pressed={childSelected}
                                onClick={() => onSelect(childId)}
                                className={cn(
                                  itemClass,
                                  childSelected && "border-primary/40 bg-primary/5",
                                )}
                              >
                                <span className="flex min-w-0 items-start gap-1.5">
                                  {childKind === "child_issue" ? (
                                    <Badge
                                      variant="outline"
                                      className="shrink-0"
                                      data-split-child-kind={childId}
                                    >
                                      {child.presentation.childKindLabel}
                                    </Badge>
                                  ) : (
                                    <LevelBadge level={child.level} />
                                  )}
                                  <span className="min-w-0 flex-1">
                                    <span className="block font-mono text-caption text-muted-foreground">
                                      {childId}
                                    </span>
                                    <span className="block break-words text-label font-medium leading-snug">
                                      {child.requirement.title}
                                    </span>
                                  </span>
                                </span>
                                <NodeMeta node={child} />
                              </button>
                              <SplitNodeActions
                                node={child}
                                onSelect={onSelect}
                                onOpenDoc={onOpenDoc}
                                onRequestArtifact={onRequestArtifact}
                                onOpenTrace={onOpenTrace}
                              />
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
