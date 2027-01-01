// SPDX-License-Identifier: GPL-3.0-or-later
// Ride page: ?trail=moab-128|endless[&s=metres][&scale=0.67][&fps=30][&bench=25][&link=1][&knob=k]
import * as THREE from './vendor/three/three.module.js';
import { loadTrail, TRAIL_STYLE } from './trail.js';

const params = new URLSearchParams(location.search);
const trailId = params.get('trail') || 'moab-128';
let fpsCap = Number(params.get('fps')) === 30 ? 30 : 60;
const benchSeconds = Number(params.get('bench')) || 0;
const fixedScale = Number(params.get('scale')) || 0.67;
// Adaptive resolution: the 3D view drops toward 75% when frames run long and
// climbs back when there's headroom. The HUD is HTML, so it stays sharp.
// Off with adapt=0 (benchmarks of a fixed size).
const adaptive = params.get('adapt') !== '0';
// Look: natural, an action-camera grade with a wider lens, or a retro CRT.
const LOOKS = [['natural', 'Natural'], ['cam', 'Action cam'], ['crt', 'Retro CRT']];
let lookId = params.get('look');
try { lookId = lookId || localStorage.getItem('look'); } catch { /* private mode */ }
if (!LOOKS.some(([id]) => id === lookId)) lookId = 'natural';
let renderScale = fixedScale;
const LANE = 1.9, EYE = 1.65;
const planId = params.get('plan');
// link=1: follow the workout on the watch, relayed by the phone app (PhoneLink.kt).
const linked = params.get('link') === '1';
// Ride plans by watch routine code, from plans/index.json (tools/make_ride_plans.py).
const PLAN_LIST = await (await fetch('plans/index.json')).json();
const PLAN_IDS = Object.fromEntries(PLAN_LIST.map((p) => [p.code, p.id]));
const F = { TIMER_MS: 2, TIMER_STATE: 3, HR: 4, CADENCE: 5, SPEED: 6, DISTANCE: 7, CALORIES: 8, SPORT: 23,
  STEP_ROUTINE: 26, STEP_INDEX: 27, STEP_HASH: 28, STEP_INTENSITY: 29,
  TARGET_TYPE: 30, TARGET_LO: 31, TARGET_HI: 32, DURATION_TYPE: 33, DURATION: 34 };
const TIMER_ON = 3;

const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
function applySize() {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2) * renderScale);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, 16 / 9, 1, 60000);
function applyLook() {
  document.body.classList.remove(...LOOKS.map(([id]) => 'look-' + id));
  document.body.classList.add('look-' + lookId);
  camera.fov = lookId === 'cam' ? 74 : 62;      // action cameras shoot wide
  camera.updateProjectionMatrix();
}
applyLook();
applySize();
addEventListener('resize', applySize);
TRAIL_STYLE.setup(scene, renderer);
const gl = renderer.getContext();
const dbg = gl.getExtension('WEBGL_debug_renderer_info');
const gpuName = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown GPU';

const $ = (id) => document.getElementById(id);
const endless = trailId === 'endless';
const endlessMod = endless ? await import('./endless.js') : null;
const trail = endless
  ? await endlessMod.loadEndless(scene, renderer, { s: Number(params.get('s')) || 30, noPlants: params.get('plants') === '0' })
  : await loadTrail(trailId, scene, renderer);
const route = trail.route;
$('styleName').textContent = trail.meta.name;
// Endless: the road's grade follows the rider's effort (endless.js Effort).
const effort = endless ? new endlessMod.Effort() : null;
if (effort && params.get('knob')) effort.remote = Number(params.get('knob'));
// The worlds the waiting screen can switch between with ◀ ▶.
const WORLDS = [['endless', 'Endless road'], ['big-sur', 'Big Sur Coast'], ['tahoe-east', 'Lake Tahoe East Shore'],
  ['red-rock', 'Red Rock Canyon'], ['sun-road', 'Going-to-the-Sun Road'], ['trail-ridge', 'Trail Ridge Road'],
  ['moab-128', 'Colorado River Road, Moab']];
