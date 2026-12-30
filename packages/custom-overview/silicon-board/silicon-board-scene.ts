/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- real-time three.js scene ported from the reviewed prototype.
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { prefersReducedMotion } from "@multica/core/appearance";
import {
  minionGeo,
  robotGeo,
  bigRobotDefs,
  queueDefs,
  gateGeo,
  crateGeo,
  slabGeo,
} from "./silicon-board-models";
import { shortDur } from "./silicon-board-model";

const PITCH = 0.78;
const SP = Math.sin(PITCH);
const CP = Math.cos(PITCH);
const still = prefersReducedMotion();

const STATE_EYE = {
  work: "#eafff6",
  review: "#ffb27a",
  blocked: "#ff7a5a",
  idle: "#c3c8dc",
};

const ROBOT_VARIANTS = ["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9", "v10", "v11", "v12"];

const BOUNDS = {
  all: { x0: -19.4, x1: 19.4, z0: -0.9, z1: 29.2, h: 3.2 },
  review: { x0: -19.2, x1: 7.0, z0: -0.8, z1: 23.2, h: 3.0 },
  done: { x0: -19.2, x1: 19.2, z0: 24.4, z1: 29.2, h: 2.6 },
  heart: { x0: 7.4, x1: 19.2, z0: 3.2, z1: 23.4, h: 3.0 },
};

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function gridPositions(n, x0, x1, z0, z1) {
  if (n <= 0) return [];
  const rows = n <= 2 ? 1 : n <= 4 ? 2 : n <= 6 ? 2 : n <= 10 ? 2 : 3;
  const cols = Math.ceil(n / rows);
  const xs = [];
  for (let c = 0; c < cols; c++) xs.push(x0 + ((c + 0.5) * (x1 - x0)) / cols);
  const zs = rows === 1 ? [(z0 + z1) / 2] : rows === 2 ? [z0 + (z1 - z0) * 0.28, z0 + (z1 - z0) * 0.72] : [z0 + (z1 - z0) * 0.2, (z0 + z1) / 2, z0 + (z1 - z0) * 0.8];
  const out = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const inRow = row === rows - 1 ? n - row * cols : cols;
    const offset = (cols - inRow) / 2;
    out.push([x0 + ((col + offset + 0.5) * (x1 - x0)) / cols, zs[row] ?? zs[0]]);
  }
  return out;
}

function columnPositions(n, x, z0, z1) {
  if (n <= 0) return [];
  if (n <= 4) {
    const fixed = [3.0, 8.0, 13.0, 18.0];
    return Array.from({ length: n }, (_, i) => [x, fixed[i] ?? 12]);
  }
  const span = Math.min(z1 - z0, n * 3.4);
  const start = (z0 + z1) / 2 - span / 2;
  return Array.from({ length: n }, (_, i) => [x, start + ((i + 0.5) * span) / n]);
}

