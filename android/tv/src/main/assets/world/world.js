// SPDX-License-Identifier: GPL-3.0-or-later
// LiveLink ride world, style bake-off build. Renders a POV ride along a route with
// terrain and scenery generated in chunks ahead of the rider, a ride HUD, a perf
// panel, dynamic resolution, and a benchmark mode that logs a summary line.
//
// URL parameters: style=lowpoly|toon|neon|semi  fps=60|30  bench=<seconds>
//                 suite=1 (bench every style in turn)  aa=1  stats=0  metric=1
import * as THREE from './vendor/three/three.module.js';
import { ProceduralRoute, terrainHeight, rng } from './route.js';
import { STYLES, styleById } from './styles.js';
import { buildImpostorAtlas, impostorMesh } from './impostors.js';

const params = new URLSearchParams(location.search);
const style = styleById(params.get('style') || 'lowpoly');
let fpsCap = Number(params.get('fps')) === 30 ? 30 : 60;
const benchSeconds = Number(params.get('bench')) || 0;
const suite = params.get('suite') === '1';
const metric = params.get('metric') === '1';

const CHUNK = 160;          // metres of route per chunk
const AHEAD = 1700;         // generate this far ahead
const BEHIND = 160;
const LANE = 1.4;           // ride on the right-hand half of the road
const EYE = 1.65;

// --- Renderer -----------------------------------------------------------------
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: params.get('aa') === '1', powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
const basePixelRatio = Math.min(window.devicePixelRatio || 1, 2);
const fixedScale = Number(params.get('scale')) || 0;
let renderScale = fixedScale || Math.min(1, style.maxScale || 1);
function applySize() {
  renderer.setPixelRatio(basePixelRatio * renderScale);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.5, 4200);
style.setup(scene, renderer);
applySize();
window.addEventListener('resize', applySize);

const gl = renderer.getContext();
const dbg = gl.getExtension('WEBGL_debug_renderer_info');
const gpuName = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown GPU';

// --- Route and shared materials ----------------------------------------------
const route = new ProceduralRoute({ hilliness: 1, seed: 7 });
const terrainMat = style.terrainMaterial();
const roadMat = style.roadMaterial();
const scenery = style.scenery();
for (const item of scenery) if (item.tint) item.mat.color.set(0xffffff);
const atlas = style.impostors ? buildImpostorAtlas(renderer, style.impostorVariants()) : null;
const outlineMat = new THREE.MeshBasicMaterial({ color: 0x1d2433, side: THREE.BackSide });
const lineMat = style.lines ? new THREE.LineBasicMaterial({ vertexColors: true, fog: true }) : null;

function acrossOffsets(detail) {
  const half = [0, 3.2, 4.6, 7, 11, 17, 25, 36, 50, 68, 92, 122, 160, 210, 270, 340, 430];
  let out = half;
  if (detail > 1) {
    out = [];
    for (let i = 0; i < half.length; i++) {
      out.push(half[i]);
      if (i + 1 < half.length && half[i] >= 7) out.push((half[i] + half[i + 1]) / 2);
    }
  }
  return [...out.slice(1).reverse().map((u) => -u), ...out];
}
const ACROSS = acrossOffsets(style.terrainDetail);
const ALONG_STEP = style.terrainDetail > 1 ? 5 : 8;

// --- Chunks -------------------------------------------------------------------
const chunks = new Map();