// Heart rate zones from the watch's profile packet: [z1 low .. z5 low, max].
let zones = null;
try { zones = JSON.parse(localStorage.getItem('zones')); } catch { /* none yet */ }
const ZONE_VAR = ['#fff', 'var(--z1)', 'var(--z2)', 'var(--z3)', 'var(--z4)', 'var(--z5)'];
function zoneOf(hr) {
  if (!zones || hr == null || hr < zones[0]) return 0;
  for (let z = 1; z < 5; z++) if (hr < zones[z]) return z;
  return 5;
}
// The rider's knob calibration (Knob Ladder ride): steady HR ~ 95 + 10.5 k.
const hrForKnob = (k) => 95 + 10.5 * k;
const knobForHr = (hr) => Math.max(1, Math.min(12, Math.round((hr - 95) / 10.5)));

// Ride: rider power through simple road physics, so the grade matters. Until the
// phone link exists the power is simulated (from the knob in a plan).
const ride = { s: Number(params.get('s')) || 30, v: 7, climb: 0, lastE: 0, power: 190 };
ride.lastE = route.elevation(ride.s);
function steerEffort(dt) {
  if (!effort) return;
  const running = plan && session.state === 'running';
  effort.setPlanKnob(running ? currentStep().knob : null);
  const hr = linked ? watch.hr : null;
  const cad = linked ? (session.state === 'running' ? watch.cad : null) : 85;
  effort.update(dt, hr, cad);
  trail.setTargetGrade(effort.grade());
  trail.setRider(ride.s);
}
function simulate(dt) {
  steerEffort(dt);
  if (linked) return followRide(dt);
  if (plan && session.state !== 'running') return;
  if (plan) ride.power = 115 + 13 * currentStep().knob;
  if (effort) ride.power = 60 + 28 * Math.max(0, effort.k);
  const m = 90, g = 9.81, crr = 0.0045, cda = 0.36, rho = 1.03;
  const gr = route.grade(ride.s);
  const f = ride.power / Math.max(ride.v, 2) - m * g * (gr + crr) - 0.5 * rho * cda * ride.v * ride.v;
  ride.v = Math.min(18, Math.max(1.5, ride.v + (f / m) * dt));
  ride.s += ride.v * dt;
  if (!route.endless && ride.s > route.length - 60) ride.s = 30;
  const e = route.elevation(ride.s);
  if (e > ride.lastE) ride.climb += e - ride.lastE;
  ride.lastE = e;
}
const look = new THREE.Vector3();
function placeCamera() {
  const p = route.at(ride.s), q = route.at(ride.s + 25);
  camera.position.set(p.x - p.nx * LANE, p.e + EYE, p.z - p.nz * LANE);
  // Riders hold their heads nearer level than the road: pitch only partway with
  // it, so a climb visibly rises ahead instead of looking flat.
  look.set(q.x - q.nx * LANE, p.e + (q.e - p.e) * 0.5 + EYE - 0.6, q.z - q.nz * LANE);
  camera.lookAt(look);
}

