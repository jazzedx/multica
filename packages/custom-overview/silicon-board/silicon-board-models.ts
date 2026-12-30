/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- geometry builder ported from the reviewed prototype; types are
// intentionally loose around three.js constructors.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export const INK = "#1a1d42";
export const GOLD = "#cfa74c";
export const WAIT = "#f4731c";
export const PAPER = "#f7f8ff";

const box = (w, h, d, r = 0.08, s = 3) =>
  new RoundedBoxGeometry(w, h, d, s, Math.min(r, w / 2, h / 2, d / 2));
const ball = (r, s = 20) => new THREE.SphereGeometry(r, s, Math.round(s * 0.7));
const rod = (a, b, h, s = 16) => new THREE.CylinderGeometry(a, b, h, s);
const torus = (r, t, rs = 12, ts = 32, arc = Math.PI * 2) => new THREE.TorusGeometry(r, t, rs, ts, arc);
const capsule = (r, l, s = 12) => new THREE.CapsuleGeometry(r, l, s, Math.round(s * 1.5));
const tube = (pts, radius, seg = 24) =>
  new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), seg, radius, 8, false);
const lathe = (pts, seg = 48) =>
  new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);

export function fuse(parts) {
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const geos = parts.map(([geo, color, p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]]) => {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.deleteAttribute("uv");
    m.compose(new THREE.Vector3(...p), q.setFromEuler(e.set(...r)), new THREE.Vector3(...s));
    g.applyMatrix4(m);
    if (color != null) {
      const c = new THREE.Color(color), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b;
      }
      g.setAttribute("color", new THREE.BufferAttribute(a, 3));
    }
    return g;
  });
  return mergeGeometries(geos);
}

function transformColored(geo, p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) {
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  m.compose(new THREE.Vector3(...p), q.setFromEuler(e.set(...r)), new THREE.Vector3(...s));
  geo.applyMatrix4(m);
  return geo;
}

function shade(geo) {
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const pos = geo.attributes.position;
  const col = geo.attributes.color;
  if (!pos || !col || !bb) return geo;
  const minY = bb.min.y;
  const maxY = bb.max.y;
  const range = Math.max(0.001, maxY - minY);
  for (let i = 0; i < pos.count; i++) {
    const t = Math.max(0, Math.min(1, (pos.getY(i) - minY) / range));
    const k = (0.7 + 0.38 * Math.pow(t, 0.65)) * (0.86 + 0.14 * Math.min(1, t * 5));
    col.setXYZ(i, Math.min(1, col.getX(i) * k), Math.min(1, col.getY(i) * k), Math.min(1, col.getZ(i) * k));
  }
  col.needsUpdate = true;
  return geo;
}

const M = {
  goggleMetal: "#8f99a6",
  goggleDark: "#39424e",
  eye: "#f7f8fa",
  iris: "#5b3a1c",
  pupil: "#15171a",
  black: "#1d2229",
  denim: "#2f5fd0",
  denimDark: "#264da9",
  darkMetal: "#2a313c",
  screen: "#1b242f",
  leaf: "#4fbf5a",
};