function buildTerrain(k) {
  const s0 = k * CHUNK;
  const rows = Math.round(CHUNK / ALONG_STEP) + 1;
  const cols = ACROSS.length;
  const pos = new Float32Array(rows * cols * 3);
  const col = new Float32Array(rows * cols * 3);
  const uv = style.textured ? new Float32Array(rows * cols * 2) : null;
  const heights = new Float32Array(rows * cols);
  const elev = new Float32Array(rows);
  for (let r = 0; r < rows; r++) {
    const s = s0 + r * ALONG_STEP;
    const p = route.at(s);
    elev[r] = p.e;
    for (let c = 0; c < cols; c++) {
      const u = ACROSS[c];
      const wx = p.x + p.nx * u, wz = p.z + p.nz * u;
      const h = terrainHeight(route, s, u, wx, wz, 1);
      const i = r * cols + c;
      heights[i] = h;
      pos[i * 3] = wx; pos[i * 3 + 1] = h; pos[i * 3 + 2] = wz;
      if (uv) { uv[i * 2] = wx / 14; uv[i * 2 + 1] = wz / 14; }
    }
  }
  const rnd = rng(k * 7919 + 13);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const cn = Math.min(cols - 1, c + 1), cp = Math.max(0, c - 1);
      const rn = Math.min(rows - 1, r + 1), rp = Math.max(0, r - 1);
      const du = Math.abs(ACROSS[cn] - ACROSS[cp]) || 1;
      const ds = Math.max(1, (rn - rp) * ALONG_STEP);
      const slope = Math.hypot((heights[r * cols + cn] - heights[r * cols + cp]) / du,
        (heights[rn * cols + c] - heights[rp * cols + c]) / ds);
      const rgb = style.terrainColor(heights[i] - elev[r], slope, rnd(), Math.abs(ACROSS[c]), pos[i * 3], pos[i * 3 + 2]);
      col[i * 3] = rgb[0]; col[i * 3 + 1] = rgb[1]; col[i * 3 + 2] = rgb[2];
    }
  }
  const index = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c, b = a + 1, d = a + cols, e = d + 1;
      index.push(a, b, d, b, e, d); // counter-clockwise seen from above, so the faces point up
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (uv) geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  if (style.baked) {
    const nrm = geo.attributes.normal, nv = new THREE.Vector3();
    for (let i = 0; i < rows * cols; i++) {
      const light = style.bake(nv.set(nrm.getX(i), nrm.getY(i), nrm.getZ(i)));
      col[i * 3] *= light; col[i * 3 + 1] *= light; col[i * 3 + 2] *= light;
    }
  }
  const group = new THREE.Group();
  group.add(new THREE.Mesh(geo, terrainMat));

  if (lineMat) {
    const lp = [], lc = [];
    const push = (i, au) => {
      lp.push(pos[i * 3], pos[i * 3 + 1] + 0.06, pos[i * 3 + 2]);
      lc.push(...style.lineColor(au));
    };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols - 1; c++) { push(r * cols + c, Math.abs(ACROSS[c])); push(r * cols + c + 1, Math.abs(ACROSS[c + 1])); }
    }
    for (let c = 0; c < cols; c++) {
      if (Math.abs(ACROSS[c]) < 4) continue;
      for (let r = 0; r < rows - 1; r++) { push(r * cols + c, Math.abs(ACROSS[c])); push((r + 1) * cols + c, Math.abs(ACROSS[c])); }
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    lg.setAttribute('color', new THREE.Float32BufferAttribute(lc, 3));
    group.add(new THREE.LineSegments(lg, lineMat));
  }
  return group;
}

function buildRoad(k) {
  const s0 = k * CHUNK, step = 4, rows = CHUNK / step + 1;
  const pos = new Float32Array(rows * 2 * 3), uv = new Float32Array(rows * 2 * 2);
  for (let r = 0; r < rows; r++) {
    const s = s0 + r * step, p = route.at(s);
    for (let side = 0; side < 2; side++) {
      const u = side ? -3 : 3, i = r * 2 + side;
      pos[i * 3] = p.x + p.nx * u; pos[i * 3 + 1] = p.e + 0.08; pos[i * 3 + 2] = p.z + p.nz * u;
      uv[i * 2] = side; uv[i * 2 + 1] = s / 12;
    }
  }
  const index = [];
  for (let r = 0; r < rows - 1; r++) { const a = r * 2; index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, roadMat);
}

const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3(), tmpP = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const tmpC = new THREE.Color();

