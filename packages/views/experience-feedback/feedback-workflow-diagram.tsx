"use client";

/**
 * Status flow diagram, in the shape Ones draws it: one node per workflow
 * state, left → right along the flow, edges labelled with the action that
 * moves the feedback, and the feedback's current state highlighted.
 *
 * Hand-drawn SVG (no graph library) because the feedback workflow is a fixed
 * six-state line with one branch off `pending` and one return edge off
 * `awaiting_verification` — a general layout engine would be more code than
 * the diagram.
 */

import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import {
  experienceFeedbackStatusLabel,
  isExperienceFeedbackTerminalStatus,
} from "./feedback-labels";

const COLUMN_WIDTH = 176;
const NODE_WIDTH = 112;
const NODE_HEIGHT = 34;
const MAIN_Y = 48;
const BRANCH_Y = 118;
const REJECT_DROP = 168;
const LEFT_PAD = 12;
const HEIGHT = 190;

const MAIN_LINE = ["pending", "accepted", "in_progress", "awaiting_verification", "closed"] as const;

const EDGE_LABEL: Record<string, string> = {
  "pending>accepted": "接纳",
  "pending>declined": "未接纳",
  "accepted>in_progress": "开始处理",
  "in_progress>awaiting_verification": "提请验证",
  "awaiting_verification>closed": "验证通过",
  "awaiting_verification>in_progress": "仍未解决",
  "declined>pending": "回到待处理",
};

type Edge = { from: string; to: string };

/** The fixed state machine — the same picture for every viewer. */
const EDGES: Edge[] = [
  { from: "pending", to: "accepted" },
  { from: "pending", to: "declined" },
  { from: "accepted", to: "in_progress" },
  { from: "in_progress", to: "awaiting_verification" },
  { from: "awaiting_verification", to: "closed" },
  { from: "awaiting_verification", to: "in_progress" },
  { from: "declined", to: "pending" },
];

const STATUS_NODES = [...MAIN_LINE, "declined"] as const;

function nodeFill(status: string, typeKey: string): string {
  switch (status) {
    case "pending":
      return "fill-warning/10 stroke-warning/50";
    case "accepted":
      return typeKey === "requirement"
        ? "fill-brand/10 stroke-brand/50"
        : "fill-info/10 stroke-info/50";
    case "in_progress":
      return "fill-info/10 stroke-info/50";
    case "awaiting_verification":
      return "fill-warning/10 stroke-warning/50";
    case "closed":
      return "fill-success/10 stroke-success/50";
    default:
      return "fill-muted stroke-border";
  }
}

function nodeText(status: string, typeKey: string): string {
  switch (status) {
    case "pending":
      return "fill-warning";
    case "accepted":
      return typeKey === "requirement" ? "fill-brand" : "fill-info";
    case "in_progress":
      return "fill-info";
    case "awaiting_verification":
      return "fill-warning";
    case "closed":
      return "fill-success";
    default:
      return "fill-muted-foreground";
  }
}

function nodePosition(status: string): { x: number; y: number } {
  if (status === "declined") {
    return { x: LEFT_PAD, y: BRANCH_Y };
  }
  const index = MAIN_LINE.indexOf(status as typeof MAIN_LINE[number]);
  return { x: LEFT_PAD + Math.max(index, 0) * COLUMN_WIDTH, y: MAIN_Y };
}