/* ---------- 小黄人（q 控制分段，降低实例几何复杂度） ---------- */
export function minionGeo({ back = false, blue = false, wave = false, q = 1 } = {}) {
  const bodyColor = blue ? "#8fd4ff" : "#ffd22e";
  const yellow = bodyColor;
  const denim = M.denim;
  const denimDark = M.denimDark;
  const seg = q === 1 ? 1 : 0.6;
  const parts = [];

  parts.push([capsule(0.56, 0.86, Math.round(16 * seg)), yellow, [0, 1.06, 0], [0, 0, 0], [1, 1.02, 0.97]]);

  // Overalls shell.
  const pts = [[0, 0.045]];
  for (let i = 1; i <= 12; i++) {
    const a = (i / 12) * (Math.PI / 2);
    pts.push([0.582 * Math.sin(a), 0.63 - 0.582 * Math.cos(a)]);
  }
  pts.push([0.582, 0.76]);
  pts.push([0.568, 0.83]);
  parts.push([lathe(pts, Math.round(32 * seg)), denim, [0, 0, 0], [0, 0, 0], [1, 1, 0.975]]);

  if (!back) {
    parts.push([box(0.46, 0.3, 0.12, 0.07, 2), denim, [0, 0.76, 0.53]]);
    parts.push([box(0.23, 0.15, 0.045, 0.04, 2), denimDark, [0, 0.69, 0.598]]);
    parts.push([rod(0.042, 0.042, 0.035, 16), GOLD, [-0.16, 0.86, 0.585], [Math.PI / 2, 0, 0]]);
    parts.push([rod(0.042, 0.042, 0.035, 16), GOLD, [0.16, 0.86, 0.585], [Math.PI / 2, 0, 0]]);
  } else {
    parts.push([box(0.3, 0.2, 0.05, 0.045, 2), denimDark, [0, 0.66, -0.585]]);
  }

  for (const side of [-1, 1]) {
    parts.push([
      tube([
        [side * 0.16, 0.86, 0.55],
        [side * 0.19, 1.14, 0.48],
        [side * 0.23, 1.38, 0.14],
        [side * 0.24, 1.34, -0.2],
        [side * 0.2, 0.92, -0.53],
      ], 0.043, 14),
      denim,
    ]);
  }

  parts.push([torus(0.566, 0.05, 12, 40), M.goggleDark, [0, 1.36, 0], [Math.PI / 2, 0, 0], [1, 0.97, 1]]);

  if (!back) {
    for (const side of [-1, 1]) {
      parts.push([torus(0.205, 0.052, 14, 32), M.goggleMetal, [side * 0.285, 1.36, 0.535]]);
      parts.push([torus(0.165, 0.02, 10, 24), M.goggleDark, [side * 0.285, 1.36, 0.55]]);
      parts.push([ball(0.175, 16), M.eye, [side * 0.285, 1.36, 0.43], [0, 0, 0], [1, 1, 0.62]]);
      parts.push([ball(0.09, 12), M.iris, [side * 0.285, 1.36, 0.52], [0, 0, 0], [1, 1, 0.34]]);
      parts.push([ball(0.046, 10), M.pupil, [side * 0.285, 1.36, 0.545], [0, 0, 0], [1, 1, 0.36]]);
      parts.push([ball(0.02, 8), "#ffffff", [side * 0.285 - 0.03, 1.405, 0.56]]);
    }
    parts.push([rod(0.032, 0.032, 0.14, 12), M.goggleMetal, [0, 1.36, 0.56], [0, 0, Math.PI / 2]]);
    parts.push([torus(0.075, 0.017, 8, 20, Math.PI * 0.78), "#4a2f1a", [0, 1.02, 0.56], [0, 0, Math.PI + (Math.PI * 0.22) / 2]]);
  }

  const hairAngles = [-0.75, -0.35, 0, 0.35, 0.75];
  hairAngles.forEach((a, i) => {
    const len = i === 2 ? 0.3 : 0.22;
    parts.push([
      capsule(0.018, len, 6),
      "#23282f",
      [Math.sin(a) * 0.22, 1.98 + (i === 2 ? 0.02 : 0), Math.cos(a) * 0.09 - 0.02],
      [0.18, 0, -a * 0.9],
    ]);
  });

  for (const side of [-1, 1]) {
    const raised = wave && side === 1;
    if (raised) {
      parts.push([capsule(0.125, 0.36, 10), yellow, [0.95, 1.72, 0.02], [0, 0, 2.45]]);
      parts.push([ball(0.16, 12), M.black, [1.28, 2.05, 0.02]]);
    } else {
      const rot = side * 0.42;
      parts.push([capsule(0.125, 0.36, 10), yellow, [side * 0.77, 1.0, 0.02], [0, 0, rot]]);
      parts.push([ball(0.16, 12), M.black, [side * 1.0, 0.66, 0.02]]);
    }
  }

  for (const side of [-1, 1]) {
    parts.push([capsule(0.16, 0.12, 8), denim, [side * 0.25, 0.24, 0]]);
    parts.push([box(0.3, 0.16, 0.4, 0.07, 2), M.black, [side * 0.25, 0.08, 0.06]]);
  }

  return shade(fuse(parts));
}