function placements(k, count, minU, maxU, salt) {
  const rnd = rng(k * 104729 + salt);
  const out = [];
  for (let n = 0; n < count; n++) {
    const s = k * CHUNK + rnd() * CHUNK;
    const side = rnd() < 0.5 ? -1 : 1;
    const u = side * (minU + Math.pow(rnd(), 1.7) * (maxU - minU));
    const p = route.at(s);
    const wx = p.x + p.nx * u, wz = p.z + p.nz * u;
    const h = terrainHeight(route, s, u, wx, wz, 1);
    if (h - p.e > 125) continue; // tree line
    if (style.acceptTree && !style.acceptTree(wx, wz, u, rnd())) continue;
    out.push({ x: wx, y: h - 0.2, z: wz, u, rot: rnd() * Math.PI * 2, scale: 0.7 + rnd() * 0.7, pick: rnd() });
  }
  return out;
}

function instanced(geo, mat, list, tint, grow = 1) {
  const mesh = new THREE.InstancedMesh(geo, mat, list.length);
  list.forEach((p, i) => {
    tmpQ.setFromAxisAngle(UP, p.rot);
    tmpS.setScalar(p.scale * grow);
    tmpP.set(p.x, p.y - (grow > 1 ? 0.15 : 0), p.z);
    mesh.setMatrixAt(i, tmpM.compose(tmpP, tmpQ, tmpS));
    if (tint) mesh.setColorAt(i, tmpC.set(tint[Math.floor(p.pick * tint.length)]));
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.frustumCulled = false; // bounding sphere of the base geometry would cull wrongly
  return mesh;
}

function farFromRoad(t) { return Math.abs(t.u) > (style.nearTreeU || 40); }

function buildChunk(k) {
  const group = new THREE.Group();
  group.add(buildTerrain(k));
  group.add(buildRoad(k));
  let trees = placements(k, style.treeCandidates || style.treesPerChunk, 6.5, 400, 1);
  if (style.impostors) {
    const far = trees.filter(farFromRoad);
    trees = trees.filter((t) => !farFromRoad(t));
    if (far.length) group.add(impostorMesh(atlas, far));
  }
  const rocks = style.rocksPerChunk ? placements(k, style.rocksPerChunk, 5, 200, 2) : [];
  for (const item of scenery) {
    const list = item.kind === 'rock' ? rocks : trees;
    if (!list.length) continue;
    group.add(instanced(item.geo, item.mat, list, item.tint));
    if (style.outlines && item.outline) group.add(instanced(item.geo, outlineMat, list, null, 1.07));
  }
  scene.add(group);
  chunks.set(k, group);
}

function disposeChunk(k) {
  const group = chunks.get(k);
  group.traverse((o) => {
    if (o.isInstancedMesh) o.dispose();
    else if (o.geometry && !scenery.some((it) => it.geo === o.geometry)) o.geometry.dispose();
  });
  scene.remove(group);
  chunks.delete(k);
}

function updateChunks(s, budget) {
  const first = Math.floor((s - BEHIND) / CHUNK), last = Math.floor((s + AHEAD) / CHUNK);
  for (const k of [...chunks.keys()]) if (k < first || k > last) disposeChunk(k);
  for (let k = first; k <= last && budget > 0; k++) {
    if (!chunks.has(k) && k >= 0) { buildChunk(k); budget--; }
  }
}

// --- Sky dressing that follows the camera ------------------------------------
const follow = new THREE.Group();
scene.add(follow);

(function backdrop() {
  const b = style.backdrop;
  if (!b) return;
  const rnd = rng(99);
  const fogColor = scene.fog ? scene.fog.color : new THREE.Color(0x000000);
  const base = new THREE.Color(b.color).lerp(fogColor, 0.35);
  const mat = b.wire
    ? new THREE.MeshBasicMaterial({ color: 0x0a0414, fog: false })
    : new THREE.MeshLambertMaterial({ color: base, flatShading: true, fog: false });
  const snowMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(0xffffff).lerp(fogColor, 0.25), flatShading: true, fog: false });
  const edgeMat = b.wire ? new THREE.LineBasicMaterial({ color: b.wire, fog: false }) : null;
  for (let i = 0; i < 44; i++) {
    const a = rnd() * Math.PI * 2, r = 2700 + rnd() * 700;
    const height = 260 + rnd() * 520, radius = 320 + rnd() * 460;
    const geo = new THREE.ConeGeometry(radius, height, 5 + Math.floor(rnd() * 3), 1);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(Math.cos(a) * r, height / 2 - 60, Math.sin(a) * r);
    m.rotation.y = rnd() * Math.PI;
    follow.add(m);
    if (edgeMat) {
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat);
      e.position.copy(m.position); e.rotation.copy(m.rotation);
      follow.add(e);
    } else if (b.snow && height > 480) {
      const cap = new THREE.Mesh(new THREE.ConeGeometry(radius * 0.28, height * 0.28, geo.parameters.radialSegments, 1), snowMat);
      cap.position.set(m.position.x, height - 60 - height * 0.14 + 1, m.position.z);
      cap.rotation.y = m.rotation.y;
      follow.add(cap);
    }
  }
})();