export function FeedbackWorkflowDiagram({
  row,
  onTransitionStatus,
  pending,
}: {
  row: ExperienceFeedbackListItem;
  onTransitionStatus?: (choice: { to_status: string; action: string }) => void;
  pending?: boolean;
}) {
  const reachable = new Map(row.transitions.map((tr) => [tr.to_status, tr]));
  const width = LEFT_PAD * 2 + COLUMN_WIDTH * (MAIN_LINE.length - 1) + NODE_WIDTH;

  return (
    <div className="flex flex-col gap-1">
      <svg
        role="img"
        aria-label="反馈状态流程图"
        viewBox={`0 0 ${width} ${HEIGHT}`}
        className="w-full select-none overflow-visible"
      >
        <defs>
          <marker
            id="feedback-workflow-arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="4"
            markerHeight="4"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" className="fill-border" />
          </marker>
        </defs>

        {EDGES.map(({ from, to }) => {
          const a = nodePosition(from);
          const b = nodePosition(to);
          const returnEdge = b.x <= a.x;
          // declined sits directly below pending: the reopen edge is a short
          // vertical line up into pending's bottom edge. The forward
          // pending→declined edge keeps its downward branch path.
          const verticalEdge = a.x === b.x && b.y < a.y;
          const label = EDGE_LABEL[`${from}>${to}`];

          // A return edge (verify-reject) dips under the main line instead of
          // overlapping the forward edges it would otherwise cross.
          const path = verticalEdge
            ? `M ${a.x + NODE_WIDTH / 2} ${a.y - NODE_HEIGHT / 2} L ${b.x + NODE_WIDTH / 2} ${
                b.y + NODE_HEIGHT / 2
              }`
            : returnEdge
              ? `M ${a.x + NODE_WIDTH / 2} ${a.y + NODE_HEIGHT / 2} C ${a.x + NODE_WIDTH / 2} ${
                  a.y + REJECT_DROP
                }, ${b.x + NODE_WIDTH / 2} ${b.y + REJECT_DROP}, ${b.x + NODE_WIDTH / 2} ${
                  b.y + NODE_HEIGHT / 2
                }`
              : `M ${a.x + NODE_WIDTH} ${a.y} C ${a.x + NODE_WIDTH + 46} ${a.y}, ${b.x - 46} ${b.y}, ${b.x} ${b.y}`;

          const labelX = verticalEdge
            ? a.x + NODE_WIDTH / 2 + 8
            : returnEdge
              ? (a.x + b.x) / 2 + NODE_WIDTH / 2
              : a.x + NODE_WIDTH + (b.x - (a.x + NODE_WIDTH)) / 2;
          const labelY = verticalEdge
            ? (a.y + b.y) / 2 + 3
            : returnEdge
              ? (a.y + b.y) / 2 + REJECT_DROP / 2 + 6
              : from === "pending"
                ? (a.y + b.y) / 2 + NODE_HEIGHT / 2 + 4
                : a.y - NODE_HEIGHT / 2 - 6;
          const labelAnchor = verticalEdge ? "start" : "middle";

          return (
            <g key={`${from}>${to}`}>
              <path
                d={path}
                className="fill-none stroke-border"
                strokeWidth={1.25}
                markerEnd="url(#feedback-workflow-arrow)"
              />
              <text x={labelX} y={labelY} textAnchor={labelAnchor} className="fill-muted-foreground text-[10px]">
                {label}
              </text>
            </g>
          );
        })}

        {STATUS_NODES.map((status) => {
          const pos = nodePosition(status);
          const current = status === row.status;
          const choice = reachable.get(status);
          const clickable = !!choice && !!onTransitionStatus && !pending;
          return (
            <g key={status}>
              <rect
                x={pos.x}
                y={pos.y - NODE_HEIGHT / 2}
                width={NODE_WIDTH}
                height={NODE_HEIGHT}
                rx={6}
                className={nodeFill(status, row.type_key)}
                strokeWidth={current ? 2 : 1}
              />
              <text
                x={pos.x + NODE_WIDTH / 2}
                y={pos.y}
                textAnchor="middle"
                dominantBaseline="middle"
                className={`text-[11px] font-semibold ${nodeText(status, row.type_key)}`}
              >
                {experienceFeedbackStatusLabel(status, row.type_key)}
              </text>
              {current ? (
                <circle
                  cx={pos.x + NODE_WIDTH - 9}
                  cy={pos.y - NODE_HEIGHT / 2 + 9}
                  r={2.5}
                  className="fill-brand"
                />
              ) : null}
              {clickable ? (
                <rect
                  x={pos.x}
                  y={pos.y - NODE_HEIGHT / 2}
                  width={NODE_WIDTH}
                  height={NODE_HEIGHT}
                  rx={6}
                  role="button"
                  tabIndex={0}
                  aria-label={`流转到${experienceFeedbackStatusLabel(status, row.type_key)}`}
                  className="cursor-pointer fill-transparent transition-colors hover:fill-foreground/5 focus-visible:fill-foreground/5"
                  onClick={() => onTransitionStatus?.(choice!)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    onTransitionStatus?.(choice!);
                  }}
                />
              ) : null}
            </g>
          );
        })}
      </svg>
      <p className="text-caption text-muted-foreground">
        {row.transitions.length > 0
          ? "点击可流转的状态节点即可更新单号状态。"
          : isExperienceFeedbackTerminalStatus(row.status)
            ? "该反馈已结束流转。"
            : "你当前没有可流转的状态（可能需要管理员权限，或等待验证结果）。"}
      </p>
    </div>
  );
}