export function createSiliconScene({
  host,
  canvas,
  labels,
  panels,
  view,
  onCluster,
  onTeam,
  onReview,
  onDone,
}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.04;

  const scene = new THREE.Scene();
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.62;

  const sun = new THREE.DirectionalLight("#fff4e4", 2.1);
  sun.position.set(-12, 30, 16);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -26, right: 26, top: 26, bottom: -26, near: 1, far: 90 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 4;
  scene.add(sun);

  const fill = new THREE.DirectionalLight("#dfe8ff", 0.8);
  fill.position.set(14, 12, 10);
  scene.add(fill);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(120, 120),
    new THREE.ShadowMaterial({ color: "#30387f", opacity: 0.18 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.45;
  floor.receiveShadow = true;
  scene.add(floor);

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.46, metalness: 0 });
  const addMesh = (geo, parent = scene) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
    return m;
  };

  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 220);
  let W = 1;
  let H = 1;
  const viewState = { x: 0, z: 12, ppu: 42, sx: 0, sy: 0 };
  let goal = { ...viewState };
  let focus = { kind: "all" };
  let selected = null;
  let panelOpen = false;
  let tourOpen = false;

  const tags = [];
  const v = new THREE.Vector3();
  const clickables = [];
  const minionGroups = [];
  const robots = [];
  const queueBots = [];
  const cratePieces = [];
  let beacon = null;

  const safe = (s) => {
    const n = document.createElement("i");
    n.textContent = s;
    return n.innerHTML;
  };

  function tag(el, x, y, z, ax, ay, minPpu = 0) {
    labels.appendChild(el);
    tags.push({ el, p: new THREE.Vector3(x, y, z), ax, ay, minPpu });
    return el;
  }
  const btn = (cls, html, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.innerHTML = html;
    if (fn) b.onclick = fn;
    return b;
  };

  const centerTeam = view.teams[0] ?? null;
  const leftTeam = view.teams[1] ?? null;
  const centerX0 = leftTeam ? -12.4 : -18.8;
  const centerX1 = 6.8;

  const panelEls = {};
  function makePanel(id) {
    const d = document.createElement("div");
    d.className = "silicon-group-panel";
    panels.appendChild(d);
    panelEls[id] = d;
  }
  if (leftTeam) makePanel("left");
  if (centerTeam) makePanel("center");

  const posByCluster = new Map();
  const boundsForTeam = {
    center: { x0: centerX0, x1: 7.0, z0: -0.8, z1: 23.2, h: 3.0 },
    left: { x0: -19.2, x1: -12.8, z0: -0.8, z1: 23.2, h: 3.0 },
  };

  /* ---------- minions (instanced) ---------- */
  const MINION_VARIANTS = {
    front: { back: false, blue: false, wave: false },
    back: { back: true, blue: false, wave: false },
    wave: { back: false, blue: false, wave: true },
    blueFront: { back: false, blue: true, wave: false },
    blueBack: { back: true, blue: true, wave: false },
  };
  const minionBuckets = Object.fromEntries(Object.keys(MINION_VARIANTS).map((k) => [k, []]));
  let minionSeed = 17;
  function rnd() {
    minionSeed = (minionSeed * 1664525 + 1013904223) >>> 0;
    return minionSeed / 4294967296;
  }
  function addMinion(x, z, { calm = false, y = 0 } = {}) {
    const r = rnd();
    const variant = r < 0.06 ? "wave" : r < 0.3 ? "back" : r < 0.38 ? (rnd() < 0.5 ? "blueFront" : "blueBack") : "front";
    minionBuckets[variant].push({ x, z, y, phase: rnd() * Math.PI * 2, amp: calm ? 0.015 : 0.06, rot: (rnd() - 0.5) * 0.5 });
  }

  const defs = bigRobotDefs();
  function addLeadRobot(cluster, x, z, scale = 1, variantOverride = null) {
    const variant = variantOverride ?? ROBOT_VARIANTS[hash(`${cluster.key}:${cluster.name}`) % ROBOT_VARIANTS.length];
    const def = defs[variant] ?? defs.v1;
    const geo = robotGeo({ ...def, eyeColor: STATE_EYE[cluster.state] ?? STATE_EYE.work, state: cluster.state });
    const mesh = addMesh(geo);
    mesh.position.set(x, 0, z);
    mesh.rotation.y = ((hash(cluster.id ?? cluster.name) % 7) - 3) * 0.05;
    mesh.userData.cluster = cluster;
    clickables.push(mesh);
    robots.push({ mesh, x, z, phase: rnd() * 6, baseRot: mesh.rotation.y, state: cluster.state, scale, kind: "cluster", data: cluster });
    return mesh;
  }

  function addCluster(cluster, x, z) {
    posByCluster.set(cluster.id, [x, z]);
    addLeadRobot(cluster, x, z, 1);
    const slots = [];
    for (let r = 0; r < 6; r++) {
      for (let q = 0; q < 3; q++) {
        for (const side of [-1, 1]) {
          const hx = side * (0.94 + q * 0.36 + (r % 2) * 0.08);
          const hz = 0.45 - r * 0.4;
          slots.push([hx, hz, Math.hypot(hx, hz * 0.85 + 0.35)]);
        }
      }
    }
    slots.sort((a, b) => a[2] - b[2]);
    const visible = Math.min(cluster.count, slots.length);
    for (let j = 0; j < visible; j++) {
      const [hx, hz] = slots[j];
      addMinion(x + hx, z + hz, { calm: cluster.state === "review" || cluster.state === "blocked" });
    }
    const note =
      cluster.state === "review"
        ? `<em>等复核 ${shortDur(cluster.waitMinutes)}</em>`
        : cluster.state === "blocked"
          ? `<em>阻塞 ${shortDur(cluster.waitMinutes)}</em>`
          : "";
    const label = tag(
      btn(`silicon-seat ${cluster.state}`, `<b>${safe(cluster.name)}</b><i>${cluster.count}</i>${note}`, () => onCluster(cluster)),
      x, 0.1, z + 0.72, -0.5, 0, 17
    );
    cluster._label = label;
  }

  if (centerTeam) {
    const positions = gridPositions(centerTeam.clusters.length, centerX0 + 0.6, centerX1 - 0.6, 1.8, 21.6);
    centerTeam.clusters.forEach((cluster, i) => addCluster(cluster, positions[i][0], positions[i][1]));
    tag(
      btn(
        "silicon-team",
        `<b>${safe(centerTeam.name)}</b><span>${centerTeam.agentCount} 位硅基人 · ${centerTeam.openCount} 件未完成</span>`,
        () => onTeam(centerTeam.id)
      ),
      (centerX0 + centerX1) / 2, 0.2, -0.68, -0.5, 0, 16
    );
  }
  if (leftTeam) {
    const positions = columnPositions(leftTeam.clusters.length, -16.0, 2.0, 21.0);
    leftTeam.clusters.forEach((cluster, i) => addCluster(cluster, positions[i][0], positions[i][1]));
    tag(
      btn(
        "silicon-team",
        `<b>${safe(leftTeam.name)}</b><span>${leftTeam.agentCount} 位硅基人 · ${leftTeam.openCount} 件未完成</span>`,
        () => onTeam(leftTeam.id)
      ),
      -16.0, 0.2, -0.68, -0.5, 0, 16
    );
  }

  /* ---------- heart swarm ---------- */
  const HEART_CX = 13.2;
  const HEART_CZ = 10.6;
  const HEART_RX = 4.9;
  const HEART_RY = 7.6;
  const inHeart = (u, vv) => {
    const a = u * u + vv * vv - 1;
    return a * a * a - u * u * vv * vv * vv <= 0;
  };
  const heartPts = [];
  {
    const step = 0.75;
    for (let z = -HEART_RY - 1; z <= HEART_RY + 1; z += step) {
      for (let x = -HEART_RX - 1; x <= HEART_RX + 1; x += step) {
        const u = x / HEART_RX;
        const vv = -z / HEART_RY;
        if (!inHeart(u, vv)) continue;
        if (inHeart(u / 0.22, vv / 0.22)) continue;
        if (z > 6.2 && Math.abs(x) < 1.1) continue;
        heartPts.push([HEART_CX + x + (rnd() - 0.5) * 0.08, HEART_CZ + z + (rnd() - 0.5) * 0.08]);
      }
    }
    for (let i = heartPts.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [heartPts[i], heartPts[j]] = [heartPts[j], heartPts[i]];
    }
  }
  const heartVisible = Math.min(view.heart.count, heartPts.length, 240);
  for (let i = 0; i < heartVisible; i++) addMinion(heartPts[i][0], heartPts[i][1], { calm: false });

  const leadMesh = addMesh(robotGeo({ ...defs.lead, eyeColor: "#ff5a45", noPupil: true, state: "work" }));
  leadMesh.position.set(HEART_CX, 0, 16.9);
  leadMesh.rotation.y = 0.04;
  leadMesh.userData.cluster = view.heart;
  clickables.push(leadMesh);
  robots.push({ mesh: leadMesh, x: HEART_CX, z: 16.9, phase: 1.2, baseRot: 0.04, state: "work", scale: 1.12, kind: "heart", data: view.heart });
  tag(
    btn("silicon-seat work", `<b>${safe(view.heart.name)}</b><i>${view.heart.count}</i>`, () => onCluster(view.heart)),
    HEART_CX, 0.1, 17.95, -0.5, 0, 17
  );

  const idleMesh = addMesh(robotGeo({ ...defs.idle, eyeColor: STATE_EYE.idle, state: "idle" }));
  idleMesh.position.set(HEART_CX, 0, 21.2);
  idleMesh.rotation.y = -0.05;
  idleMesh.userData.cluster = view.idle;
  clickables.push(idleMesh);
  robots.push({ mesh: idleMesh, x: HEART_CX, z: 21.2, phase: 2.1, baseRot: -0.05, state: "idle", scale: 0.92, kind: "idle", data: view.idle });
  tag(
    btn("silicon-seat idle", `<b>${safe(view.idle.name)}</b><i>${view.idle.count}</i><em>空闲</em>`, () => onCluster(view.idle)),
    HEART_CX, 0.1, 22.15, -0.5, 0, 17
  );

  /* ---------- queue rows, gate, crate ---------- */
  const queueGeos = queueDefs().map((d) => robotGeo({ ...d, eyeColor: "#eafff6" }, 0.55));
  const queueRow = (count, x0, x1, z, seed) => {
    const visible = Math.min(count, 24);
    if (visible <= 0) return;
    let s = seed;
    const rr = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < visible; i++) {
      const g = queueGeos[Math.floor(rr() * queueGeos.length)];
      const m = addMesh(g);
      const x = visible === 1 ? (x0 + x1) / 2 : x0 + ((x1 - x0) * i) / (visible - 1);
      m.position.set(x + (rr() - 0.5) * 0.16, 0, z + (rr() - 0.5) * 0.28);
      m.rotation.y = (rr() - 0.5) * 0.5;
      m.scale.setScalar(0.52);
      queueBots.push({ mesh: m, phase: rr() * 6, baseRot: m.rotation.y });
    }
  };
  queueRow(view.queue.writing, -18.0, -6.8, 26.7, 71);
  queueRow(view.queue.merging, -5.6, 6.6, 26.7, 97);

  const beltColor = document.documentElement.classList.contains("dark") ? "#3a4150" : "#d9deee";
  addMesh(slabGeo(-18.6, -6.2, 26.1, 27.5, 0.45, 0.16, beltColor)).position.y = -0.32;
  addMesh(slabGeo(-6.2, 7.2, 26.1, 27.5, 0.45, 0.16, beltColor)).position.y = -0.32;

  const gate = addMesh(gateGeo());
  gate.position.set(9.0, 0, 26.7);
  gate.rotation.y = -0.32;
  gate.scale.setScalar(1.0);
  beacon = new THREE.Mesh(
    new THREE.SphereGeometry(0.09, 16, 16),
    new THREE.MeshStandardMaterial({ color: "#ffd43b", emissive: "#ffd43b", emissiveIntensity: 0.8, roughness: 0.3 })
  );
  beacon.position.set(9.0, 2.12, 26.7);
  scene.add(beacon);

  const crate = addMesh(crateGeo());
  crate.position.set(12.6, 0, 26.7);
  crate.rotation.y = 0.4;
  crate.scale.setScalar(1.05);
  const pieceGeos = [
    new THREE.BoxGeometry(0.24, 0.24, 0.24),
    new THREE.SphereGeometry(0.15, 14, 12),
    new THREE.ConeGeometry(0.15, 0.3, 14),
  ];
  const pieceMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0 });
  const palette = ["#4b8df8", "#ffd43b", "#ff9ac2", "#8ee06a", "#ff9a3c", "#6fd6e8", "#b28cf5", "#ff6b5e"];
  const pieceCount = Math.min(view.queue.done, 38);
  for (let i = 0; i < pieceCount; i++) {
    const kind = i % 3;
    const m = new THREE.Mesh(pieceGeos[kind], pieceMat.clone());
    m.material.color.set(palette[i % palette.length]);
    const col = i % 8;
    const row = Math.floor(i / 8) % 5;
    m.position.set(12.6 + (col - 3.5) * 0.2 + (rnd() - 0.5) * 0.1, 0.55 + row * 0.16, 26.7 + (rnd() - 0.5) * 0.55);
    m.rotation.set(rnd() * 2, rnd() * 3, rnd() * 2);
    m.castShadow = m.receiveShadow = true;
    m.scale.setScalar(0.7 + rnd() * 0.4);
    scene.add(m);
    cratePieces.push({ mesh: m, phase: rnd() * 6, baseY: m.position.y });
  }

  const flow = (cls, num, text, sub, x, z, fn) =>
    tag(btn(`silicon-flow ${cls}`, `<b>${num}</b>${text}${sub ? `<span>${sub}</span>` : ""}`, fn), x, 0.1, z, 0, 0, 14);
  flow("", view.queue.writing, "在写", "", -18.9, 27.9, () => onDone("writing"));
  flow("", view.queue.merging, "等合入", "", -6.4, 27.9, () => onDone("merging"));
  flow("wait", view.queue.done, "件", "今天做完", 15.6, 27.9, () => onDone("done"));

  /* ---------- minion instanced meshes ---------- */
  for (const [key, items] of Object.entries(minionBuckets)) {
    if (!items.length) continue;
    const geo = minionGeo({ ...MINION_VARIANTS[key], q: 0.55 });
    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(mesh);
    minionGroups.push({ mesh, items });
  }

  /* ---------- camera ---------- */
  function fit(bounds, rect, snap) {
    const { x0, x1, z0, z1, h = 3.2 } = bounds;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const x of [x0, x1]) for (const z of [z0, z1]) for (const y of [0, h]) {
      const u = x;
      const vv = y * CP - z * SP;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, vv); v1 = Math.max(v1, vv);
    }
    const w = Math.max(1, rect.r - rect.l);
    const hh = Math.max(1, rect.b - rect.t);
    const ppu = Math.min(w / (u1 - u0), hh / (v1 - v0), 90);
    const u = (u0 + u1) / 2;
    const vMid = (v0 + v1) / 2;
    goal = { x: u, z: -vMid / SP, ppu, sx: (rect.l + rect.r) / 2, sy: (rect.t + rect.b) / 2 };
    if (snap || still) {
      Object.assign(viewState, goal);
      applyCamera();
      updateOverlays();
    }
  }

  function applyCamera() {
    cam.position.set(viewState.x, SP * 70, viewState.z + CP * 70);
    cam.lookAt(viewState.x, 0, viewState.z);
    cam.left = -viewState.sx / viewState.ppu;
    cam.right = (W - viewState.sx) / viewState.ppu;
    cam.top = viewState.sy / viewState.ppu;
    cam.bottom = -(H - viewState.sy) / viewState.ppu;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }

  function boundsForFocus() {
    if (focus.kind === "cluster") {
      const pos = posByCluster.get(focus.cluster.id);
      if (!pos) return BOUNDS.all;
      return { x0: pos[0] - 2.5, x1: pos[0] + 2.5, z0: pos[1] - 2.2, z1: pos[1] + 2.9, h: 2.9 };
    }
    if (focus.kind === "team") {
      if (focus.team === "center" && centerTeam) return boundsForTeam.center;
      if (focus.team === "left" && leftTeam) return boundsForTeam.left;
      return BOUNDS.all;
    }
    if (focus.kind === "area") return BOUNDS[focus.area] || BOUNDS.all;
    return BOUNDS.all;
  }

  function layout(snap) {
    const rect = { l: 18, t: 6, r: W - 18, b: H - 6 };
    if (panelOpen) rect.r -= 388;
    if (tourOpen) rect.b -= 76;
    fit(boundsForFocus(), rect, snap);
  }

  function resize(snap) {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (w !== W || h !== H || snap) {
      W = w;
      H = h;
      renderer.setSize(W, H, false);
      layout(snap);
    }
  }
  resize(true);

  function project(x, y, z) {
    v.set(x, y, z).project(cam);
    return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
  }
  function updateOverlays() {
    const fs = Math.max(11, Math.min(15, viewState.ppu * 0.36));
    const ts = Math.max(12, Math.min(17, viewState.ppu * 0.4));
    labels.style.setProperty("--fs", fs.toFixed(1) + "px");
    labels.style.setProperty("--ts", ts.toFixed(1) + "px");
    for (const t of tags) {
      const show = viewState.ppu >= t.minPpu;
      if (t.show !== show) { t.show = show; t.el.style.visibility = show ? "" : "hidden"; }
      if (!show) continue;
      v.copy(t.p).project(cam);
      t.el.style.transform = `translate(${(((v.x + 1) / 2) * W).toFixed(1)}px,${(((1 - v.y) / 2) * H).toFixed(1)}px) translate(${t.ax * 100}%,${t.ay * 100}%)`;
    }
    const rects = {};
    if (centerTeam) rects.center = [centerX0, centerX1, 0, 23.4];
    if (leftTeam) rects.left = [-18.8, -13.2, 0, 23.4];
    for (const [id, [x0, x1, z0, z1]] of Object.entries(rects)) {
      const a = project(x0, 0, z0);
      const b = project(x1, 0, z1);
      const el = panelEls[id];
      if (!el) continue;
      el.style.left = a.x + "px";
      el.style.top = a.y + "px";
      el.style.width = Math.max(0, b.x - a.x) + "px";
      el.style.height = Math.max(0, b.y - a.y) + "px";
    }
  }

  const dummy = new THREE.Object3D();
  let last = 0;
  function animate(t) {
    for (const group of minionGroups) {
      for (let i = 0; i < group.items.length; i++) {
        const h = group.items[i];
        const hop = still ? 0 : Math.max(0, Math.sin(t * 4 + h.phase)) * h.amp;
        dummy.position.set(h.x, h.y + hop, h.z);
        dummy.rotation.set(0, h.rot, 0);
        dummy.scale.setScalar(0.26);
        dummy.updateMatrix();
        group.mesh.setMatrixAt(i, dummy.matrix);
      }
      group.mesh.instanceMatrix.needsUpdate = true;
    }
    for (const r of robots) {
      const q = still ? 0 : t + r.phase;
      const lift = selected && selected.mesh === r.mesh ? 1.12 : 1;
      const bob = r.state === "idle" ? Math.sin(q * 1.1) * 0.02 : Math.sin(q * 2.1) * 0.025;
      r.mesh.position.y = bob;
      r.mesh.rotation.y = r.baseRot + (r.state === "idle" ? 0 : Math.sin(q * 0.7) * 0.07);
      const targetScale = r.scale * lift;
      r.mesh.scale.x += (targetScale - r.mesh.scale.x) * 0.15;
      r.mesh.scale.y = r.mesh.scale.z = r.mesh.scale.x;
    }
    for (const b of queueBots) {
      const q = still ? 0 : t * 2.2 + b.phase;
      b.mesh.position.y = Math.max(0, Math.sin(q)) * 0.05;
      b.mesh.rotation.y = b.baseRot + Math.sin(q * 0.5) * 0.06;
    }
    for (const p of cratePieces) {
      p.mesh.position.y = p.baseY + (still ? 0 : Math.sin(t * 1.6 + p.phase) * 0.02);
    }
    if (beacon) {
      const s = 1 + (still ? 0 : Math.sin(t * 3.2) * 0.16);
      beacon.scale.setScalar(s);
    }
  }

  function draw(ms) {
    const dt = Math.min(0.05, (ms - last) / 1000);
    last = ms;
    const k = 1 - Math.exp(-Math.max(0, dt) * 5);
    for (const p in goal) viewState[p] += (goal[p] - viewState[p]) * k;
    applyCamera();
    updateOverlays();
    animate(ms / 1000);
    renderer.render(scene, cam);
  }
  renderer.setAnimationLoop(draw);

  const ray = new THREE.Raycaster();
  const pt = new THREE.Vector2();
  function pick(e) {
    const r = canvas.getBoundingClientRect();
    pt.set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
    ray.setFromCamera(pt, cam);
    return ray.intersectObjects(clickables, false)[0]?.object || null;
  }
  canvas.addEventListener("click", (e) => {
    const obj = pick(e);
    if (obj?.userData.cluster) onCluster(obj.userData.cluster);
  });
  canvas.addEventListener("pointermove", (e) => {
    const obj = pick(e);
    canvas.style.cursor = obj ? "pointer" : "";
    const id = obj?.userData.cluster?.id ?? null;
    labels.querySelectorAll(".silicon-seat.on").forEach((n) => n.classList.remove("on"));
    if (id) {
      const c = obj.userData.cluster;
      if (c._label) c._label.classList.add("on");
    }
  });

  const onResize = () => resize(true);
  addEventListener("resize", onResize);

  return {
    focusOn(next) {
      focus = next || { kind: "all" };
      layout();
    },
    setPanel(open) {
      panelOpen = open;
      layout();
    },
    setTour(open) {
      tourOpen = open;
      layout();
    },
    select(cluster) {
      selected = cluster ? robots.find((r) => r.data.id === cluster.id) || null : null;
      for (const r of robots) {
        if (r.data._label) r.data._label.classList.toggle("on", !!cluster && r.data.id === cluster.id);
      }
    },
    viewArea(area) {
      focus = { kind: "area", area };
      layout();
    },
    dispose() {
      renderer.setAnimationLoop(null);
      removeEventListener("resize", onResize);
      renderer.dispose();
      scene.traverse((o) => {
        if (o.isMesh) {
          o.geometry?.dispose();
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach((m) => m?.dispose());
        }
      });
    },
  };
}
