"use client";

import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { AiDeliveryFlowLabel } from "./ai-delivery-board-model";
import {
  arrowPath,
  computeFlowLayout,
  roundedPath,
  type FlowAnchors,
  type FlowLayout,
  type FlowRect,
} from "./flow-geometry";

function rel(node: Element | null, board: DOMRect): FlowRect | null {
  if (!node) return null;
  const r = node.getBoundingClientRect();
  return {
    left: r.left - board.left,
    right: r.right - board.left,
    top: r.top - board.top,
    bottom: r.bottom - board.top,
    width: r.width,
    height: r.height,
    cx: r.left - board.left + r.width / 2,
    cy: r.top - board.top + r.height / 2,
  };
}

function readAnchors(board: HTMLElement): FlowAnchors | null {
  const rect = board.getBoundingClientRect();
  const q = (sel: string) => rel(board.querySelector(sel), rect);
  const qa = (sel: string) =>
    Array.from(board.querySelectorAll(sel))
      .map((node) => rel(node, rect))
      .filter((item): item is FlowRect => item !== null);

  const leftCol = q(".col-left");
  const midCol = q(".col-mid");
  const rightCol = q(".col-right");
  const reqDoc = q('[data-flow="req-doc"]');
  const designSpec = q('[data-flow="design-spec"]');
  const hub = q('[data-flow="hub"]');
  const ci = q('[data-flow="ci"]');
  const test = q('[data-flow="test"]');
  const fix = q('[data-flow="fix"]');
  const deliver = q('[data-flow="deliver"]');
  const dev = q('[data-bus="dev"]');
  const loopCenter = q(".loop-center");
  const loopBody = q(".loop-body");
  const closure = q(".closure-bar");
  if (
    !leftCol ||
    !midCol ||
    !rightCol ||
    !reqDoc ||
    !designSpec ||
    !hub ||
    !ci ||
    !test ||
    !fix ||
    !deliver ||
    !dev ||
    !loopCenter ||
    !loopBody ||
    !closure
  ) {
    return null;
  }
  return {
    leftCol,
    midCol,
    rightCol,
    reqDoc,
    designSpec,
    stage01: q('[data-stage="01"]') ?? undefined,
    stage02: q('[data-stage="02"]') ?? undefined,
    hub,
    ci,
    test,
    fix,
    deliver,
    dev,
    loopCenter,
    loopBody,
    closure,
    reqInputs: qa('[data-bus="req-input"]'),
    reqAgents: qa('[data-bus="req-agent"]'),
    reqOutput: q('[data-bus="req-output"]') ?? undefined,
    designInputs: qa('[data-bus="design-input"]'),
    designAgents: qa('[data-bus="design-agent"]'),
    designOutput: q('[data-bus="design-output"]') ?? undefined,
  };
}

export function FlowOverlay({
  boardRef,
  labels,
}: {
  boardRef: RefObject<HTMLDivElement | null>;
  labels: AiDeliveryFlowLabel[];
}) {
  const [layout, setLayout] = useState<FlowLayout | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const frame = useRef(0);

  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const draw = () => {
      if (board.clientWidth === 0 || board.clientHeight === 0) return;
      const anchors = readAnchors(board);
      setSize({ width: board.clientWidth, height: board.clientHeight });
      setLayout(anchors ? computeFlowLayout(anchors) : null);
    };
    const schedule = () => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(draw);
    };
    draw();
    window.addEventListener("resize", schedule);
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    observer?.observe(board);
    board.querySelectorAll(".stage-card, .loop-shell, .test-card, .delivery-card").forEach((node) => {
      observer?.observe(node);
    });
    if (document.fonts?.ready) void document.fonts.ready.then(schedule);
    return () => {
      cancelAnimationFrame(frame.current);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, [boardRef]);

  const labelText = useMemo(
    () => new Map(labels.map((item) => [item.id, item.text])),
    [labels],
  );

  if (!layout) return null;
  return (
    <>
      <svg
        className="flow-layer"
        width={size.width}
        height={size.height}
        viewBox={`0 0 ${size.width} ${size.height}`}
        aria-hidden="true"
      >
        {layout.gray.map((points, index) => (
          <path
            key={`gray-${index}`}
            className="flow-weak"
            d={roundedPath(points, 4)}
            fill="none"
            stroke="var(--ai-flow-weak)"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray="2 5"
          />
        ))}
        {layout.magenta.map((route) => {
          const isReturn = route.id === "bug-return";
          return (
            <g key={route.id} data-flow-line={route.id}>
              <path
                d={roundedPath(route.points, 10)}
                fill="none"
                stroke={isReturn ? "var(--ai-flow-return)" : "var(--ai-flow-line)"}
                strokeWidth={isReturn ? 3 : 5.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={isReturn ? "6 5" : undefined}
                className={isReturn ? "flow-return" : undefined}
              />
              {isReturn ? null : (
                <path
                  className="flow-pulse"
                  d={roundedPath(route.points, 10)}
                  fill="none"
                  stroke="var(--ai-flow-highlight)"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray="3 19"
                />
              )}
              <path
                d={arrowPath(route.points, isReturn ? 8 : 9)}
                fill="none"
                stroke={isReturn ? "var(--ai-flow-return)" : "var(--ai-flow)"}
                strokeWidth={isReturn ? 2.5 : 2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          );
        })}
      </svg>
      <div className="flow-labels" aria-hidden="true">
        {layout.magenta.map((route) => {
          const text = labelText.get(route.id);
          if (!text) return null;
          return (
            <span
              key={route.id}
              className={`flow-label${route.id === "bug-return" ? " is-return" : ""}`}
              data-flow-label={route.id}
              style={{ left: route.labelAt[0], top: route.labelAt[1] }}
            >
              {text}
            </span>
          );
        })}
      </div>
    </>
  );
}