// HUD
const profile = $('profile'), pctx = profile.getContext('2d');
let profMin = Infinity, profMax = -Infinity;
if (!route.endless) {
  for (let i = 0; i < route.n; i++) { profMin = Math.min(profMin, route.e[i]); profMax = Math.max(profMax, route.e[i]); }
  if (profMax - profMin < 60) { const c = (profMax + profMin) / 2; profMin = c - 30; profMax = c + 30; }
}
function drawProfile() {
  const w = profile.width = profile.clientWidth, h = profile.height = profile.clientHeight;
  pctx.clearRect(0, 0, w, h);
  // Endless: the last 2 km and the 1 km planned ahead, which reshapes with effort.
  const from = route.endless ? Math.max(0, ride.s - 2000) : 0, span = route.endless ? 3000 : route.length;
  if (route.endless) {
    profMin = Infinity; profMax = -Infinity;
    for (let i = 0; i <= 60; i++) { const e = route.elevation(from + i / 60 * span); profMin = Math.min(profMin, e); profMax = Math.max(profMax, e); }
    if (profMax - profMin < 40) { const c = (profMax + profMin) / 2; profMin = c - 20; profMax = c + 20; }
  }
  const y = (e) => h - 8 - (e - profMin) / (profMax - profMin) * (h - 20);
  pctx.beginPath(); pctx.moveTo(0, h);
  for (let i = 0; i <= w; i++) pctx.lineTo(i, y(route.elevation(from + i / w * span)));
  pctx.lineTo(w, h); pctx.closePath();
  pctx.fillStyle = 'rgba(255,170,60,0.45)'; pctx.fill();
  const x = (ride.s - from) / span * w;
  pctx.fillStyle = '#fff'; pctx.beginPath(); pctx.arc(x, y(route.elevation(ride.s)), 6, 0, 7); pctx.fill();
}
let flashTimer = 0;
function flash(text) {
  const b = $('bench');
  b.textContent = text; b.style.display = 'block';
  clearTimeout(flashTimer); flashTimer = setTimeout(() => { b.style.display = 'none'; }, 1500);
}
function drawRideHud() {
  if (linked) {
    $('hr').textContent = watch.hr ?? '--';
    const z = zoneOf(watch.hr);
    $('hr').style.color = ZONE_VAR[z];
    [...$('zbar').children].forEach((el, j) => {
      el.style.background = j + 1 <= z ? ZONE_VAR[j + 1] : '';
      el.style.opacity = j + 1 === z ? 1 : 0.55;
    });
    $('hrCap').textContent = z ? `Zone ${z}` : 'Heart rate';
    $('cad').textContent = watch.cad ?? '--';
    const cr = plan ? plan.cadence : null;
    $('cad').className = 'small' + (cr && watch.cad != null && session.state === 'running' ? (watch.cad >= cr[0] - 3 && watch.cad <= cr[1] + 3 ? ' on' : ' off') : '');
    $('timeBox').classList.remove('hidden');
    $('time').textContent = mmss(watch.timer);
    drawWatchWorkout();
    if (watch.link === 'connected' && performance.now() - watch.last > 10000) { watch.link = 'searching'; drawLink(); }
  }
  $('speed').textContent = Math.round(ride.v * 2.23694);
  const gr = route.grade(ride.s) * 100;
  $('grade').textContent = (gr >= 0 ? '+' : '') + gr.toFixed(1) + '%';
  $('grade').className = 'small ' + (gr > 1 ? 'up' : gr < -1 ? 'down' : '');
  $('dist').textContent = (ride.s / 1609.34).toFixed(2);
  $('climb').textContent = Math.round(ride.climb * 3.28084);
  if (effort) {
    $('effort').classList.remove('hidden');
    const k = effort.knob;
    $('effK').textContent = k != null ? `k${k}` : `\u2248k${Math.max(0, Math.round(effort.k))}`;
    $('effK').style.color = ZONE_VAR[zoneOf(hrForKnob(k ?? effort.k))];
    $('effSrc').textContent = `from ${effort.source} \u00b7 \u25b2\u25bc when you turn the knob`;
    const tg = effort.grade() * 100;
    $('effG').textContent = `road heading to ${tg >= 0 ? '+' : ''}${tg.toFixed(1)}%`;
  }
}