/* ---------- 道具（原点在底部中心） ---------- */
function propParts(kind) {
  if (kind === "cone") {
    return [
      [new THREE.ConeGeometry(0.26, 0.55, 24), "#ff8f3c", [0, 0.36, 0]],
      [rod(0.155, 0.2, 0.11, 24), "#ffffff", [0, 0.3, 0]],
      [box(0.56, 0.08, 0.56, 0.03, 2), "#e07a2c", [0, 0.04, 0]],
    ];
  }
  if (kind === "cube") {
    return [
      [box(0.48, 0.48, 0.48, 0.09, 3), "#4b8df8", [0, 0.28, 0]],
      [box(0.2, 0.2, 0.05, 0.04, 2), "#dbeaff", [0, 0.28, 0.245]],
    ];
  }
  if (kind === "book") {
    return [
      [box(0.5, 0.62, 0.14, 0.03, 2), "#ffd43b", [0, 0.36, 0]],
      [box(0.11, 0.62, 0.16, 0.03, 2), "#ef4a2b", [-0.2, 0.36, 0]],
      [box(0.28, 0.055, 0.03, 0.015, 1), "#7a5b00", [0.05, 0.45, 0.08]],
      [box(0.22, 0.055, 0.03, 0.015, 1), "#7a5b00", [0.02, 0.32, 0.08]],
    ];
  }
  if (kind === "flask") {
    return [
      [rod(0.1, 0.1, 0.22, 20), "#cfe9ff", [0, 0.62, 0]],
      [new THREE.CylinderGeometry(0.12, 0.34, 0.42, 24, 1, true), "#d8efff", [0, 0.32, 0]],
      [rod(0.31, 0.33, 0.2, 24), "#4b8df8", [0, 0.2, 0]],
      [rod(0.12, 0.12, 0.06, 16), "#8fa3ba", [0, 0.74, 0]],
    ];
  }
  if (kind === "gear") {
    const parts = [[rod(0.3, 0.3, 0.14, 32), "#ffd43b", [0, 0.32, 0]]];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      parts.push([box(0.14, 0.14, 0.15, 0.03, 2), "#ffd43b", [Math.cos(a) * 0.34, 0.32, Math.sin(a) * 0.34], [0, -a, 0]]);
    }
    parts.push([rod(0.12, 0.12, 0.16, 20), "#edf0f2", [0, 0.32, 0]]);
    return parts;
  }
  if (kind === "ball") {
    return [
      [ball(0.32, 24), "#6fd6e8", [0, 0.34, 0]],
      [torus(0.325, 0.028, 10, 32), "#ffffff", [0, 0.34, 0]],
      [torus(0.325, 0.028, 10, 32), "#ffffff", [0, 0.34, 0], [0, Math.PI / 2, 0]],
    ];
  }
  if (kind === "apple") {
    return [
      [ball(0.27, 24), "#e23b2e", [0, 0.27, 0]],
      [rod(0.022, 0.028, 0.14, 10), "#5a3a1a", [0, 0.56, 0]],
      [ball(0.1, 14), M.leaf, [0.1, 0.58, 0], [0, 0, -0.45], [1.4, 0.35, 0.8]],
    ];
  }
  if (kind === "orange") {
    return [
      [ball(0.26, 24), "#ff9a2e", [0, 0.26, 0]],
      [ball(0.09, 12), M.leaf, [0.09, 0.52, 0], [0, 0, -0.4], [1.4, 0.35, 0.8]],
    ];
  }
  if (kind === "cherry") {
    return [
      [ball(0.17, 20), "#e02b3c", [-0.15, 0.19, 0]],
      [ball(0.17, 20), "#e02b3c", [0.15, 0.19, 0]],
      [tube([[-0.15, 0.32, 0], [-0.07, 0.52, 0], [0, 0.62, 0]], 0.018, 12), M.leaf],
      [tube([[0.15, 0.32, 0], [0.07, 0.52, 0], [0, 0.62, 0]], 0.018, 12), M.leaf],
    ];
  }
  if (kind === "banana") {
    return [[tube([[-0.28, 0.14, 0], [-0.12, 0.34, 0], [0.1, 0.38, 0], [0.28, 0.2, 0]], 0.085, 20), "#ffd43b", [0, 0.06, 0]]];
  }
  if (kind === "star") {
    const shape = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 0.3 : 0.14, a = (i / 10) * Math.PI * 2 - Math.PI / 2;
      const x = Math.cos(a) * r, y = Math.sin(a) * r;
      if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
    }
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.12, bevelEnabled: true, bevelSize: 0.035, bevelThickness: 0.035, bevelSegments: 3 });
    geo.center();
    return [[geo, "#ffd43b", [0, 0.34, 0]]];
  }
  if (kind === "flower") {
    const parts = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      parts.push([ball(0.11, 12), "#ff8fb8", [Math.cos(a) * 0.17, 0.36, Math.sin(a) * 0.17], [0, -a, 0], [1, 0.45, 0.75]]);
    }
    parts.push([ball(0.1, 12), "#ffd43b", [0, 0.37, 0]]);
    parts.push([rod(0.03, 0.035, 0.28, 10), M.leaf, [0, 0.15, 0]]);
    return parts;
  }
  if (kind === "balloon") {
    return [
      [ball(0.24, 20), "#ff6b8a", [0, 0.78, 0], [0, 0, 0], [1, 1.15, 1]],
      [tube([[0, 0.55, 0], [0.02, 0.34, 0], [-0.01, 0.16, 0]], 0.012, 10), "#8f99a6"],
    ];
  }
  if (kind === "icecream") {
    return [
      [new THREE.ConeGeometry(0.16, 0.34, 16), "#f1c27a", [0, 0.17, 0]],
      [ball(0.19, 16), "#ffc2d6", [0, 0.44, 0]],
      [ball(0.08, 12), "#e23b2e", [0, 0.63, 0]],
    ];
  }
  if (kind === "donut") {
    return [
      [torus(0.2, 0.1, 14, 28), "#f1c27a", [0, 0.24, 0], [0.55, 0, 0]],
      [torus(0.2, 0.085, 14, 28, Math.PI * 1.35), "#ff9ac2", [0, 0.26, 0], [0.55 + Math.PI / 2, 0, 0]],
    ];
  }
  if (kind === "cap") {
    return [
      [new THREE.SphereGeometry(0.3, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), "#ef4a2b", [0, 0.12, 0], [0, 0, 0], [1, 0.85, 1]],
      [new THREE.CylinderGeometry(0.3, 0.34, 0.05, 20, 1, false, 0, Math.PI), "#ef4a2b", [0, 0.12, 0.2], [0, 0, 0], [1, 1, 1.2]],
    ];
  }
  if (kind === "crown") {
    const parts = [[rod(0.22, 0.24, 0.16, 20), "#ffd43b", [0, 0.08, 0]]];
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      parts.push([new THREE.ConeGeometry(0.07, 0.2, 12), "#ffd43b", [Math.cos(a) * 0.18, 0.26, Math.sin(a) * 0.18]]);
    }
    parts.push([ball(0.06, 12), "#e23b2e", [0, 0.24, 0.18]]);
    return parts;
  }
  if (kind === "sprout") {
    return [
      [rod(0.03, 0.04, 0.22, 10), M.leaf, [0, 0.11, 0]],
      [ball(0.12, 12), M.leaf, [-0.12, 0.26, 0], [0, 0, -0.55], [1.5, 0.35, 0.8]],
      [ball(0.12, 12), M.leaf, [0.12, 0.26, 0], [0, 0, 0.55], [1.5, 0.35, 0.8]],
    ];
  }
  if (kind === "pencil") {
    return [
      [rod(0.075, 0.075, 0.56, 16), "#ffd43b", [0, 0.36, 0]],
      [new THREE.ConeGeometry(0.075, 0.16, 16), "#f1d3a8", [0, 0.72, 0]],
      [ball(0.04, 10), "#333a44", [0, 0.81, 0]],
      [rod(0.078, 0.078, 0.09, 16), "#ff8fb8", [0, 0.11, 0]],
    ];
  }
  if (kind === "wrench") {
    return [
      [rod(0.06, 0.06, 0.5, 12), "#9aa6b5", [0, 0.3, 0]],
      [torus(0.13, 0.055, 10, 20, Math.PI * 1.4), "#9aa6b5", [0, 0.62, 0]],
    ];
  }
  return [];
}

