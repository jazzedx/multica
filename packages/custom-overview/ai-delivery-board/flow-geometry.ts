export interface FlowRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

export type FlowPoint = [number, number];

export type FlowLineId =
  | "req-doc"
  | "design-spec"
  | "mr-test"
  | "bug-return"
  | "merge-delivery";

export interface FlowRoute {
  id: FlowLineId;
  points: FlowPoint[];
  labelAt: FlowPoint;
}

export interface FlowLayout {
  magenta: FlowRoute[];
  gray: FlowPoint[][];
}

export interface FlowAnchors {
  leftCol: FlowRect;
  midCol: FlowRect;
  rightCol: FlowRect;
  reqDoc: FlowRect;
  designSpec: FlowRect;
  stage01?: FlowRect;
  stage02?: FlowRect;
  hub: FlowRect;
  ci: FlowRect;
  test: FlowRect;
  fix: FlowRect;
  deliver: FlowRect;
  dev: FlowRect;
  loopCenter: FlowRect;
  loopBody: FlowRect;
  closure: FlowRect;
  reqInputs: FlowRect[];
  reqAgents: FlowRect[];
  reqOutput?: FlowRect;
  designInputs: FlowRect[];
  designAgents: FlowRect[];
  designOutput?: FlowRect;
}

export function roundedPath(points: FlowPoint[], radius: number): string {
  const pts = points.filter((p, index) => {
    if (index === 0) return true;
    const prev = points[index - 1]!;
    return Math.abs(p[0] - prev[0]) > 0.5 || Math.abs(p[1] - prev[1]) > 0.5;
  });
  if (pts.length < 2) return "";
  if (pts.length === 2) return `M ${pts[0]![0]} ${pts[0]![1]} L ${pts[1]![0]} ${pts[1]![1]}`;
  let d = `M ${pts[0]![0]} ${pts[0]![1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1]!;
    const cur = pts[i]!;
    const next = pts[i + 1]!;
    const v1x = cur[0] - prev[0];
    const v1y = cur[1] - prev[1];
    const v2x = next[0] - cur[0];
    const v2y = next[1] - cur[1];
    const l1 = Math.hypot(v1x, v1y) || 1;
    const l2 = Math.hypot(v2x, v2y) || 1;
    const r = Math.min(radius, l1 / 2, l2 / 2);
    const p1: FlowPoint = [cur[0] - (v1x / l1) * r, cur[1] - (v1y / l1) * r];
    const p2: FlowPoint = [cur[0] + (v2x / l2) * r, cur[1] + (v2y / l2) * r];
    d += ` L ${p1[0]} ${p1[1]} Q ${cur[0]} ${cur[1]} ${p2[0]} ${p2[1]}`;
  }
  const last = pts[pts.length - 1]!;
  d += ` L ${last[0]} ${last[1]}`;
  return d;
}

function grayBus(
  inputs: FlowRect[],
  agents: FlowRect[],
  output: FlowRect | undefined,
): FlowPoint[][] {
  const paths: FlowPoint[][] = [];
  if (inputs.length && agents.length) {
    const railX =
      (Math.max(...inputs.map((r) => r.right)) + Math.min(...agents.map((r) => r.left))) / 2;
    const ys = [...inputs.map((r) => r.cy), ...agents.map((r) => r.cy)];
    paths.push([
      [railX, Math.min(...ys)],
      [railX, Math.max(...ys)],
    ]);
    inputs.forEach((r) => paths.push([[r.right, r.cy], [railX, r.cy]]));
    agents.forEach((r) => paths.push([[railX, r.cy], [r.left, r.cy]]));
  }
  if (agents.length && output) {
    const railX = (Math.max(...agents.map((r) => r.right)) + output.left) / 2;
    const ys = [...agents.map((r) => r.cy), output.cy];
    paths.push([
      [railX, Math.min(...ys)],
      [railX, Math.max(...ys)],
    ]);
    agents.forEach((r) => paths.push([[r.right, r.cy], [railX, r.cy]]));
    paths.push([[railX, output.cy], [output.left, output.cy]]);
  }
  return paths;
}

function middleBus(anchors: FlowAnchors): FlowPoint[][] {
  const { hub, dev, fix, ci, loopCenter } = anchors;
  const paths: FlowPoint[][] = [];
  const hubRail1 = hub.right + 5;
  const hubRail2 = hub.right + 10;
  paths.push([
    [hub.right, hub.cy - 10],
    [hubRail1, hub.cy - 10],
    [hubRail1, dev.cy],
    [dev.left, dev.cy],
  ]);
  paths.push([
    [hub.right, hub.cy + 10],
    [hubRail2, hub.cy + 10],
    [hubRail2, fix.cy],
    [fix.left, fix.cy],
  ]);

  const ciRail1 = loopCenter.right + 5;
  const ciRail2 = loopCenter.right + 10;
  const ciY1 = ci.top + ci.height * 0.36;
  const ciY2 = ci.top + ci.height * 0.68;
  const fixY = fix.top + fix.height * 0.72;
  paths.push([
    [dev.right, dev.cy],
    [ciRail1, dev.cy],
    [ciRail1, ciY1],
    [ci.left, ciY1],
  ]);
  paths.push([
    [fix.right, fixY],
    [ciRail2, fixY],
    [ciRail2, ciY2],
    [ci.left, ciY2],
  ]);
  return paths;
}

/**
 * Builds the five magenta main-flow routes and the internal weak gray buses.
 * Coordinates are relative to the board canvas; the overlay measures anchors
 * and passes them here so the geometry stays unit-testable.
 */
export function computeFlowLayout(anchors: FlowAnchors): FlowLayout {
  const {
    leftCol,
    midCol,
    rightCol,
    reqDoc,
    designSpec,
    stage01,
    stage02,
    hub,
    ci,
    test,
    fix,
    deliver,
    loopCenter,
    loopBody,
    closure,
  } = anchors;

  const gap1X = (leftCol.right + midCol.left) / 2;
  const gap2X = (midCol.right + rightCol.left) / 2;
  const fixGutterX = (loopCenter.right + ci.left) / 2;
  const bottomGapY = (loopBody.bottom + closure.top) / 2;

  const label1Y =
    stage01 && stage02 ? (stage01.bottom + stage02.top) / 2 : (reqDoc.bottom + designSpec.top) / 2;

  const ciOutY = ci.top + ci.height * 0.22;
  const testInY = test.top + 26;
  const testOutY = test.bottom - 26;
  const fixInY = fix.top + fix.height * 0.28;
  const line5X = test.left + test.width * 0.78;

  const magenta: FlowRoute[] = [
    {
      id: "req-doc",
      points: [
        [reqDoc.cx, reqDoc.bottom],
        [designSpec.cx, designSpec.top],
      ],
      labelAt: [reqDoc.cx, label1Y],
    },
    {
      id: "design-spec",
      points: [
        [designSpec.right, designSpec.cy],
        [gap1X, designSpec.cy],
        [gap1X, hub.cy],
        [hub.left, hub.cy],
      ],
      labelAt: [gap1X, (designSpec.cy + hub.cy) / 2],
    },
    {
      id: "mr-test",
      points: [
        [ci.right, ciOutY],
        [gap2X, ciOutY],
        [gap2X, testInY],
        [test.left, testInY],
      ],
      labelAt: [gap2X, (ciOutY + testInY) / 2],
    },
    {
      id: "bug-return",
      points: [
        [test.left, testOutY],
        [gap2X, testOutY],
        [gap2X, bottomGapY],
        [fixGutterX, bottomGapY],
        [fixGutterX, fixInY],
        [fix.right, fixInY],
      ],
      labelAt: [gap2X, (testOutY + bottomGapY) / 2],
    },
    {
      id: "merge-delivery",
      points: [
        [line5X, test.bottom],
        [line5X, deliver.top],
      ],
      labelAt: [line5X, (test.bottom + deliver.top) / 2],
    },
  ];

  const gray: FlowPoint[][] = [
    ...grayBus(anchors.reqInputs, anchors.reqAgents, anchors.reqOutput),
    ...grayBus(anchors.designInputs, anchors.designAgents, anchors.designOutput),
    ...middleBus(anchors),
  ];

  return { magenta, gray };
}

/** Small V arrowhead at the end of a route. */
export function arrowPath(points: FlowPoint[], size = 7): string {
  if (points.length < 2) return "";
  const last = points[points.length - 1]!;
  const prev = points[points.length - 2]!;
  const dx = last[0] - prev[0];
  const dy = last[1] - prev[1];
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const wing = size * 0.55;
  const p1: FlowPoint = [last[0] - ux * size - uy * wing, last[1] - uy * size + ux * wing];
  const p2: FlowPoint = [last[0] - ux * size + uy * wing, last[1] - uy * size - ux * wing];
  return `M ${p1[0]} ${p1[1]} L ${last[0]} ${last[1]} L ${p2[0]} ${p2[1]}`;
}