// Perf + bench
const frameMs = [];
let showStats = params.get('stats') !== '0';
const percentile = (l, p) => { const s = [...l].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))] || 0; };
const adapt = { t: 0, frames: 0, good: 0 };
function adaptScale(dt) {
  if (!adaptive) return;
  adapt.t += dt; adapt.frames++;
  if (adapt.t < 3) return;
  const fps = adapt.frames / adapt.t;
  adapt.t = 0; adapt.frames = 0;
  const target = fpsCap - 2;
  let next = renderScale;
  if (fps < target && renderScale > fixedScale * 0.75) { next = Math.max(fixedScale * 0.75, renderScale - 0.06); adapt.good = 0; }
  else if (fps > fpsCap - 0.6 && renderScale < fixedScale && ++adapt.good >= 4) { next = Math.min(fixedScale, renderScale + 0.03); adapt.good = 0; }
  if (next !== renderScale) { renderScale = next; applySize(); }
}
function drawPerf(fps) {
  const info = renderer.info.render, st = trail.stats();
  $('perf').classList.toggle('hidden', !showStats);
  const avg = frameMs.reduce((a, b) => a + b, 0) / (frameMs.length || 1);
  $('perf').textContent = `FPS ${fps}  cap ${fpsCap}\nframe ${avg.toFixed(1)} ms  p95 ${percentile(frameMs, 0.95).toFixed(1)}\n` +
    `render ${renderer.domElement.width}x${renderer.domElement.height}\ndraws ${info.calls}  tris ${Math.round(info.triangles / 1000)}k\n` +
    `tiles near ${st.nearTiles} far ${st.farTiles}  plants ${st.plants}\ntex ${renderer.info.memory.textures}  geo ${renderer.info.memory.geometries}\n${gpuName}`;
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

// Session: a ride plan (plans/<id>.json, made by tools/make_ride_plans.py)
// running on the same clock as the matching watch workout.
let plan = planId ? await (await fetch(`plans/${planId}.json`)).json() : null;
const session = { state: plan || linked ? 'waiting' : 'off', t: 0, chimed: -1 };
// Chimes are off by default: the phone speaks the cues into the rider's earbuds.
let sound = params.get('sound') === '1';
let audio = null;
function chime(freqs) {
  if (!sound) return;
  try {
    audio = audio || new AudioContext();
    audio.resume();
    freqs.forEach((f, i) => {
      const o = audio.createOscillator(), g = audio.createGain(), t0 = audio.currentTime + i * 0.18;
      o.frequency.value = f; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.35, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.5);
      o.connect(g).connect(audio.destination); o.start(t0); o.stop(t0 + 0.55);
    });
  } catch { /* no audio */ }
}
// A step's length is seconds, or metres for route plans (by: 'distance'),
// whose steps the watch ends by distance. left is in the same unit.
const byDist = () => plan && plan.by === 'distance';
const stepLen = (st) => (byDist() ? st.meters : st.seconds);
function stepAt(t) {
  const now = byDist() ? (linked ? watch.dist : ride.s - 30) : t;
  if (linked && plan) {
    if (watch.step < 0) return { i: 0, left: stepLen(plan.steps[0]) };
    if (watch.step >= plan.steps.length) return { i: plan.steps.length, left: 0 };
    const start = byDist() ? watch.stepDist : watch.stepStart;
    return { i: watch.step, left: Math.max(0, stepLen(plan.steps[watch.step]) - (now - start)) };
  }
  let acc = 0;
  for (let i = 0; i < plan.steps.length; i++) {
    acc += stepLen(plan.steps[i]);
    if (now < acc) return { i, left: acc - now };
  }
  return { i: plan.steps.length, left: 0 };
}
// Seconds until the step ends, for the 10-second warning.
const secondsLeft = (left) => (byDist() ? left / Math.max(3, linked ? watch.speed : ride.v) : left);
const leftText = (left) => (byDist() ? `${(left / 1609.34).toFixed(2)} mi \u00b7 ${mmss(secondsLeft(left))}` : mmss(left));
function currentStep() { return plan.steps[Math.min(plan.steps.length - 1, stepAt(session.t).i)]; }
const turns = (k) => { const w = Math.floor(k / 4), q = ['', '¼', '½', '¾'][k % 4]; return k ? `${w || ''}${q} turn${k > 4 ? 's' : ''} from off` : 'fully off'; };
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function showPlan() {
  $('knob').classList.remove('hidden');
  $('styleName').textContent = `${plan.name} · ${trail.meta.name}`;
  if (!linked) document.querySelector('#style span').textContent = 'OK start/pause · ◀ ▶ nudge 5 s to match the watch';
  if (!linked) showStats = params.get('stats') === '1';
  $('kPips').innerHTML = Array.from({ length: 18 }, (_, i) => `<i class="${i % 4 === 3 ? 'q' : ''}"></i>`).join('');
}
if (plan) showPlan();

