// SPDX-License-Identifier: GPL-3.0-or-later
// Test page for the real-trail renderer: ?trail=moab-128[&s=metres][&scale=0.67][&fps=30][&bench=25]
import * as THREE from './vendor/three/three.module.js';
import { loadTrail, TRAIL_STYLE } from './trail.js';

const params = new URLSearchParams(location.search);
const trailId = params.get('trail') || 'moab-128';
let fpsCap = Number(params.get('fps')) === 30 ? 30 : 60;
const benchSeconds = Number(params.get('bench')) || 0;
const fixedScale = Number(params.get('scale')) || 0.67;
const LANE = 1.9, EYE = 1.65;

const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
function applySize() {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2) * fixedScale);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, 16 / 9, 1, 60000);
applySize();
addEventListener('resize', applySize);
TRAIL_STYLE.setup(scene, renderer);
const gl = renderer.getContext();
const dbg = gl.getExtension('WEBGL_debug_renderer_info');
const gpuName = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown GPU';

const $ = (id) => document.getElementById(id);
const trail = await loadTrail(trailId, scene, renderer);
const route = trail.route;
$('styleName').textContent = trail.meta.name;

// Ride: constant rider power through simple road physics, so the grade matters.
const ride = { s: Number(params.get('s')) || 30, v: 7, climb: 0, lastE: 0, power: 190 };
ride.lastE = route.elevation(ride.s);
function simulate(dt) {
  const m = 90, g = 9.81, crr = 0.0045, cda = 0.36, rho = 1.03;
  const gr = route.grade(ride.s);
  const f = ride.power / Math.max(ride.v, 2) - m * g * (gr + crr) - 0.5 * rho * cda * ride.v * ride.v;
  ride.v = Math.min(18, Math.max(1.5, ride.v + (f / m) * dt));
  ride.s += ride.v * dt;
  if (ride.s > route.length - 60) ride.s = 30;
  const e = route.elevation(ride.s);
  if (e > ride.lastE) ride.climb += e - ride.lastE;
  ride.lastE = e;
}
const look = new THREE.Vector3();
function placeCamera() {
  const p = route.at(ride.s), q = route.at(ride.s + 25);
  camera.position.set(p.x - p.nx * LANE, p.e + EYE, p.z - p.nz * LANE);
  look.set(q.x - q.nx * LANE, q.e + EYE - 0.6, q.z - q.nz * LANE);
  camera.lookAt(look);
}

// HUD
const profile = $('profile'), pctx = profile.getContext('2d');
let profMin = Infinity, profMax = -Infinity;
for (let i = 0; i < route.n; i++) { profMin = Math.min(profMin, route.e[i]); profMax = Math.max(profMax, route.e[i]); }
if (profMax - profMin < 60) { const c = (profMax + profMin) / 2; profMin = c - 30; profMax = c + 30; }
function drawProfile() {
  const w = profile.width = profile.clientWidth, h = profile.height = profile.clientHeight;
  pctx.clearRect(0, 0, w, h);
  const y = (e) => h - 8 - (e - profMin) / (profMax - profMin) * (h - 20);
  pctx.beginPath(); pctx.moveTo(0, h);
  for (let i = 0; i <= w; i++) pctx.lineTo(i, y(route.elevation(i / w * route.length)));
  pctx.lineTo(w, h); pctx.closePath();
  pctx.fillStyle = 'rgba(255,170,60,0.45)'; pctx.fill();
  const x = ride.s / route.length * w;
  pctx.fillStyle = '#fff'; pctx.beginPath(); pctx.arc(x, y(route.elevation(ride.s)), 6, 0, 7); pctx.fill();
}
function drawRideHud() {
  $('speed').textContent = Math.round(ride.v * 2.23694);
  const gr = route.grade(ride.s) * 100;
  $('grade').textContent = (gr >= 0 ? '+' : '') + gr.toFixed(1) + '%';
  $('grade').className = 'small ' + (gr > 1 ? 'up' : gr < -1 ? 'down' : '');
  $('dist').textContent = (ride.s / 1609.34).toFixed(2);
  $('climb').textContent = Math.round(ride.climb * 3.28084);
}

// Perf + bench
const frameMs = [];
let showStats = params.get('stats') !== '0';
const percentile = (l, p) => { const s = [...l].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))] || 0; };
function drawPerf(fps) {
  const info = renderer.info.render, st = trail.stats();
  $('perf').classList.toggle('hidden', !showStats);
  const avg = frameMs.reduce((a, b) => a + b, 0) / (frameMs.length || 1);
  $('perf').textContent = `FPS ${fps}  cap ${fpsCap}\nframe ${avg.toFixed(1)} ms  p95 ${percentile(frameMs, 0.95).toFixed(1)}\n` +
    `render ${renderer.domElement.width}x${renderer.domElement.height}\ndraws ${info.calls}  tris ${Math.round(info.triangles / 1000)}k\n` +
    `tiles near ${st.nearTiles} far ${st.farTiles}\ntex ${renderer.info.memory.textures}  geo ${renderer.info.memory.geometries}\n${gpuName}`;
}
const bench = { t: -5, ms: [] };
function benchStep(dt, ms) {
  if (!benchSeconds || bench.done) return;
  bench.t += dt;
  if (bench.t < 0) return;
  bench.ms.push(ms);
  if (bench.t < benchSeconds) return;
  bench.done = true;
  const n = bench.ms.length, sum = bench.ms.reduce((a, b) => a + b, 0);
  const res = { trail: trailId, render: `${renderer.domElement.width}x${renderer.domElement.height}`, cap: fpsCap,
    fps: +(n / (sum / 1000)).toFixed(1), p95: +percentile(bench.ms, 0.95).toFixed(1), over33: bench.ms.filter((m) => m > 34).length };
  console.log('LLBENCH ' + JSON.stringify(res));
  $('bench').textContent = `Trail benchmark\n\n${res.render}  cap ${res.cap}\n${res.fps} fps  p95 ${res.p95} ms  >33ms ${res.over33}`;
  $('bench').style.display = 'block';
}

addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight') { ride.s = Math.min(route.length - 100, ride.s + 1000); trail.update(camera, 0, true); }
  else if (e.key === 'ArrowLeft') { ride.s = Math.max(30, ride.s - 1000); trail.update(camera, 0, true); }
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') fpsCap = fpsCap === 60 ? 30 : 60;
  else if (e.key === 'Enter') showStats = !showStats;
});

placeCamera();
trail.update(camera, 0, true);
let last = performance.now(), skip = 0, perfT = 0, hudT = 0, frames = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const raw = now - last;
  if (fpsCap === 30) { skip += raw; last = now; if (skip < 30) return; }
  const ms = fpsCap === 30 ? skip : raw;
  skip = 0; last = now;
  const dt = Math.min(0.1, ms / 1000);
  simulate(dt);
  placeCamera();
  trail.update(camera, dt);
  renderer.render(scene, camera);
  frames++;
  frameMs.push(ms); if (frameMs.length > 120) frameMs.shift();
  benchStep(dt, ms);
  perfT += dt; hudT += dt;
  if (hudT > 0.25) { hudT = 0; drawRideHud(); }
  if (perfT > 1) { drawPerf(Math.round(frames / perfT)); drawProfile(); perfT = 0; frames = 0; }
}
requestAnimationFrame(frame);
