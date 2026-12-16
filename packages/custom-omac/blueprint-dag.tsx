"use client";

import { useId, useState } from "react";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import {
  BLUEPRINT_NODE_HEIGHT,
  BLUEPRINT_NODE_WIDTH,
  layoutBlueprintGraph,
} from "./blueprint-graph-layout";
import type { BlueprintTask } from "./model";
import { OMAC_COPY } from "./copy";

interface BlueprintDagProps {
  tasks: BlueprintTask[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Drag task onto another task to make the dragged task depend on it. */
  onConnect?: (taskId: string, depId: string) => void;
  disabled?: boolean;
}

export function BlueprintDag({
  tasks,
  selectedId,
  onSelect,
  onConnect,
  disabled = false,
}: BlueprintDagProps) {
  const instanceId = useId();
  const markerId = `omac-blueprint-arrow-${instanceId.replace(/:/g, "")}`;
  const layout = layoutBlueprintGraph(tasks);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const canConnect = Boolean(onConnect) && !disabled;

  const endDrag = () => {
    setDraggingId(null);
    setDropTargetId(null);
  };

  return (
    <div className="flex flex-col gap-2">
      <p className="text-caption text-muted-foreground">{OMAC_COPY.graphHint}</p>
      {layout.hasCycle ? (
        <p role="alert" className="rounded-lg bg-destructive/10 p-2 text-label text-destructive">
          {OMAC_COPY.graphCycleWarning}
        </p>
      ) : null}
      <div className="max-h-[420px] overflow-auto rounded-xl border bg-muted/20 p-2">
        <div
          role="group"
          aria-label={OMAC_COPY.graphLabel}
          className="relative"
          style={{ width: layout.width, height: layout.height }}
        >
          {layout.waves.map((wave) => (
            <div
              key={wave.wave}
              data-wave={wave.wave}
              aria-hidden="true"
              className="pointer-events-none absolute bottom-1 top-1 rounded-xl border border-dashed bg-background/40"
              style={{ left: wave.x, width: wave.width }}
            >
              <span className="absolute left-2 top-1 text-caption font-medium text-muted-foreground">
                {OMAC_COPY.waveLane(wave.wave, wave.taskIds.length)}
              </span>
            </div>
          ))}
          <svg
            aria-hidden="true"
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            className="pointer-events-none absolute inset-0 text-muted-foreground"
          >
            <defs>
              <marker
                id={markerId}
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
              </marker>
            </defs>
            {layout.edges.map((edge) => (
              <path
                key={`${edge.from}->${edge.to}`}
                data-edge={`${edge.from}->${edge.to}`}
                d={edge.path}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                markerEnd={`url(#${markerId})`}
              />
            ))}
          </svg>
          {layout.nodes.map((node) => {
            const selected = node.id === selectedId;
            const isDropTarget = dropTargetId === node.id && draggingId !== node.id;
            return (
              <Button
                key={node.id}
                type="button"
                variant="outline"
                data-task={node.id}
                data-wave={node.wave}
                draggable={canConnect}
                aria-label={OMAC_COPY.selectTask(node.id, node.task.title)}
                aria-pressed={selected}
                onClick={() => onSelect(node.id)}
                onDragStart={(event) => {
                  if (!canConnect) return;
                  setDraggingId(node.id);
                  event.dataTransfer?.setData("text/plain", node.id);
                  if (event.dataTransfer) event.dataTransfer.effectAllowed = "link";
                }}
                onDragOver={(event) => {
                  if (!canConnect || !draggingId || draggingId === node.id) return;
                  event.preventDefault();
                  setDropTargetId(node.id);
                }}
                onDragLeave={() => {
                  if (dropTargetId === node.id) setDropTargetId(null);
                }}
                onDrop={(event) => {
                  if (!canConnect) return;
                  event.preventDefault();
                  const source = event.dataTransfer?.getData("text/plain") || draggingId;
                  if (source && source !== node.id) onConnect?.(source, node.id);
                  endDrag();
                }}
                onDragEnd={endDrag}
                className={cn(
                  "absolute h-auto w-auto flex-col items-start justify-start gap-1 whitespace-normal rounded-lg p-2.5 text-left shadow-sm",
                  selected && "border-brand bg-brand/10 hover:bg-brand/15",
                  isDropTarget && "border-brand ring-2 ring-brand/40",
                )}
                style={{
                  left: node.x,
                  top: node.y,
                  width: BLUEPRINT_NODE_WIDTH,
                  height: BLUEPRINT_NODE_HEIGHT,
                }}
              >
                <span className="flex w-full items-center gap-2">
                  <Badge variant="outline">{node.id}</Badge>
                  <span className="truncate text-caption text-muted-foreground">{node.task.role}</span>
                </span>
                <span className="line-clamp-2 w-full break-words text-label font-medium">{node.task.title}</span>
                <span className="w-full truncate text-caption text-muted-foreground">
                  {OMAC_COPY.nodeDeps(node.task.deps.length)}
                </span>
              </Button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
