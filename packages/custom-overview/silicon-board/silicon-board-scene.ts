/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- real-time three.js scene for the silicon board's agent map.
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { prefersReducedMotion } from "@multica/core/appearance";
import { robotGeo, crowdRobotGeo, bigRobotDefs, slabGeo } from "./silicon-board-models";

const PITCH = 0.85;
const SP = Math.sin(PITCH);
const CP = Math.cos(PITCH);
const still = prefersReducedMotion();

const STAGE_ORDER = [
  "requirement",
  "design",
  "architecture",
  "dev",
  "frontend",
  "review",
  "test",
  "fix",
  "quality",
  "docs",
  "ops",
  "delivery",
];
const ROBOT_VARIANTS = ["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9", "v10"];
const EDGE_COLORS = { handoff: "#4a67ee", issue: "#0d9488", squad: "#94a3b8" };
const BOUNDS = { x0: -19.2, x1: 19.2, z0: -3.4, z1: 23.6, h: 1.2 };

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function truncate(name, max) {
  const runes = [...name];
  if (runes.length <= max) return name;
  return runes.slice(0, max).join("") + "…";
}

function noiseTexture() {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(size, size);
  let seed = 7;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < image.data.length; i += 4) {
    const v = 176 + Math.round(rand() * 79);
    image.data[i] = v;
    image.data[i + 1] = v;
    image.data[i + 2] = v;
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  return tex;
}