// --- Phone link -------------------------------------------------------------
const watch = { link: 'searching', name: '', last: 0, p: null, timer: 0, state: 0, started: false,
  step: -1, stepStart: 0, stepDist: 0, dist: 0, speed: 0, hr: null, cad: null, cal: 0, wk: null };
const valid = (v) => (v == null || v < 0 ? null : v);
async function onPacket(p) {
  if (p[0] === 200) {                           // profile packet: heart rate zones
    const z = p.slice(9).filter((v) => v > 0);
    if (z.length === 6) { zones = z; try { localStorage.setItem('zones', JSON.stringify(z)); } catch { /* fine */ } }
    return;
  }
  watch.p = p;
  watch.cal = valid(p[F.CALORIES]) || 0;
  watch.timer = p[F.TIMER_MS] / 1000;
  watch.state = p[F.TIMER_STATE];
  watch.speed = (valid(p[F.SPEED]) || 0) / 100;
  watch.dist = valid(p[F.DISTANCE]) || 0;
  watch.hr = valid(p[F.HR]);
  watch.cad = valid(p[F.CADENCE]);
  const code = p[F.STEP_ROUTINE], idx = p[F.STEP_INDEX];
  if (!plan && PLAN_IDS[code]) {
    const next = await (await fetch(`plans/${PLAN_IDS[code]}.json`)).json();
    // A route workout belongs to its trail: go there. Time plans ride anywhere.
    if (next.by === 'distance' && next.trail !== trailId) {
      params.set('trail', next.trail); params.set('plan', next.id);
      location.replace('trail.html?' + params.toString());
      return;
    }
    plan = next;
    showPlan();
  }
  if (plan && code === plan.code && idx >= 0 && idx !== watch.step) {
    const before = plan.steps.slice(0, idx);
    const planned = before.reduce((a, s) => a + s.seconds, 0), plannedM = before.reduce((a, s) => a + (s.meters || 0), 0);
    watch.stepStart = watch.step < 0 ? Math.min(watch.timer, planned) : watch.timer;
    watch.stepDist = watch.step < 0 ? Math.min(watch.dist, plannedM) : watch.dist;
    watch.step = idx;
  }
  trackWatchWorkout(p, code);
  if (watch.state === TIMER_ON) {
    if (!watch.started) { watch.started = true; ride.climb = 0; }
    session.state = 'running';
    session.t = watch.timer;
  } else if (watch.started) {
    session.state = watch.state === 0 ? 'done' : 'paused';
  }
  $('hrBox').classList.remove('hidden');
  $('cadBox').classList.remove('hidden');
}
// Any other watch workout (the rider's own, from Garmin Connect): show its step
// target and what's left, and suggest a knob for heart rate zone targets.
const INTENSITY = ['Active', 'Rest', 'Warm up', 'Cool down', 'Recovery', 'Interval', 'Step'];
function trackWatchWorkout(p, code) {
  const g = (k) => (p[F[k]] == null ? -1 : p[F[k]]);
  if (plan && code === plan.code || g('STEP_INTENSITY') < 0 && g('STEP_HASH') < 0) { watch.wk = null; return; }
  const key = [g('STEP_HASH'), g('STEP_INTENSITY'), g('TARGET_TYPE'), g('TARGET_LO'), g('TARGET_HI'), g('DURATION_TYPE'), g('DURATION')].join();
  if (!watch.wk || watch.wk.key !== key) {
    watch.wk = { key, n: (watch.wk ? watch.wk.n : 0) + 1, timer: watch.timer, cal: watch.cal, dist: watch.dist,
      intensity: g('STEP_INTENSITY'), ttype: g('TARGET_TYPE'), lo: g('TARGET_LO'), hi: g('TARGET_HI'),
      dtype: g('DURATION_TYPE'), dval: g('DURATION') };
  }
}
function wkTarget(w) {
  const lo = Math.min(w.lo, w.hi), hi = Math.max(w.lo, w.hi);
  if (w.ttype === 1) {                          // heart rate: zone numbers, or bpm + 100
    if (hi >= 1 && hi <= 5) {
      const z = Math.max(1, lo);
      const mid = zones ? (zones[z - 1] + zones[hi]) / 2 : null;
      return { text: z === hi ? `Zone ${z}` : `Zones ${z}\u2013${hi}`, color: ZONE_VAR[hi], knob: mid ? knobForHr(mid) : null };
    }
    if (lo > 100) return { text: `${lo - 100}\u2013${hi - 100} bpm`, color: ZONE_VAR[zoneOf(hi - 100)], knob: knobForHr((lo + hi) / 2 - 100) };
    return { text: 'Heart rate', color: '#fff', knob: null };
  }
  if (w.ttype === 0 && hi > 0) {                // speed in mm/s; on this bike speed is cadence (5.7 m a turn)
    const mph = (v) => (v / 1000 * 2.23694).toFixed(0), rpm = (v) => Math.round(v / 1000 / 5.7 * 60);
    return { text: `${mph(lo)}\u2013${mph(hi)} mph`, color: '#fff', hint: `${rpm(lo)}\u2013${rpm(hi)} rpm` };
  }
  if (w.ttype === 3 && hi > 0) return { text: `${lo}\u2013${hi} rpm`, color: '#fff' };
  if (w.ttype === 4 && hi > 0) return { text: `${lo}\u2013${hi} W`, color: '#fff' };
  return { text: 'Open', color: '#fff' };
}
function wkLeft(w) {
  if (w.dtype === 0 && w.dval > 0) {            // time: seconds (or ms)
    const secs = w.dval > 36000 ? w.dval / 1000 : w.dval;
    return `${mmss(Math.max(0, secs - (watch.timer - w.timer)))} left`;
  }
  if (w.dtype === 4 && w.dval > 0) return `${Math.max(0, w.dval - (watch.cal - w.cal))} kcal left`;
  if (w.dtype === 1 && w.dval > 0) {
    const m = w.dval > 100000 ? w.dval / 100 : w.dval;
    return `${(Math.max(0, m - (watch.dist - w.dist)) / 1609.34).toFixed(2)} mi left`;
  }
  if (w.dtype === 2 || w.dtype === 3) return `until heart rate ${w.dtype === 2 ? 'below' : 'above'} ${w.dval > 100 ? w.dval - 100 : w.dval}`;
  return 'Lap for the next step';
}
function drawWatchWorkout() {
  const w = watch.wk, box = $('wk');
  box.classList.toggle('hidden', !w || session.state === 'waiting');
  if (!w) return;
  const t = wkTarget(w);
  $('wkStep').textContent = `Watch workout \u00b7 step ${w.n} \u00b7 ${INTENSITY[w.intensity] || 'Step'}`;
  $('wkTarget').textContent = t.text;
  $('wkTarget').style.color = t.color;
  const tip = t.knob != null ? `try <b>k${t.knob}</b> \u00b7 ` : t.hint ? `<b>${t.hint}</b> \u00b7 ` : '';
  $('wkSub').innerHTML = tip + wkLeft(w);
}
window.LLTV = {
  onMessage(text) {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    watch.last = performance.now();
    if (msg.t === 'link') { watch.link = msg.state; if (msg.name) watch.name = msg.name; }
    else if (msg.t === 'hello') { watch.link = 'connected'; watch.name = msg.name || watch.name; }
    else if (msg.t === 'pkt' && Array.isArray(msg.p)) { watch.link = 'connected'; onPacket(msg.p); }
    else if (msg.t === 'ping') watch.link = 'connected';
    drawLink();
  },
};
function drawLink() {
  if (!linked) return;
  const dot = $('linkDot');
  dot.classList.remove('hidden');
  const on = watch.link === 'connected';
  dot.classList.toggle('on', on);
  dot.textContent = on ? `Phone: ${watch.name || 'connected'}` : 'Looking for phone\u2026';
}
// Real speed from the bike sensor, with the route position eased toward the
// watch's distance so the two never drift apart.
function followRide(dt) {
  if (session.state === 'running') session.t += dt;
  const target = route.endless ? 30 + watch.dist : 30 + (watch.dist % (route.length - 120));
  ride.v += (watch.speed - ride.v) * Math.min(1, dt * 2);
  if (session.state !== 'running') { ride.v = 0; return; }
  ride.s += ride.v * dt;
  const err = target - ride.s;
  if (Math.abs(err) > 60) ride.s = target; else ride.s += err * Math.min(1, dt * 0.5);
  const e = route.elevation(ride.s);
  if (e > ride.lastE) ride.climb += e - ride.lastE;
  ride.lastE = e;
}
if (linked) {
  showStats = params.get('stats') === '1';
  document.querySelector('#style span').textContent = endless
    ? 'Follows your watch \u00b7 \u25b2\u25bc knob \u00b7 \u25c0 sound \u00b7 \u25b6 stats \u00b7 OK look'
    : 'Follows your watch \u00b7 \u25bc sound \u00b7 \u25b2 stats \u00b7 OK look';
  drawLink();
}
function drawSession() {
  const box = $('session');
  if (linked) {
    if (session.state === 'waiting') {
      const pick = `<br><span class="pick">\u25c0 ${trail.meta.name} \u25b6</span>`;
      box.innerHTML = watch.link === 'connected'
        ? `Ready when you are<small>Start your ride on the watch. The TV follows along.${plan ? `<br>${plan.name}${plan.blurb ? ': ' + plan.blurb : ''}<br>Knob: fully off, then ${plan.steps[0].knob} quarter turns.` : endless ? '<br>Knob: fully off, then 2 quarter turns. Press \u25b2\u25bc as you turn it.' : ''}${pick}</small>`
        : 'Looking for your phone\u2026<small>Open LiveLink on the phone, on the same Wi-Fi.</small>';
    } else if (session.state === 'paused') box.innerHTML = 'Paused<small>Resume on the watch</small>';
    else if (session.state === 'done') box.innerHTML = `Ride complete<small>${mmss(watch.timer)} \u00b7 ${(watch.dist / 1609.34).toFixed(2)} mi \u00b7 saved on your phone</small>`;
    box.classList.toggle('hidden', session.state === 'running');
    if (!plan) return;
  }
  if (!plan) return;
  const { i, left } = stepAt(session.t);
  if (linked) {
    /* overlays handled above */
  } else if (session.state === 'waiting') {
    box.innerHTML = `${plan.name}<small>Turn the knob fully off, then 2 quarter turns.<br>Press OK as you press Start on the watch.</small>`;
  } else if (session.state === 'paused') box.innerHTML = 'Paused<small>OK to resume</small>';
  else if (i >= plan.steps.length) { session.state = 'done'; box.innerHTML = `Ride complete<small>${mmss(session.t)} · ${(ride.s / 1609.34).toFixed(2)} mi (simulated)</small>`; }
  if (!linked) box.classList.toggle('hidden', session.state === 'running');
  const st = plan.steps[Math.min(i, plan.steps.length - 1)], nx = plan.steps[i + 1];
  $('kStep').textContent = `Step ${Math.min(i + 1, plan.steps.length)}/${plan.steps.length} · ${st.name} · ${plan.cadence[0]}-${plan.cadence[1]} rpm`;
  $('kVal').textContent = `k${st.knob}`;
  $('kTurns').textContent = turns(st.knob);
  $('kVal').style.color = ZONE_VAR[zoneOf(hrForKnob(st.knob))];
  const soon = nx && secondsLeft(left) <= 10 && session.state === 'running';
  [...$('kPips').children].forEach((p, j) => {
    p.classList.toggle('on', j < st.knob);
    p.classList.toggle('next', !!soon && j >= st.knob && j < nx.knob);
  });
  $('kCount').textContent = leftText(left);
  const d = nx ? nx.knob - st.knob : 0;
  $('kNext').textContent = nx ? (d ? `next ${d > 0 ? '+' : '−'}${Math.abs(d)} ¼ turn${Math.abs(d) > 1 ? 's' : ''} → k${nx.knob}` : `next: ${nx.name}`) : 'last step';
  $('knob').classList.toggle('soon', !!soon && d !== 0);
  if (session.state === 'running') {
    if (soon && d && session.chimed !== i) { session.chimed = i; chime([660]); }
    if (session.lastStep !== undefined && session.lastStep !== i) chime([880, 1175]);
    session.lastStep = i;
  }
}