if (style.panorama) {
  const pano = style.panorama;
  const geo = new THREE.SphereGeometry(3900, 64, 24, 0, Math.PI * 2, 0, Math.PI * pano.band);
  geo.scale(-1, 1, 1); // seen from inside, unmirrored
  const tex = new THREE.TextureLoader().load(pano.url);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  const sky = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, fog: false, depthWrite: false, side: THREE.FrontSide }));
  sky.rotation.y = 2 * Math.PI * pano.uAhead;
  sky.renderOrder = -1;
  follow.add(sky);
}

if (style.stars) {
  const rnd = rng(5), n = 1400, p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2, el = Math.asin(0.08 + rnd() * 0.92);
    p[i * 3] = Math.cos(a) * Math.cos(el) * 3800; p[i * 3 + 1] = Math.sin(el) * 3800; p[i * 3 + 2] = Math.sin(a) * Math.cos(el) * 3800;
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  follow.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, fog: false })));
}

if (style.clouds) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  for (const [x, y, r] of [[40, 74, 30], [70, 60, 38], [96, 76, 26], [62, 84, 28]]) {
    const grad = g.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.7, 'rgba(255,255,255,0.9)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, fog: false, depthWrite: false });
  const rnd = rng(31);
  for (let i = 0; i < 26; i++) {
    const sp = new THREE.Sprite(mat), a = rnd() * Math.PI * 2, r = 700 + rnd() * 2200;
    sp.position.set(Math.cos(a) * r, 260 + rnd() * 260, Math.sin(a) * r);
    sp.scale.set(420 + rnd() * 300, 220 + rnd() * 120, 1);
    follow.add(sp);
  }
}

let synthSun = null;
if (style.synthSun) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#ffe45c'); grad.addColorStop(0.55, '#ff6ac1'); grad.addColorStop(1, '#a12cff');
  g.fillStyle = grad; g.beginPath(); g.arc(128, 128, 124, 0, Math.PI * 2); g.fill();
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 7; i++) { const y = 140 + i * 16; g.fillRect(0, y, 256, 3 + i * 1.4); }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  synthSun = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, fog: false, depthWrite: false }));
  synthSun.scale.set(900, 900, 1);
  scene.add(synthSun);
}

// --- Ride simulation and camera -------------------------------------------------
const ride = { s: 40, v: 8, t: 0, climb: 0, lastE: route.elevation(40) };
const look = new THREE.Vector3();