export function createSiliconScene({ host, canvas, labels, view, onAgent, onStage }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.85;

  const hemi = new THREE.HemisphereLight("#fff8ec", "#5c6b82", 0.55);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight("#fff1dc", 2.4);
  sun.position.set(-11, 26, 15);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -24, right: 24, top: 22, bottom: -22, near: 1, far: 90 });
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.035;
  sun.shadow.radius = 3;
  scene.add(sun);

  const fill = new THREE.DirectionalLight("#cfe0ff", 0.85);
  fill.position.set(14, 10, 9);
  scene.add(fill);

  const rim = new THREE.DirectionalLight("#ffffff", 1.4);
  rim.position.set(-3, 14, -16);
  scene.add(rim);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(140, 140),
    new THREE.ShadowMaterial({ color: "#30387f", opacity: 0.13 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.45;
  floor.receiveShadow = true;
  scene.add(floor);

  const noise = noiseTexture();
  const activeMat = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.62,
    metalness: 0.04,
    clearcoat: 0.16,
    clearcoatRoughness: 0.5,
    sheen: 0.35,
    sheenColor: new THREE.Color("#ffffff"),
    sheenRoughness: 0.7,
    roughnessMap: noise,
    bumpMap: noise,
    bumpScale: 0.008,
    envMapIntensity: 1.0,
  });
  const sleepMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    color: "#9099a9",
    roughness: 0.76,
    metalness: 0.03,
    roughnessMap: noise,
    envMapIntensity: 0.65,
  });

  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 220);
  let W = 1;
  let H = 1;
  const viewState = { x: 0, z: 8, ppu: 40, sx: 0, sy: 0 };
  let goal = { ...viewState };
  let focus = { kind: "all" };
  let selectedId = null;
  let hoveredId = null;
  let panelOpen = false;

  const tags = [];
  const v = new THREE.Vector3();
  const clickables = [];
  const workingEntries = [];
  const edgeObjects = [];
  const stageBands = new Map();
  const agentPos = new Map();
  const bubbles = new Map();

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

  /* ---------- layout: each work type gets its own territory ---------- */
  const stageMembers = new Map();
  for (const agent of view.agents) {
    if (!stageMembers.has(agent.stage)) stageMembers.set(agent.stage, []);
    stageMembers.get(agent.stage).push(agent);
  }
  const nonEmpty = STAGE_ORDER.filter((key) => (stageMembers.get(key)?.length ?? 0) > 0);
  const x0 = -18.4;
  const x1 = 18.4;
  const z0 = -3.0;
  const z1 = 23.2;
  const gap = 0.35;
  const territoryRows = [];
  for (let i = 0; i < nonEmpty.length; i += 4) territoryRows.push(nonEmpty.slice(i, i + 4));
  const rowTotals = territoryRows.map((row) =>
    row.reduce((sum, key) => sum + stageMembers.get(key).length, 0)
  );
  const total = Math.max(1, rowTotals.reduce((sum, value) => sum + value, 0));
  const usableH = z1 - z0 - gap * Math.max(0, territoryRows.length - 1);
  let rowHeights = rowTotals.map((value) => Math.max(2.2, (usableH * value) / total));
  const heightSum = rowHeights.reduce((sum, value) => sum + value, 0);
  rowHeights = rowHeights.map((value) => (value * usableH) / heightSum);
  const placed = new Map();
  const territoryMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.95,
    metalness: 0,
  });
  const dark = document.documentElement.classList.contains("dark");
  let zCursor = z0;
  territoryRows.forEach((row, rowIndex) => {
    const usableW = x1 - x0 - gap * Math.max(0, row.length - 1);
    const rowTotal = Math.max(1, rowTotals[rowIndex]);
    let widths = row.map((key) => Math.max(2.6, (usableW * stageMembers.get(key).length) / rowTotal));
    const widthSum = widths.reduce((sum, value) => sum + value, 0);
    widths = widths.map((value) => (value * usableW) / widthSum);
    const rowHeight = rowHeights[rowIndex];
    let xCursor = x0;
    row.forEach((key, colIndex) => {
      const width = widths[colIndex];
      const territory = { x0: xCursor, x1: xCursor + width, z0: zCursor, z1: zCursor + rowHeight };
      const slab = new THREE.Mesh(
        slabGeo(
          territory.x0 + 0.1,
          territory.x1 - 0.1,
          territory.z0 + 0.1,
          territory.z1 - 0.1,
          0.7,
          0.12,
          dark ? "#1f242c" : "#edf1f6"
        ),
        territoryMat
      );
      slab.position.y = -0.32;
      slab.receiveShadow = true;
      scene.add(slab);

      const list = [...stageMembers.get(key)].sort((a, b) => {
        if (a.status !== b.status) return a.status === "working" ? -1 : 1;
        return hash(a.id) - hash(b.id);
      });
      const innerX0 = territory.x0 + 0.45;
      const innerX1 = territory.x1 - 0.45;
      const innerZ0 = territory.z0 + 1.0;
      const innerZ1 = territory.z1 - 0.4;
      const innerW = Math.max(0.8, innerX1 - innerX0);
      const innerH = Math.max(0.8, innerZ1 - innerZ0);
      const count = list.length;
      const colsK = Math.max(1, Math.ceil(Math.sqrt(count * Math.max(0.5, innerW / innerH))));
      const rowsK = Math.ceil(count / colsK);
      const cellW = innerW / colsK;
      const cellH = innerH / rowsK;
      list.forEach((agent, i) => {
        const col = i % colsK;
        const rowK = Math.floor(i / colsK);
        const jx = ((hash(agent.id) % 100) / 100 - 0.5) * cellW * 0.3;
        const jz = ((hash(agent.id + "z") % 100) / 100 - 0.5) * cellH * 0.3;
        const x = innerX0 + (col + 0.5) * cellW + jx;
        const z = innerZ0 + (rowK + 0.5) * cellH + jz;
        placed.set(agent.id, { x, z });
        agentPos.set(agent.id, { x, z, agent, working: agent.status === "working" });
      });
      stageBands.set(key, {
        minX: innerX0,
        maxX: innerX1,
        minZ: innerZ0,
        maxZ: innerZ1,
        centerX: (territory.x0 + territory.x1) / 2,
        labelX: territory.x0 + 0.35,
        labelZ: territory.z0 + 0.45,
      });
      xCursor += width + gap;
    });
    zCursor += rowHeight + gap;
  });

  /* ---------- stage labels ---------- */
  for (const stage of view.stages) {
    const band = stageBands.get(stage.key);
    if (!band) continue;
    const widthPx = Math.max(64, (band.x1 - band.x0) * 36);
    const narrow = widthPx < 140;
    const el = btn(
      "silicon-stage",
      `<b>${safe(stage.name)}</b>${narrow ? "" : `<span>${stage.agentCount} 位 · ${stage.workingCount} 在岗</span>`}`,
      () => onStage(stage.key)
    );
    el.style.maxWidth = `${widthPx}px`;
    el.title = `${stage.name} · ${stage.agentCount} 位 · ${stage.workingCount} 在岗`;
    tag(el, band.labelX, 0.2, band.labelZ, 0, 0, 10);
  }

  /* ---------- crowd robots (sitting idle) + working leads (standing) ---------- */
  const defs = bigRobotDefs();
  const groups = new Map();
  view.agents.forEach((agent) => {
    if (agent.status === "working") return;
    const variant = hash(agent.id) % ROBOT_VARIANTS.length;
    if (!groups.has(variant)) groups.set(variant, { variant, list: [] });
    groups.get(variant).list.push(agent);
  });
  const dummy = new THREE.Object3D();
  for (const [variant, group] of groups) {
    const def = defs[ROBOT_VARIANTS[variant]] ?? defs.v1;
    const geo = crowdRobotGeo({ ...def, eyeColor: "#b8bfcc", sitting: true });
    const mesh = new THREE.InstancedMesh(geo, sleepMat, group.list.length);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.userData.agents = group.list;
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    scene.add(mesh);
    clickables.push(mesh);
    group.list.forEach((agent, index) => {
      const pos = placed.get(agent.id);
      const yaw = ((hash(agent.id + "r") % 360) / 180 - 1) * 0.35;
      dummy.position.set(pos.x, 0, pos.z);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.setScalar(0.19);
      dummy.updateMatrix();
      mesh.setMatrixAt(index, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
  }

  for (const agent of view.agents) {
    if (agent.status !== "working") continue;
    const pos = placed.get(agent.id);
    const variant = hash(agent.id) % ROBOT_VARIANTS.length;
    const def = defs[ROBOT_VARIANTS[variant]] ?? defs.v1;
    const mesh = new THREE.Mesh(robotGeo({ ...def, eyeColor: "#9ff0d2", state: "work" }, 0.85), activeMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.agent = agent;
    mesh.position.set(pos.x, 0, pos.z);
    mesh.scale.setScalar(0.46);
    scene.add(mesh);
    clickables.push(mesh);
    const band = stageBands.get(agent.stage) ?? { minX: pos.x - 1, maxX: pos.x + 1, minZ: pos.z - 1, maxZ: pos.z + 1 };
    const yaw = ((hash(agent.id + "r") % 360) / 180 - 1) * 0.35;
    const entry = {
      agent,
      mesh,
      x: pos.x,
      z: pos.z,
      homeX: pos.x,
      homeZ: pos.z,
      yaw,
      targetX: pos.x,
      targetZ: pos.z,
      mode: "walk",
      timer: 0.5 + ((hash(agent.id + "t") % 100) / 100) * 2,
      partnerId: null,
      bubble: null,
      bubbleText: "",
      band: { minX: band.minX + 0.4, maxX: band.maxX - 0.4, minZ: band.minZ + 0.3, maxZ: band.maxZ - 0.3 },
      phase: (hash(agent.id) % 628) / 100,
    };
    entry.bubbleLevel = workingEntries.length % 4;
    workingEntries.push(entry);
    agentPos.set(agent.id, { x: pos.x, z: pos.z, agent, working: true, entry });
  }

  /* ---------- working agents: walking, chatting, bubbles ---------- */
  const workingIds = new Set(workingEntries.map((entry) => entry.agent.id));
  const workingPartners = new Map();
  for (const edge of view.edges) {
    if (!workingIds.has(edge.from) || !workingIds.has(edge.to)) continue;
    if (!workingPartners.has(edge.from)) workingPartners.set(edge.from, edge.to);
    if (!workingPartners.has(edge.to)) workingPartners.set(edge.to, edge.from);
  }
  for (const entry of workingEntries) {
    let partnerId = workingPartners.get(entry.agent.id) ?? null;
    if (!partnerId) {
      let best = Infinity;
      for (const other of workingEntries) {
        if (other === entry || other.agent.stage !== entry.agent.stage) continue;
        const d = Math.hypot(other.x - entry.x, other.z - entry.z);
        if (d < best) {
          best = d;
          partnerId = other.agent.id;
        }
      }
    }
    entry.partnerId = partnerId;
    const bubble = document.createElement("span");
    bubble.className = "silicon-bubble";
    labels.appendChild(bubble);
    entry.bubble = bubble;
    setBubble(entry, taskBubbleText(entry.agent));
    bubbles.set(entry.agent.id, entry);
  }

  function taskBubbleText(agent) {
    const task = agent.task;
    if (task?.issueIdentifier) {
      return `${task.issueIdentifier} ${truncate(task.issueTitle || task.triggerSummary || "执行任务中", 18)}`;
    }
    if (task?.triggerSummary) return truncate(task.triggerSummary.replace(/\s+/g, " "), 24);
    return "执行任务中";
  }

  function setBubble(entry, text) {
    if (entry.bubbleText === text) return;
    entry.bubbleText = text;
    entry.bubble.textContent = text;
  }

  /* ---------- collaboration edges ---------- */
  const edgeList = [...view.edges]
    .filter((edge) => agentPos.has(edge.from) && agentPos.has(edge.to))
    .sort((a, b) => {
      const aw = (workingIds.has(a.from) ? 0 : 1) + (workingIds.has(a.to) ? 0 : 1);
      const bw = (workingIds.has(b.from) ? 0 : 1) + (workingIds.has(b.to) ? 0 : 1);
      return aw - bw;
    })
    .slice(0, 80);
  for (const edge of edgeList) {
    const from = agentPos.get(edge.from);
    const to = agentPos.get(edge.to);
    if (!from || !to) continue;
    const start = new THREE.Vector3(from.x, 0.55, from.z);
    const end = new THREE.Vector3(to.x, 0.55, to.z);
    const mid = new THREE.Vector3(
      (from.x + to.x) / 2,
      1.3 + Math.min(2.0, start.distanceTo(end) * 0.1),
      (from.z + to.z) / 2
    );
    const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
    const color = EDGE_COLORS[edge.kind] ?? EDGE_COLORS.squad;
    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 24, edge.kind === "squad" ? 0.022 : 0.03, 5, false),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.24, depthWrite: false })
    );
    scene.add(tube);
    const pulse = new THREE.Mesh(
      new THREE.SphereGeometry(0.07, 10, 10),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85 })
    );
    scene.add(pulse);
    edgeObjects.push({
      edge,
      curve,
      tube,
      pulse,
      offset: (hash(edge.from + edge.to) % 100) / 100,
      speed: edge.kind === "handoff" ? 0.18 : 0.11,
    });
  }

  /* ---------- hover label & selection rings ---------- */
  const hoverEl = document.createElement("span");
  hoverEl.className = "silicon-hover";
  hoverEl.hidden = true;
  labels.appendChild(hoverEl);

  const selectRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.5, 0.045, 8, 32),
    new THREE.MeshBasicMaterial({ color: "#4a67ee", transparent: true, opacity: 0.9 })
  );
  selectRing.rotation.x = Math.PI / 2;
  selectRing.visible = false;
  scene.add(selectRing);
  const hoverRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.5, 0.035, 8, 32),
    new THREE.MeshBasicMaterial({ color: "#94a3b8", transparent: true, opacity: 0.6 })
  );
  hoverRing.rotation.x = Math.PI / 2;
  hoverRing.visible = false;
  scene.add(hoverRing);

  function updateRings() {
    const sel = selectedId ? agentPos.get(selectedId) : null;
    selectRing.visible = !!sel;
    if (sel) selectRing.position.set(sel.x, 0.06, sel.z);
    const hov = hoveredId ? agentPos.get(hoveredId) : null;
    hoverRing.visible = !!hov && hoveredId !== selectedId;
    if (hov) hoverRing.position.set(hov.x, 0.06, hov.z);
  }

  function highlightEdges() {
    const active = selectedId || hoveredId;
    for (const obj of edgeObjects) {
      const connected = active && (obj.edge.from === active || obj.edge.to === active);
      obj.tube.material.opacity = active ? (connected ? 0.9 : 0.05) : 0.24;
      obj.pulse.visible = !active || connected;
    }
    updateRings();
  }

  /* ---------- camera ---------- */
  function fit(bounds, rect, snap) {
    const { x0: bx0, x1: bx1, z0: bz0, z1: bz1, h = 2.8 } = bounds;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const x of [bx0, bx1]) for (const z of [bz0, bz1]) for (const y of [0, h]) {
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
    if (focus.kind === "stage") {
      const band = stageBands.get(focus.stage);
      if (band) {
        return { x0: band.minX - 1.2, x1: band.maxX + 1.2, z0: band.minZ - 1.4, z1: band.maxZ + 1.4, h: 2.6 };
      }
    }
    return BOUNDS;
  }

  function layout(snap) {
    const rect = { l: 16, t: 6, r: W - 16, b: H - 44 };
    if (focus.kind === "agent") {
      const pos = agentPos.get(focus.agentId);
      if (pos) {
        const bounds = BOUNDS;
        const vSpan = (bounds.z1 - bounds.z0) * SP + bounds.h * CP;
        const basePpu = Math.min(
          (rect.r - rect.l) / (bounds.x1 - bounds.x0),
          (rect.b - rect.t) / vSpan
        );
        const ppu = Math.min(Math.max(basePpu * 2.6, 72), 128);
        const panelInset = W <= 1100 ? 372 : 432;
        const visibleRight = panelOpen ? W - panelInset : rect.r;
        const sx = Math.max(rect.l + 80, (rect.l + visibleRight) / 2);
        goal = { x: pos.x, z: pos.z, ppu, sx, sy: (rect.t + rect.b) / 2 };
        if (snap || still) {
          Object.assign(viewState, goal);
          applyCamera();
          updateOverlays();
        }
        return;
      }
    }
    if (panelOpen && focus.kind === "stage") rect.r -= W <= 1100 ? 372 : 432;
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
    const ts = Math.max(11, Math.min(14, viewState.ppu * 0.3));
    labels.style.setProperty("--ts", ts.toFixed(1) + "px");
    for (const t of tags) {
      const show = viewState.ppu >= t.minPpu;
      if (t.show !== show) { t.show = show; t.el.style.visibility = show ? "" : "hidden"; }
      if (!show) continue;
      v.copy(t.p).project(cam);
      t.el.style.transform = `translate(${(((v.x + 1) / 2) * W).toFixed(1)}px,${(((1 - v.y) / 2) * H).toFixed(1)}px) translate(${t.ax * 100}%,${t.ay * 100}%)`;
    }
  }

  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpScale = new THREE.Vector3();
  const tmpEuler = new THREE.Euler();

  function moveEntry(entry, dt, time) {
    const agent = entry.agent;
    const partner = entry.partnerId ? agentPos.get(entry.partnerId) : null;
    if (entry.mode === "walk") {
      const dx = entry.targetX - entry.x;
      const dz = entry.targetZ - entry.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.04) {
        const step = Math.min(dist, 0.55 * dt);
        entry.x += (dx / dist) * step;
        entry.z += (dz / dist) * step;
        entry.yaw += (Math.atan2(dx, dz) - entry.yaw) * Math.min(1, dt * 5);
      }
      entry.timer -= dt;
      if (dist <= 0.05 || entry.timer <= 0) {
        if (partner && Math.random() < 0.32) {
          entry.mode = "chat";
          entry.timer = 2.6 + Math.random() * 2.4;
          setBubble(entry, `与 ${truncate(partner.agent.name, 6)} 讨论中`);
        } else {
          entry.mode = "walk";
          entry.timer = 2 + Math.random() * 3;
          entry.targetX = Math.min(entry.band.maxX, Math.max(entry.band.minX, entry.homeX + (Math.random() - 0.5) * 3.2));
          entry.targetZ = Math.min(entry.band.maxZ, Math.max(entry.band.minZ, entry.homeZ + (Math.random() - 0.5) * 2.4));
          setBubble(entry, taskBubbleText(agent));
        }
      }
    } else {
      entry.timer -= dt;
      if (partner) {
        const dx = partner.x - entry.x;
        const dz = partner.z - entry.z;
        entry.yaw += (Math.atan2(dx, dz) - entry.yaw) * Math.min(1, dt * 4);
      }
      if (entry.timer <= 0) {
        entry.mode = "walk";
        entry.timer = 2 + Math.random() * 3;
        entry.targetX = Math.min(entry.band.maxX, Math.max(entry.band.minX, entry.homeX + (Math.random() - 0.5) * 3.2));
        entry.targetZ = Math.min(entry.band.maxZ, Math.max(entry.band.minZ, entry.homeZ + (Math.random() - 0.5) * 2.4));
        setBubble(entry, taskBubbleText(agent));
      }
    }
    const bob = still ? 0 : Math.sin(time * 7 + entry.phase) * 0.035;
    const selected = selectedId === agent.id;
    const scale = 0.46 * (selected ? 1.12 : 1);
    entry.mesh.position.set(entry.x, bob, entry.z);
    entry.mesh.rotation.set(0, entry.yaw, 0);
    entry.mesh.scale.setScalar(scale);
    const pos = agentPos.get(agent.id);
    if (pos) {
      pos.x = entry.x;
      pos.z = entry.z;
    }
  }

  function updateBubbles() {
    for (const entry of workingEntries) {
      const bubble = entry.bubble;
      if (!bubble) continue;
      const visible = entry.mode === "chat" || entry.agent.task?.status === "running";
      bubble.hidden = !visible;
      if (!visible) continue;
      const p = project(entry.x, 1.45 + entry.bubbleLevel * 0.38, entry.z);
      bubble.style.transform = `translate(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px) translate(-50%,-100%)`;
    }
    if (hoveredId && hoverEl) {
      const pos = agentPos.get(hoveredId);
      if (pos) {
        const agent = pos.agent;
        const status = agent.status === "working" ? "在干活" : agent.status === "idle" ? "休眠中 Zzz" : "离线";
        const text = `${agent.name} · ${status}`;
        if (hoverEl.textContent !== text) hoverEl.textContent = text;
        const p = project(pos.x, 1.15, pos.z);
        hoverEl.style.transform = `translate(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px) translate(-50%,-100%)`;
        hoverEl.hidden = false;
      }
    } else if (hoverEl) {
      hoverEl.hidden = true;
    }
  }

  let last = 0;
  function draw(ms) {
    const rawDt = Math.max(0, (ms - last) / 1000);
    const dt = Math.min(0.05, rawDt);
    last = ms;
    const t = ms / 1000;
    const k = 1 - Math.exp(-Math.min(0.4, rawDt) * 6);
    if (focus.kind === "agent") {
      const pos = agentPos.get(focus.agentId);
      if (pos) {
        goal.x = pos.x;
        goal.z = pos.z;
      }
    }
    for (const p in goal) viewState[p] += (goal[p] - viewState[p]) * k;
    applyCamera();
    updateOverlays();
    if (!still) {
      for (const entry of workingEntries) moveEntry(entry, dt, t);
      for (const obj of edgeObjects) {
        const f = (t * obj.speed + obj.offset) % 1;
        obj.pulse.position.copy(obj.curve.getPointAt(f));
      }
    }
    updateBubbles();
    renderer.render(scene, cam);
  }
  renderer.setAnimationLoop(draw);

  const ray = new THREE.Raycaster();
  const pt = new THREE.Vector2();
  function pick(e) {
    const r = canvas.getBoundingClientRect();
    pt.set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
    ray.setFromCamera(pt, cam);
    const hit = ray.intersectObjects(clickables, false)[0];
    if (!hit) return null;
    const mesh = hit.object;
    if (mesh.userData.agent) return mesh.userData.agent;
    const list = mesh.userData.agents;
    if (!list || hit.instanceId == null) return null;
    return list[hit.instanceId] ?? null;
  }
  canvas.addEventListener("click", (e) => {
    const agent = pick(e);
    if (agent) onAgent(agent);
  });
  canvas.addEventListener("pointermove", (e) => {
    const agent = pick(e);
    canvas.style.cursor = agent ? "pointer" : "";
    const next = agent?.id ?? null;
    if (next !== hoveredId) {
      hoveredId = next;
      highlightEdges();
    }
  });
  canvas.addEventListener("pointerleave", () => {
    if (hoveredId) {
      hoveredId = null;
      highlightEdges();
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
    select(agentId) {
      selectedId = agentId || null;
      highlightEdges();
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