export function propGeo(kind) {
  return fuse(propParts(kind));
}

/* ---------- 大机器人 ---------- */
const COLOR = {
  mint: ["#9fe3c4", "#ff8f4a"],
  orange: ["#ff9a3c", "#3d7bff"],
  lime: ["#d7e86b", "#ef4a2b"],
  pink: ["#ff9ac2", "#7b5cff"],
  purple: ["#b28cf5", "#ffd43b"],
  blue: ["#6fa8ff", "#ffd43b"],
  teal: ["#6fd6e8", "#ef4a2b"],
  yellow: ["#ffe14d", "#ef4a2b"],
  green: ["#8ee06a", "#ef4a2b"],
  red: ["#ff6b5e", "#ffd43b"],
  white: ["#e9eef2", "#ef4a2b"],
};

export function robotGeo(cfg, quality = 1) {
  const {
    bodyColor = "#8ee06a",
    accentColor = "#ef4a2b",
    body = "classic",
    top = "antenna",
    hold = null,
    holdTwo = false,
    eyeColor = "#eafff6",
    noPupil = false,
    pose = "idle",
    state = "work",
    sitting = false,
  } = cfg;
  const seg = quality === 1 ? 1 : 0.6;
  const S = (n) => Math.max(6, Math.round(n * seg));
  const parts = [];

  let bw = 1.42, bh = 1.62, bd = 0.96, by = 1.2, bwz = 0.36;
  let screenY = 1.5, screenW = 1.02, screenH = 0.6, eyeSpacing = 0.23, eyeW = 0.23, eyeH = 0.28;
  let topY = 2.03, shoulderY = 1.42, shoulderX = 0.77, armLen = 0.4, hipY = 0.44;
  if (body === "tall") {
    bw = 1.16; bh = 1.9; bd = 0.9; by = 1.32; bwz = 0.32;
    screenY = 1.66; screenW = 0.84; screenH = 0.5; eyeSpacing = 0.19; eyeW = 0.19; eyeH = 0.24;
    topY = 2.29; shoulderY = 1.55; shoulderX = 0.64; armLen = 0.38; hipY = 0.5;
  } else if (body === "wide") {
    bw = 1.74; bh = 1.36; bd = 1.0; by = 1.0; bwz = 0.4;
    screenY = 1.28; screenW = 1.16; screenH = 0.56; eyeSpacing = 0.26; eyeW = 0.25; eyeH = 0.29;
    topY = 1.7; shoulderY = 1.24; shoulderX = 0.94; armLen = 0.36; hipY = 0.32;
  } else if (body === "dome") {
    bw = 1.3; bh = 1.2; bd = 0.94; by = 0.96; bwz = 0.34;
    screenY = 1.98; screenW = 0.86; screenH = 0.48; eyeSpacing = 0.2; eyeW = 0.2; eyeH = 0.25;
    topY = 2.56; shoulderY = 1.34; shoulderX = 0.72; armLen = 0.4; hipY = 0.36;
  }

  if (sitting) {
    by -= 0.36;
    screenY -= 0.36;
    topY -= 0.36;
    shoulderY -= 0.36;
    hipY = 0.2;
  }
  parts.push([box(bw, bh, bd, bwz, S(5)), bodyColor, [0, by, 0]]);

  if (body === "dome") {
    parts.push([ball(0.56, S(28)), bodyColor, [0, 1.98, 0], [0, 0, 0], [1.05, 1, 1]]);
    parts.push([box(0.9, 0.52, 0.14, 0.2, S(4)), M.screen, [0, 1.98, 0.43]]);
    for (const side of [-1, 1]) {
      parts.push([box(0.2, 0.25, 0.07, 0.09, 2), eyeColor, [side * 0.2, 1.98, 0.505]]);
      if (!noPupil) parts.push([ball(0.055, 10), M.pupil, [side * 0.2, 1.97, 0.54], [0, 0, 0], [1, 1, 0.55]]);
    }
  } else {
    parts.push([box(screenW, screenH, 0.14, 0.21, S(4)), M.screen, [0, screenY, 0.44]]);
    for (const side of [-1, 1]) {
      parts.push([box(eyeW, eyeH, 0.07, eyeW * 0.45, 2), eyeColor, [side * eyeSpacing, screenY, 0.525]]);
      if (!noPupil) parts.push([ball(eyeW * 0.28, 10), M.pupil, [side * eyeSpacing, screenY - 0.01, 0.555], [0, 0, 0], [1, 1, 0.55]]);
    }
  }

  const chestY = (body === "wide" ? 0.72 : body === "dome" ? 0.72 : body === "tall" ? 0.92 : 0.83) - (sitting ? 0.36 : 0);
  parts.push([box(0.56, 0.42, 0.09, 0.14, 3), bodyColor, [0, chestY, 0.46]]);
  parts.push([rod(0.115, 0.115, 0.05, 20), accentColor, [0, chestY, 0.515], [Math.PI / 2, 0, 0]]);
  parts.push([rod(0.052, 0.052, 0.06, 14), "#ffffff", [0, chestY, 0.52], [Math.PI / 2, 0, 0]]);

  for (const side of [-1, 1]) {
    parts.push([rod(0.16, 0.16, 0.1, S(16)), accentColor, [side * (bw / 2 + 0.02), screenY - 0.06, 0], [0, 0, Math.PI / 2]]);
  }

  // Top accessories.
  const topParts = [];
  const addTop = (geoParts, pos = [0, 0, 0], scale = 1) => {
    for (const [g, c, p, r, s] of geoParts) {
      topParts.push([g, c, [pos[0] + (p?.[0] ?? 0) * scale, pos[1] + (p?.[1] ?? 0) * scale, pos[2] + (p?.[2] ?? 0) * scale], r, (s ?? [1, 1, 1]).map((v) => v * scale)]);
    }
  };
  if (top === "antenna") {
    topParts.push([rod(0.075, 0.09, 0.07, 12), M.darkMetal, [0, 0, 0]]);
    topParts.push([rod(0.032, 0.038, 0.28, 10), M.darkMetal, [0, 0.17, 0]]);
    topParts.push([ball(0.105, 16), accentColor, [0, 0.36, 0]]);
  } else if (top === "longAntenna") {
    topParts.push([rod(0.08, 0.095, 0.08, 12), M.darkMetal, [0, 0, 0]]);
    topParts.push([tube([[0, 0.04, 0], [0.02, 0.36, 0.04], [0.1, 0.66, -0.06], [0.2, 0.86, -0.24]], 0.05, 16), accentColor, [0, 0, 0]]);
    topParts.push([ball(0.12, 16), accentColor, [0.22, 0.9, -0.28]]);
  } else if (top === "horns") {
    for (const side of [-1, 1]) topParts.push([new THREE.ConeGeometry(0.09, 0.3, 14), accentColor, [side * 0.2, 0.12, 0], [0, 0, side * -0.22]]);
  } else if (top === "twinAntenna") {
    for (const side of [-1, 1]) {
      topParts.push([rod(0.03, 0.036, 0.26, 10), M.darkMetal, [side * 0.18, 0.14, 0]]);
      topParts.push([ball(0.095, 14), accentColor, [side * 0.18, 0.32, 0]]);
    }
  } else if (top === "star") {
    addTop(propParts("star"), [0, 0.02, 0], 0.85);
  } else if (top === "balloon") {
    addTop(propParts("balloon"), [0.28, 0.02, 0], 0.95);
  } else if (top === "apple") {
    addTop(propParts("apple"), [0, 0.04, 0], 0.8);
  } else if (top === "orange") {
    addTop(propParts("orange"), [0, 0.04, 0], 0.85);
  } else if (top === "cherry") {
    addTop(propParts("cherry"), [0, 0.02, 0], 0.95);
  } else if (top === "banana") {
    addTop(propParts("banana"), [0, 0.02, 0], 0.95);
  } else if (top === "flower") {
    addTop(propParts("flower"), [0, 0.02, 0], 0.95);
  } else if (top === "icecream") {
    addTop(propParts("icecream"), [0, 0.02, 0], 1.05);
  } else if (top === "donut") {
    addTop(propParts("donut"), [0, 0.14, 0], 0.9);
  } else if (top === "cap") {
    addTop(propParts("cap"), [0, -0.02, 0], 1.1);
  } else if (top === "crown") {
    addTop(propParts("crown"), [0, 0.02, 0], 1.1);
  } else if (top === "sprout") {
    addTop(propParts("sprout"), [0, 0, 0], 1.2);
  }
  for (const [g, c, p, r, s] of topParts) parts.push([g, c, [p[0], topY + p[1], p[2]], r, s]);

  // Arms.
  for (const side of [-1, 1]) {
    const holding = hold && (holdTwo || side === -1);
    const shoulder = [side * shoulderX, shoulderY, 0.02];
    let rot = [0, 0, side * 0.32];
    if (sitting) rot = [-0.85, 0, side * 0.24];
    else if (holding) rot = [-1.18, 0, side * 0.14];
    else if (pose === "wave" && side === 1) rot = [0, 0, 2.35];
    else if (pose === "cheer") rot = [0, 0, side * 2.2];
    const e = new THREE.Euler(rot[0], rot[1], rot[2]);
    const armPos = new THREE.Vector3(0, -0.3, 0).applyEuler(e);
    const handPos = new THREE.Vector3(0, -0.66, 0).applyEuler(e);
    parts.push([ball(0.18, 16), M.darkMetal, shoulder]);
    parts.push([capsule(0.135, armLen, 10), bodyColor, [shoulder[0] + armPos.x, shoulder[1] + armPos.y, shoulder[2] + armPos.z], rot]);
    parts.push([ball(0.18, 16), accentColor, [shoulder[0] + handPos.x, shoulder[1] + handPos.y, shoulder[2] + handPos.z]]);
  }

  // Held prop.
  if (hold) {
    const pg = propGeo(hold);
    const scale = hold === "book" ? 0.72 : hold === "apple" ? 0.82 : 0.86;
    transformColored(pg, holdTwo ? [0, 0.82, 0.78] : [-0.58, 0.78, 0.72], [0, 0, 0], [scale, scale, scale]);
    parts.push([pg, null]);
  }

  // Legs and boots.
  if (sitting) {
    for (const side of [-1, 1]) {
      parts.push([capsule(0.17, 0.08, 10), M.darkMetal, [side * bw * 0.2, 0.22, 0.26], [0.7, 0, 0]]);
      parts.push([box(0.4, 0.2, 0.46, 0.1, 3), M.black, [side * bw * 0.2, 0.1, 0.4]]);
    }
  } else {
    for (const side of [-1, 1]) {
      parts.push([capsule(0.18, body === "wide" ? 0.16 : 0.3, 10), M.darkMetal, [side * bw * 0.24, hipY, 0]]);
      parts.push([box(0.42, 0.24, 0.58, 0.11, 3), M.black, [side * bw * 0.24, 0.125, 0.08]]);
    }
  }

  // Wait/review state: a little orange parcel held in front.
  if (state === "review") {
    parts.push([box(0.5, 0.42, 0.42, 0.07, 3), WAIT, [0, 0.88, 0.86]]);
    parts.push([box(0.1, 0.44, 0.44, 0.02, 1), "#fff1e4", [0, 0.88, 0.86]]);
  }

  return shade(fuse(parts));
}