function switchWorld(d) {
  const i = Math.max(0, WORLDS.findIndex(([id]) => id === trailId));
  const next = WORLDS[(i + d + WORLDS.length) % WORLDS.length][0];
  try { localStorage.setItem('world', next); } catch { /* private mode */ }
  params.set('trail', next);
  params.delete('plan');
  location.replace('trail.html?' + params.toString());
}
// Keys from the remote: arrows arrive as keydown; OK comes from the app (LLKEY).
window.LLKEY = (key) => onKey({ key });
addEventListener('keydown', onKey);
function onKey(e) {
  if (linked && session.state === 'waiting' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    switchWorld(e.key === 'ArrowRight' ? 1 : -1);
    return;
  }
  if (effort && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    effort.nudge(e.key === 'ArrowUp' ? 1 : -1);
    flash(`Knob k${effort.knob}`);
    return;
  }
  if (e.key === 'Enter' && (linked || !plan)) {
    const i = LOOKS.findIndex(([id]) => id === lookId);
    lookId = LOOKS[(i + 1) % LOOKS.length][0];
    try { localStorage.setItem('look', lookId); } catch { /* private mode */ }
    applyLook();
    flash(`Look: ${LOOKS[(i + 1) % LOOKS.length][1]}`);
    return;
  }
  if (linked && endless) {
    if (e.key === 'ArrowLeft') { sound = !sound; chime([660]); flash(sound ? 'Sound on' : 'Sound off'); }
    else if (e.key === 'ArrowRight') showStats = !showStats;
    return;
  }
  if (linked) {
    if (e.key === 'ArrowDown') { sound = !sound; chime([660]); flash(sound ? 'Sound on' : 'Sound off'); }
    else if (e.key === 'ArrowUp') showStats = !showStats;
    return;
  }
  if (plan) {
    if (e.key === 'Enter') {
      session.state = session.state === 'running' ? 'paused' : session.state === 'done' ? 'done' : 'running';
      if (session.state === 'running') chime([523]);
    } else if (e.key === 'ArrowRight') session.t += 5;
    else if (e.key === 'ArrowLeft') session.t = Math.max(0, session.t - 5);
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') showStats = !showStats;
    drawSession();
    return;
  }
  if (e.key === 'ArrowRight') { ride.s = Math.min(route.length - 100, ride.s + 1000); trail.setRider?.(ride.s); trail.update(camera, 0, true); }
  else if (e.key === 'ArrowLeft') { ride.s = Math.max(30, ride.s - 1000); trail.update(camera, 0, true); }
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') fpsCap = fpsCap === 60 ? 30 : 60;
}