function simulate(dt) {
  ride.t += dt;
  const grade = route.grade(ride.s);
  const target = (7.6 + 1.4 * Math.sin(ride.t / 23)) * Math.max(0.45, 1 - grade * 4.5);
  ride.v += (target - ride.v) * Math.min(1, dt * 0.6);
  ride.s += ride.v * dt;
  const e = route.elevation(ride.s);
  if (e > ride.lastE) ride.climb += e - ride.lastE;
  ride.lastE = e;

  const p = route.at(ride.s);
  const bob = Math.sin(ride.t * 9.5) * 0.015;
  camera.position.set(p.x - p.nx * LANE, p.e + EYE + bob, p.z - p.nz * LANE);
  const q = route.at(ride.s + 24);
  look.set(q.x - q.nx * LANE, q.e + EYE - 0.35, q.z - q.nz * LANE);
  camera.lookAt(look);
  follow.position.set(camera.position.x, style.panorama ? camera.position.y : 0, camera.position.z);
  if (synthSun) {
    const f = route.at(ride.s + 3000);
    const dx = f.x - p.x, dz = f.z - p.z, len = Math.hypot(dx, dz) || 1;
    synthSun.position.set(p.x + dx / len * 3400, p.e + 330, p.z + dz / len * 3400);
  }
}

// --- HUD ------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
$('styleName').textContent = style.name;
$('speedUnit').textContent = metric ? 'km/h' : 'mph';
$('distUnit').textContent = metric ? 'Km' : 'Miles';
if (metric) $('climb').nextElementSibling.textContent = 'Climb m';
if (params.get('stats') === '0') $('perf').classList.add('hidden');

const profile = $('profile');
const pctx = profile.getContext('2d');
function drawProfile() {
  const w = profile.clientWidth * basePixelRatio, h = profile.clientHeight * basePixelRatio;
  if (profile.width !== w) { profile.width = w; profile.height = h; }
  const from = ride.s - 300, span = 3300, n = 120;
  const ys = [];
  for (let i = 0; i <= n; i++) ys.push(route.elevation(from + span * i / n));
  const lo = Math.min(...ys) - 5, hi = Math.max(...ys) + 5;
  const pad = h * 0.12;
  const X = (i) => i / n * w, Y = (v) => h - pad - (v - lo) / (hi - lo) * (h - pad * 2);
  pctx.clearRect(0, 0, w, h);
  const grad = pctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(255,190,90,0.85)'); grad.addColorStop(1, 'rgba(255,190,90,0.05)');
  pctx.beginPath(); pctx.moveTo(0, h);
  ys.forEach((v, i) => pctx.lineTo(X(i), Y(v)));
  pctx.lineTo(w, h); pctx.closePath(); pctx.fillStyle = grad; pctx.fill();
  pctx.beginPath(); ys.forEach((v, i) => (i ? pctx.lineTo(X(i), Y(v)) : pctx.moveTo(X(i), Y(v))));
  pctx.strokeStyle = '#ffd79a'; pctx.lineWidth = 2 * basePixelRatio; pctx.stroke();
  const me = 300 / span * n;
  pctx.fillStyle = '#fff'; pctx.beginPath(); pctx.arc(X(me), Y(route.elevation(ride.s)), 5 * basePixelRatio, 0, Math.PI * 2); pctx.fill();
}

function drawRideHud() {
  const g = route.grade(ride.s) * 100;
  $('speed').textContent = (ride.v * (metric ? 3.6 : 2.23694)).toFixed(0);
  const ge = $('grade');
  ge.textContent = `${g >= 0 ? '+' : ''}${g.toFixed(1)}%`;
  ge.className = `small ${g > 1 ? 'up' : g < -1 ? 'down' : ''}`;
  $('dist').textContent = (ride.s / (metric ? 1000 : 1609.344)).toFixed(2);
  $('climb').textContent = Math.round(ride.climb * (metric ? 1 : 3.28084));
}

// --- Performance tracking, dynamic resolution, benchmark -----------------------
const frameMs = [];
let lastFrame = 0, perfTimer = 0, scaleTimer = 0, frames = 0, fpsNow = 0;
const MIN_SCALE = 0.5;
const MAX_SCALE = style.maxScale || 1;

function percentile(list, p) {
  const a = [...list].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(a.length * p))] || 0;
}

