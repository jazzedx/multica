/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- real-time three.js scene for the silicon board's agent map.
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { prefersReducedMotion } from "@multica/core/appearance";
import { minionGeo, robotGeo, bigRobotDefs } from "./silicon-board-models";

const PITCH = 0.74;
const SP = Math.sin(PITCH);
const CP = Math.cos(PITCH);
const still = prefersReducedMotion();

const STAGE_POS = {
  requirement: [-12.5, 4.0],
  design: [-12.5, 10.0],
  dev: [0, 4.0],
  test: [0, 10.0],
  fix: [12.5, 4.0],
  delivery: [12.5, 10.0],
};

const STAGE_ORDER = ["requirement", "design", "dev", "test", "fix", "delivery"];
const ROBOT_VARIANTS = ["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9", "v10", "v11", "v12"];
const EDGE_COLORS = { handoff: "#4a67ee", issue: "#0d9488", squad: "#94a3b8" };

const BOUNDS = {
  all: { x0: -19.2, x1: 19.2, z0: -0.8, z1: 13.6, h: 3.4 },
};

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function truncateName(name) {
  const runes = [...name];
  if (runes.length <= 6) return name;
  return runes.slice(0, 6).join("") + "…";
}

export function createSiliconScene({ host, canvas, labels, view, onAgent, onStage }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.04;

  const scene = new THREE.Scene();
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.6;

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
    new THREE.ShadowMaterial({ color: "#30387f", opacity: 0.14 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.45;
  floor.receiveShadow = true;
  scene.add(floor);

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.46, metalness: 0 });
  const sleepMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0, color: "#9aa2b1" });
  const addMesh = (geo, material = mat) => {
    const m = new THREE.Mesh(geo, material);
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
    return m;
  };

  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 220);
  let W = 1;
  let H = 1;
  const viewState = { x: 0, z: 6, ppu: 42, sx: 0, sy: 0 };
  let goal = { ...viewState };
  let focus = { kind: "all" };
  let selectedId = null;
  let hoveredId = null;
  let panelOpen = false;

  const tags = [];
  const v = new THREE.Vector3();
  const clickables = [];
  const agents = [];
  const minionBuckets = {};
  const edgeObjects = [];
  const stageLabels = [];
  const zzzLabels = [];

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

  /* ---------- flow path through the six stages ---------- */
  {
    const pts = STAGE_ORDER.map((key) => {
      const [x, z] = STAGE_POS[key];
      return new THREE.Vector3(x, 0.02, z);
    });
    const curve = new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0.35);
    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 160, 0.045, 8, false),
      new THREE.MeshBasicMaterial({ color: "#8b95a8", transparent: true, opacity: 0.16 })
    );
    scene.add(tube);
  }

  /* ---------- stage labels ---------- */
  for (const stage of view.stages) {
    const pos = STAGE_POS[stage.key];
    if (!pos) continue;
    const [x, z] = pos;
    const el = btn(
      "silicon-stage",
      `<b>${safe(stage.name)}</b><span>${stage.agentCount} 位 · ${stage.workingCount} 在岗</span>`,
      () => onStage(stage.key)
    );
    tag(el, x - 3.8, 0.2, z - 0.4, -1, 0, 12);
    stageLabels.push(el);
  }

  /* ---------- agents ---------- */
  const defs = bigRobotDefs();
  const agentsByStage = new Map();
  for (const agent of view.agents) {
    if (!agentsByStage.has(agent.stage)) agentsByStage.set(agent.stage, []);
    agentsByStage.get(agent.stage).push(agent);
  }

  function addMinion(x, z, phase) {
    const r = Math.random();
    const variant = r < 0.06 ? "wave" : r < 0.3 ? "back" : "front";
    if (!minionBuckets[variant]) minionBuckets[variant] = [];
    minionBuckets[variant].push({ x, z, phase, rot: (Math.random() - 0.5) * 0.6 });
  }

  for (const [stageKey, list] of agentsByStage) {
    const pos = STAGE_POS[stageKey];
    if (!pos) continue;
    const [ax, az] = pos;
    const n = list.length;
    const cols = Math.min(n, 3);
    const rows = Math.ceil(n / cols);
    list.forEach((agent, index) => {
      const row = Math.floor(index / cols);
      const col = index % cols;
      const inRow = row === rows - 1 ? n - row * cols : cols;
      const offset = (cols - inRow) / 2;
      const jitter = ((hash(agent.id) % 100) / 100 - 0.5) * 0.24;
      const x = ax + (col + offset - (cols - 1) / 2) * 2.5 + jitter;
      const z = az + (row - (rows - 1) / 2) * 2.0 + jitter * 0.5;
      const working = agent.status === "working";
      const variant = ROBOT_VARIANTS[hash(agent.id) % ROBOT_VARIANTS.length];
      const def = defs[variant] ?? defs.v1;
      const eyeColor = working ? (agent.status === "working" ? "#9ff0d2" : "#c3c8dc") : "#b9bfcc";
      const mesh = addMesh(robotGeo({ ...def, eyeColor, state: working ? "work" : "idle" }), working ? mat : sleepMat);
      mesh.position.set(x, 0, z);
      mesh.rotation.y = ((hash(agent.id) % 9) - 4) * 0.05;
      mesh.scale.setScalar(working ? 1.1 : 1.0);
      mesh.userData.agent = agent;
      clickables.push(mesh);
      const entry = {
        agent,
        mesh,
        x,
        z,
        working,
        phase: (hash(agent.id) % 628) / 100,
        baseRot: mesh.rotation.y,
        orbit: null,
        baseScale: working ? 1.1 : 1.0,
      };
      if (working) {
        // A small orbiting spark and a few helpers show the agent at work.
        const orbit = new THREE.Mesh(
          new THREE.SphereGeometry(0.11, 16, 16),
          new THREE.MeshStandardMaterial({ color: "#ffd43b", emissive: "#ffd43b", emissiveIntensity: 0.35, roughness: 0.3 })
        );
        orbit.castShadow = true;
        scene.add(orbit);
        entry.orbit = orbit;
        for (let i = 0; i < 4; i++) {
          const angle = (i / 4) * Math.PI * 2 + entry.phase;
          addMinion(x + Math.cos(angle) * 1.05, z + Math.sin(angle) * 0.8 + 0.25, entry.phase + i);
        }
      }
      agents.push(entry);

      const label = tag(
        btn(
          `silicon-agent ${agent.status}`,
          `<span class="silicon-agent-dot"></span><b>${safe(truncateName(agent.name))}</b>`,
          () => onAgent(agent)
        ),
        x,
        0.1,
        z + 0.95,
        -0.5,
        0,
        14
      );
      label.dataset.agentId = agent.id;
      agent._label = label;

      if (!working) {
        const zzz = document.createElement("span");
        zzz.className = "silicon-zzz";
        zzz.textContent = agent.status === "offline" ? "z" : "Zzz";
        zzz.style.animationDelay = `${(hash(agent.id) % 20) / 10}s`;
        labels.appendChild(zzz);
        tags.push({ el: zzz, p: new THREE.Vector3(x + 0.55, 2.0, z + 0.08), ax: -0.2, ay: 0, minPpu: 0 });
        zzzLabels.push({ el: zzz, agentId: agent.id });
      }
    });
  }

  /* ---------- collaboration edges ---------- */
  const agentPos = new Map(agents.map((entry) => [entry.agent.id, entry]));
  for (const edge of view.edges) {
    const from = agentPos.get(edge.from);
    const to = agentPos.get(edge.to);
    if (!from || !to) continue;
    const start = new THREE.Vector3(from.x, 0.65, from.z);
    const end = new THREE.Vector3(to.x, 0.65, to.z);
    const mid = new THREE.Vector3(
      (from.x + to.x) / 2,
      1.5 + Math.min(2.2, start.distanceTo(end) * 0.12),
      (from.z + to.z) / 2
    );
    const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
    const color = EDGE_COLORS[edge.kind] ?? EDGE_COLORS.squad;
    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 28, edge.kind === "squad" ? 0.028 : 0.04, 6, false),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.34, depthWrite: false })
    );
    scene.add(tube);
    const pulse = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 12, 12),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 })
    );
    scene.add(pulse);
    edgeObjects.push({ edge, curve, tube, pulse, offset: (hash(edge.from + edge.to) % 100) / 100, speed: edge.kind === "handoff" ? 0.16 : 0.1 });
  }

  /* ---------- minions (instanced) ---------- */
  const minionGroups = [];
  for (const [key, items] of Object.entries(minionBuckets)) {
    if (!items.length) continue;
    const geo = minionGeo({ back: key === "back", wave: key === "wave", blue: false, q: 0.55 });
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
    if (focus.kind === "agent") {
      const entry = agentPos.get(focus.agentId);
      if (!entry) return BOUNDS.all;
      return { x0: entry.x - 3.2, x1: entry.x + 3.2, z0: entry.z - 2.8, z1: entry.z + 3.2, h: 3.0 };
    }
    if (focus.kind === "stage") {
      const pos = STAGE_POS[focus.stage];
      if (!pos) return BOUNDS.all;
      return { x0: pos[0] - 4.2, x1: pos[0] + 4.2, z0: pos[1] - 3.6, z1: pos[1] + 4.0, h: 3.0 };
    }
    return BOUNDS.all;
  }

  function layout(snap) {
    const rect = { l: 18, t: 6, r: W - 18, b: H - 6 };
    if (panelOpen) rect.r -= 420;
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
    const fs = Math.max(10.5, Math.min(13, viewState.ppu * 0.3));
    const ts = Math.max(12, Math.min(15, viewState.ppu * 0.34));
    labels.style.setProperty("--fs", fs.toFixed(1) + "px");
    labels.style.setProperty("--ts", ts.toFixed(1) + "px");
    for (const t of tags) {
      const show = viewState.ppu >= t.minPpu;
      if (t.show !== show) { t.show = show; t.el.style.visibility = show ? "" : "hidden"; }
      if (!show) continue;
      v.copy(t.p).project(cam);
      t.el.style.transform = `translate(${(((v.x + 1) / 2) * W).toFixed(1)}px,${(((1 - v.y) / 2) * H).toFixed(1)}px) translate(${t.ax * 100}%,${t.ay * 100}%)`;
    }
  }

  function highlightEdges() {
    const active = selectedId || hoveredId;
    for (const obj of edgeObjects) {
      const connected = active && (obj.edge.from === active || obj.edge.to === active);
      obj.tube.material.opacity = active ? (connected ? 0.9 : 0.07) : 0.34;
      obj.pulse.visible = !active || connected;
    }
    for (const entry of agents) {
      const on = entry.agent.id === selectedId || entry.agent.id === hoveredId;
      if (entry.agent._label) entry.agent._label.classList.toggle("on", on);
    }
  }

  const dummy = new THREE.Object3D();
  let last = 0;
  function animate(t) {
    for (const group of minionGroups) {
      for (let i = 0; i < group.items.length; i++) {
        const h = group.items[i];
        const hop = still ? 0 : Math.max(0, Math.sin(t * 5 + h.phase)) * 0.07;
        dummy.position.set(h.x, hop, h.z);
        dummy.rotation.set(0, h.rot, 0);
        dummy.scale.setScalar(0.22);
        dummy.updateMatrix();
        group.mesh.setMatrixAt(i, dummy.matrix);
      }
      group.mesh.instanceMatrix.needsUpdate = true;
    }
    for (const entry of agents) {
      const q = still ? 0 : t + entry.phase;
      if (entry.working) {
        entry.mesh.position.y = Math.abs(Math.sin(q * 4.2)) * 0.07;
        entry.mesh.rotation.y = entry.baseRot + Math.sin(q * 1.6) * 0.12;
        entry.mesh.rotation.z = Math.sin(q * 3.1) * 0.025;
        const target = entry.baseScale * (selectedId === entry.agent.id ? 1.12 : 1);
        entry.mesh.scale.x += (target - entry.mesh.scale.x) * 0.16;
        entry.mesh.scale.y = entry.mesh.scale.z = entry.mesh.scale.x;
        if (entry.orbit) {
          const a = q * 2.2;
          entry.orbit.position.set(entry.x + Math.cos(a) * 0.95, 1.9 + Math.sin(q * 3) * 0.12, entry.z + Math.sin(a) * 0.7);
          entry.orbit.visible = true;
        }
      } else {
        // Sleeping: slow breathing, eyes dimmed, no orbiting spark.
        const breathe = 1 + (still ? 0 : Math.sin(q * 0.9) * 0.018);
        entry.mesh.position.y = 0;
        entry.mesh.rotation.y = entry.baseRot + Math.sin(q * 0.35) * 0.04;
        entry.mesh.rotation.z = 0.035;
        entry.mesh.scale.set(entry.baseScale * (selectedId === entry.agent.id ? 1.1 : 1), entry.baseScale * breathe, entry.baseScale);
        if (entry.orbit) entry.orbit.visible = false;
      }
    }
    for (const obj of edgeObjects) {
      const f = still ? 0.5 : (t * obj.speed + obj.offset) % 1;
      obj.pulse.position.copy(obj.curve.getPointAt(f));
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
    if (obj?.userData.agent) onAgent(obj.userData.agent);
  });
  canvas.addEventListener("pointermove", (e) => {
    const obj = pick(e);
    canvas.style.cursor = obj ? "pointer" : "";
    const next = obj?.userData.agent?.id ?? null;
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