placeCamera();
trail.update(camera, 0, true);
// Debugging aid: warm=N runs N seconds of the ride before the first frame.
for (let t = 0; t < (Number(params.get('warm')) || 0); t += 0.25) { simulate(0.25); placeCamera(); trail.update(camera, 0.25); }
if (params.get('warm')) trail.update(camera, 0, true);
drawSession();
let last = performance.now(), skip = 0, perfT = 0, hudT = 0, frames = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const raw = now - last;
  if (fpsCap === 30) { skip += raw; last = now; if (skip < 30) return; }
  const ms = fpsCap === 30 ? skip : raw;
  skip = 0; last = now;
  const dt = Math.min(0.1, ms / 1000);
  if (plan && !linked && session.state === 'running') session.t += dt;
  simulate(dt);
  placeCamera();
  trail.update(camera, dt);
  renderer.render(scene, camera);
  frames++;
  frameMs.push(ms); if (frameMs.length > 120) frameMs.shift();
  benchStep(dt, ms);
  perfT += dt; hudT += dt;
  if (session.state === 'running' || !linked) adaptScale(dt);
  if (hudT > 0.25) { hudT = 0; drawRideHud(); drawSession(); }
  if (perfT > 1) { drawPerf(Math.round(frames / perfT)); drawProfile(); perfT = 0; frames = 0; }
}
requestAnimationFrame(frame);