function adaptResolution(dt) {
  if (fixedScale) return;
  scaleTimer += dt;
  if (scaleTimer < 1 || frameMs.length < 30) return;
  const recent = frameMs.slice(-30);
  const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
  const budget = 1000 / fpsCap;
  let next = renderScale;
  if (avg > budget * 1.12) next = Math.max(MIN_SCALE, renderScale - 0.08);
  else if (avg < budget * 1.03 && scaleTimer > 4) next = Math.min(MAX_SCALE, renderScale + 0.04);
  else return;
  scaleTimer = 0;
  if (next !== renderScale) { renderScale = next; applySize(); }
}

function heapMb() {
  return performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null;
}

function drawPerf() {
  const info = renderer.info;
  const w = Math.round(window.innerWidth * basePixelRatio * renderScale);
  const h = Math.round(window.innerHeight * basePixelRatio * renderScale);
  const last = frameMs.slice(-120);
  const heap = heapMb();
  $('perf').textContent =
    `FPS ${fpsNow.toFixed(0).padStart(3)}   cap ${fpsCap}\n` +
    `frame ${(last.reduce((a, b) => a + b, 0) / (last.length || 1)).toFixed(1)} ms  p95 ${percentile(last, 0.95).toFixed(1)}\n` +
    `render ${w}x${h} (${Math.round(renderScale * 100)}%)\n` +
    `draws ${info.render.calls}  tris ${(info.render.triangles / 1000).toFixed(0)}k\n` +
    `chunks ${chunks.size}  geo ${info.memory.geometries}  tex ${info.memory.textures}\n` +
    (heap != null ? `JS heap ${heap.toFixed(0)} MB\n` : '') +
    gpuName.replace(/^ANGLE \(|\)$/g, '').slice(0, 34);
}

const bench = { phase: benchSeconds ? 'warmup' : 'off', t: 0, ms: [], minScale: 1 };
function benchStep(dt, ms) {
  if (bench.phase === 'off' || bench.phase === 'done') return;
  bench.t += dt;
  const box = $('bench');
  if (bench.phase === 'warmup') {
    box.style.display = 'block';
    box.textContent = `Benchmark: ${style.name}\nwarming up ${Math.max(0, 6 - bench.t).toFixed(0)} s`;
    if (bench.t >= 6) { bench.phase = 'run'; bench.t = 0; box.style.display = 'none'; }
    return;
  }
  bench.ms.push(ms);
  bench.minScale = Math.min(bench.minScale, renderScale);
  if (bench.t < benchSeconds) return;
  bench.phase = 'done';
  const total = bench.ms.reduce((a, b) => a + b, 0);
  const result = {
    style: style.id,
    cap: fpsCap,
    seconds: +(total / 1000).toFixed(1),
    fpsAvg: +(bench.ms.length / (total / 1000)).toFixed(1),
    p50ms: +percentile(bench.ms, 0.5).toFixed(1),
    p95ms: +percentile(bench.ms, 0.95).toFixed(1),
    p99ms: +percentile(bench.ms, 0.99).toFixed(1),
    over33ms: bench.ms.filter((m) => m > 34).length,
    over50ms: bench.ms.filter((m) => m > 50).length,
    scaleEnd: +renderScale.toFixed(2),
    scaleMin: +bench.minScale.toFixed(2),
    render: `${Math.round(window.innerWidth * basePixelRatio * renderScale)}x${Math.round(window.innerHeight * basePixelRatio * renderScale)}`,
    draws: renderer.info.render.calls,
    trisK: Math.round(renderer.info.render.triangles / 1000),
    heapMb: heapMb() != null ? Math.round(heapMb()) : null,
    gpu: gpuName,
  };
  console.log('LLBENCH ' + JSON.stringify(result));
  const runs = params.get('runs');
  if (runs) {
    const all = JSON.parse(sessionStorage.getItem('llbench') || '[]');
    all.push(result);
    sessionStorage.setItem('llbench', JSON.stringify(all));
    const list = runs.split(',');
    const ri = Number(params.get('ri') || 0) + 1;
    if (ri < list.length) {
      const [st, sc, fp] = list[ri].split(':');
      params.set('style', st); params.set('scale', sc); params.set('fps', fp); params.set('ri', ri);
      location.search = params.toString();
      return;
    }
    console.log('LLBENCH_RUNS ' + JSON.stringify(all));
    box.textContent = 'Benchmark runs\n\n' + all.map((r) =>
      `${r.style.padEnd(8)} ${r.render.padStart(9)} cap ${r.cap}  ${String(r.fpsAvg).padStart(5)} fps  ` +
      `p95 ${String(r.p95ms).padStart(5)} ms  >33ms ${String(r.over33ms).padStart(3)}`).join('\n');
    sessionStorage.removeItem('llbench');
    box.style.display = 'block';
    return;
  }
  if (suite) {
    const all = JSON.parse(sessionStorage.getItem('llbench') || '[]');
    all.push(result);
    sessionStorage.setItem('llbench', JSON.stringify(all));
    const idx = STYLES.findIndex((s) => s.id === style.id);
    if (idx < STYLES.length - 1) {
      params.set('style', STYLES[idx + 1].id);
      location.search = params.toString();
      return;
    }
    console.log('LLBENCH_SUITE ' + JSON.stringify(all));
    box.textContent = 'Benchmark suite\n\n' + all.map((r) =>
      `${r.style.padEnd(8)} ${String(r.fpsAvg).padStart(5)} fps  p95 ${String(r.p95ms).padStart(5)} ms  ` +
      `>33ms ${String(r.over33ms).padStart(3)}  scale ${r.scaleMin}-${r.scaleEnd}`).join('\n');
    sessionStorage.removeItem('llbench');
  } else {
    box.textContent = `Benchmark: ${style.name}\n\n` + Object.entries(result).map(([k, v]) => `${k.padEnd(9)} ${v}`).join('\n');
  }
  box.style.display = 'block';
}