export function crowdRobotGeo(cfg) {
  const {
    bodyColor = "#8ee06a",
    accentColor = "#ef4a2b",
    body = "classic",
    top = "antenna",
    eyeColor = "#b8bfcc",
    sitting = false,
  } = cfg;
  const parts = [];
  let bw = 1.42, bh = 1.62, bd = 0.96, by = 1.2, bwz = 0.36;
  let screenY = 1.5, screenW = 1.02, screenH = 0.6, eyeSpacing = 0.23;
  let topY = 2.03, shoulderY = 1.42, shoulderX = 0.77;
  if (body === "tall") {
    bw = 1.16; bh = 1.9; bd = 0.9; by = 1.32; bwz = 0.32;
    screenY = 1.66; screenW = 0.84; screenH = 0.5; eyeSpacing = 0.19;
    topY = 2.29; shoulderY = 1.55; shoulderX = 0.64;
  } else if (body === "wide") {
    bw = 1.74; bh = 1.36; bd = 1.0; by = 1.0; bwz = 0.4;
    screenY = 1.28; screenW = 1.16; screenH = 0.56; eyeSpacing = 0.26;
    topY = 1.7; shoulderY = 1.24; shoulderX = 0.94;
  } else if (body === "dome") {
    bw = 1.3; bh = 1.2; bd = 0.94; by = 0.96; bwz = 0.34;
    screenY = 1.86; screenW = 0.86; screenH = 0.48; eyeSpacing = 0.2;
    topY = 2.44; shoulderY = 1.34; shoulderX = 0.72;
  }
  if (sitting) {
    by -= 0.36; screenY -= 0.36; topY -= 0.36; shoulderY -= 0.36;
  }
  parts.push([box(bw, bh, bd, bwz, 3), bodyColor, [0, by, 0]]);
  if (body === "dome") {
    parts.push([ball(0.56, 10), bodyColor, [0, 1.98 - (sitting ? 0.36 : 0), 0], [0, 0, 0], [1.05, 1, 1]]);
  }
  parts.push([box(screenW, screenH, 0.12, 0.2, 2), M.screen, [0, screenY, 0.44]]);
  for (const side of [-1, 1]) {
    parts.push([box(0.22, 0.26, 0.06, 0.09, 1), eyeColor, [side * eyeSpacing, screenY, 0.52]]);
    parts.push([box(0.09, 0.11, 0.04, 0.04, 1), M.pupil, [side * eyeSpacing, screenY - 0.01, 0.55]]);
  }
  const chestY = (body === "wide" ? 0.72 : body === "dome" ? 0.72 : body === "tall" ? 0.92 : 0.83) - (sitting ? 0.36 : 0);
  parts.push([rod(0.11, 0.11, 0.05, 10), accentColor, [0, chestY, 0.5], [Math.PI / 2, 0, 0]]);
  for (const side of [-1, 1]) {
    parts.push([rod(0.16, 0.16, 0.1, 8), accentColor, [side * (bw / 2 + 0.02), screenY - 0.06, 0], [0, 0, Math.PI / 2]]);
  }
  if (top === "horns") {
    for (const side of [-1, 1]) parts.push([new THREE.ConeGeometry(0.09, 0.3, 8), accentColor, [side * 0.2, topY + 0.12, 0], [0, 0, side * -0.22]]);
  } else if (top === "cap") {
    parts.push([new THREE.SphereGeometry(0.3, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2), accentColor, [0, topY + 0.02, 0], [0, 0, 0], [1, 0.85, 1]]);
  } else if (top === "crown") {
    parts.push([rod(0.22, 0.24, 0.16, 8), accentColor, [0, topY + 0.06, 0]]);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      parts.push([new THREE.ConeGeometry(0.07, 0.18, 6), accentColor, [Math.cos(a) * 0.16, topY + 0.22, Math.sin(a) * 0.16]]);
    }
  } else if (top === "sprout") {
    parts.push([rod(0.03, 0.04, 0.22, 6), M.leaf, [0, topY + 0.1, 0]]);
    parts.push([ball(0.11, 8), M.leaf, [-0.11, topY + 0.24, 0], [0, 0, -0.55], [1.4, 0.35, 0.8]]);
    parts.push([ball(0.11, 8), M.leaf, [0.11, topY + 0.24, 0], [0, 0, 0.55], [1.4, 0.35, 0.8]]);
  } else if (top === "twinAntenna") {
    for (const side of [-1, 1]) {
      parts.push([rod(0.03, 0.036, 0.24, 6), M.darkMetal, [side * 0.18, topY + 0.12, 0]]);
      parts.push([ball(0.09, 8), accentColor, [side * 0.18, topY + 0.3, 0]]);
    }
  } else {
    parts.push([rod(0.032, 0.038, 0.28, 6), M.darkMetal, [0, topY + 0.15, 0]]);
    parts.push([ball(0.1, 8), accentColor, [0, topY + 0.34, 0]]);
  }
  for (const side of [-1, 1]) {
    const rot = sitting ? [-0.85, 0, side * 0.24] : [0, 0, side * 0.32];
    const e = new THREE.Euler(rot[0], rot[1], rot[2]);
    const armPos = new THREE.Vector3(0, -0.28, 0).applyEuler(e);
    const handPos = new THREE.Vector3(0, -0.6, 0).applyEuler(e);
    parts.push([capsule(0.13, 0.34, 6), bodyColor, [side * shoulderX + armPos.x, shoulderY + armPos.y, 0.02 + armPos.z], rot]);
    parts.push([ball(0.17, 8), accentColor, [side * shoulderX + handPos.x, shoulderY + handPos.y, 0.02 + handPos.z]]);
  }
  if (sitting) {
    for (const side of [-1, 1]) {
      parts.push([box(0.4, 0.2, 0.46, 0.1, 2), M.black, [side * bw * 0.2, 0.1, 0.4]]);
    }
  } else {
    for (const side of [-1, 1]) {
      parts.push([capsule(0.18, body === "wide" ? 0.16 : 0.3, 6), M.darkMetal, [side * bw * 0.24, 0.44, 0]]);
      parts.push([box(0.42, 0.24, 0.58, 0.11, 2), M.black, [side * bw * 0.24, 0.125, 0.08]]);
    }
  }
  return shade(fuse(parts));
}

export function bigRobotDefs() {
  return {
    v1: { ...c("mint"), body: "classic", top: "antenna", hold: "cone" },
    v2: { ...c("orange"), body: "classic", top: "horns", hold: "cube" },
    v3: { ...c("lime"), body: "tall", top: "longAntenna", hold: "book" },
    v4: { ...c("pink"), body: "classic", top: "sprout", hold: "flask" },
    v5: { ...c("purple"), body: "wide", top: "twinAntenna", hold: "gear" },
    v6: { ...c("blue"), body: "classic", top: "longAntenna", hold: "cone", noPupil: true },
    v7: { ...c("yellow"), body: "classic", top: "horns", hold: "apple", holdTwo: true },
    v8: { ...c("teal"), body: "tall", top: "cap", hold: "cube" },
    v9: { ...c("green"), body: "wide", top: "crown", hold: "ball" },
    v10: { ...c("white"), body: "dome", top: "antenna", hold: "flask" },
    v11: { ...c("red"), body: "classic", top: "star", hold: "star", pose: "cheer" },
    v12: { ...c("blue"), body: "classic", top: "cap", hold: "book", pose: "wave" },
    lead: { ...c("green"), body: "classic", top: "twinAntenna", noPupil: true },
    idle: { ...c("teal"), body: "dome", top: "antenna", hold: null },
  };
}