// --- Input: D-pad on the TV remote, arrow keys on a desktop ---------------------
window.addEventListener('keydown', (e) => {
  const idx = STYLES.findIndex((s) => s.id === style.id);
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    const next = STYLES[(idx + (e.key === 'ArrowRight' ? 1 : STYLES.length - 1)) % STYLES.length];
    params.set('style', next.id); params.delete('bench'); params.delete('suite');
    location.search = params.toString();
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    fpsCap = fpsCap === 60 ? 30 : 60;
  } else if (e.key === 'Enter' || e.key === ' ') {
    $('perf').classList.toggle('hidden');
    $('bench').style.display = 'none';
  }
});

// --- Main loop --------------------------------------------------------------------
updateChunks(ride.s, Infinity);
simulate(0);
drawProfile();
let profileTimer = 0, hudTimer = 0, skipAcc = 0;

function frame(now) {
  requestAnimationFrame(frame);
  if (!lastFrame) { lastFrame = now; return; }
  let ms = now - lastFrame;
  if (fpsCap === 30) {
    skipAcc += ms; lastFrame = now;
    if (skipAcc < 1000 / 30 - 4) return;
    ms = skipAcc; skipAcc = 0;
  } else {
    lastFrame = now;
  }
  const dt = Math.min(0.1, ms / 1000);
  frameMs.push(ms); if (frameMs.length > 600) frameMs.shift();
  frames++;

  simulate(dt);
  updateChunks(ride.s, 1);
  renderer.render(scene, camera);

  adaptResolution(dt);
  benchStep(dt, ms);
  perfTimer += dt; hudTimer += dt; profileTimer += dt;
  if (perfTimer >= 0.5) { fpsNow = frames / perfTimer; frames = 0; perfTimer = 0; drawPerf(); }
  if (hudTimer >= 0.25) { hudTimer = 0; drawRideHud(); }
  if (profileTimer >= 0.5) { profileTimer = 0; drawProfile(); }
}
requestAnimationFrame(frame);
window.LLWorld = { renderer, scene, camera, route, ride };