function c(name) {
  const [bodyColor, accentColor] = COLOR[name];
  return { bodyColor, accentColor };
}

export function queueDefs() {
  const tops = [
    "apple", "orange", "cherry", "banana", "flower", "star", "balloon", "cap",
    "sprout", "crown", "icecream", "donut", "twinAntenna", "longAntenna", "horns", "antenna",
    "apple", "orange", "flower", "star", "balloon", "cap", "icecream", "sprout",
  ];
  const colors = [
    "yellow", "mint", "purple", "pink", "blue", "orange", "teal", "lime",
    "green", "red", "white", "blue", "mint", "orange", "pink", "yellow",
    "purple", "teal", "lime", "red", "green", "white", "orange", "blue",
  ];
  return tops.map((top, i) => ({ ...c(colors[i]), body: i % 5 === 0 ? "tall" : "classic", top }));
}

export function gateGeo() {
  const postMat = "#b3bdc8", postDark = "#8e99a6", beam = "#e8452a";
  const parts = [];
  for (const side of [-1, 1]) {
    parts.push([box(0.2, 1.62, 0.34, 0.055, 3), postMat, [side * 0.66, 0.85, 0]]);
    parts.push([box(0.36, 0.1, 0.52, 0.04, 2), postDark, [side * 0.66, 0.05, 0]]);
    parts.push([box(0.26, 0.12, 0.4, 0.04, 2), postDark, [side * 0.66, 1.68, 0]]);
  }
  parts.push([box(1.9, 0.3, 0.44, 0.08, 3), beam, [0, 1.74, 0]]);
  parts.push([box(1.9, 0.06, 0.3, 0.02, 2), "#ff7a5e", [0, 1.9, 0]]);
  parts.push([rod(0.08, 0.1, 0.06, 12), M.darkMetal, [0, 2.02, 0]]);
  parts.push([ball(0.09, 14), "#ffd43b", [0, 2.12, 0]]);
  return fuse(parts);
}

export function crateGeo() {
  const mat = "#9ba7b5", dark = "#7f8b99", light = "#c0cad5";
  const parts = [
    [box(1.5, 0.16, 1.02, 0.04, 2), dark, [0, 0.08, 0]],
    [box(1.5, 0.38, 0.12, 0.04, 2), mat, [0, 0.3, 0.46]],
    [box(1.5, 0.38, 0.12, 0.04, 2), mat, [0, 0.3, -0.46]],
    [box(0.12, 0.38, 0.94, 0.04, 2), mat, [0.7, 0.3, 0]],
    [box(0.12, 0.38, 0.94, 0.04, 2), mat, [-0.7, 0.3, 0]],
  ];
  for (const z of [-0.53, 0.53]) {
    parts.push([box(1.36, 0.07, 0.06, 0.02, 1), light, [0, 0.18, z]]);
    parts.push([box(1.4, 0.08, 0.08, 0.02, 1), light, [0, 0.49, z]]);
  }
  for (const x of [-0.77, 0.77]) parts.push([box(0.08, 0.08, 1.02, 0.02, 1), light, [x, 0.49, 0]]);
  return fuse(parts);
}

export function slabGeo(x0, x1, z0, z1, r, h, color) {
  const w = x1 - x0, d = z1 - z0, s = new THREE.Shape();
  s.moveTo(r, 0); s.lineTo(w - r, 0); s.absarc(w - r, r, r, -Math.PI / 2, 0);
  s.lineTo(w, d - r); s.absarc(w - r, d - r, r, 0, Math.PI / 2);
  s.lineTo(r, d); s.absarc(r, d - r, r, Math.PI / 2, Math.PI);
  s.lineTo(0, r); s.absarc(r, r, r, Math.PI, Math.PI * 1.5);
  const g = new THREE.ExtrudeGeometry(s, { depth: h - 0.06, bevelSize: 0.04, bevelThickness: 0.04, bevelSegments: 2, curveSegments: 10 });
  g.rotateX(-Math.PI / 2);
  g.translate(x0, 0, z1);
  return fuse([[g, color]]);
}

export function parcelGeo() {
  return fuse([
    [box(0.5, 0.48, 0.5, 0.06, 2), "#ffffff"],
    [box(0.11, 0.495, 0.515, 0.02, 1), "#d9dcef"],
  ]);
}
