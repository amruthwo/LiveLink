// SPDX-License-Identifier: GPL-3.0-or-later
// Endless ride: a procedural road whose grade follows the rider's effort.
//
// Everything is built in road space: a vertex is stored as (u, s), metres across
// and along the road, and the GPU places it from a small curve texture (x, z,
// heading per 5 m) and an elevation texture. Re-planning the road ahead as the
// effort changes only rewrites the elevation texture: the terrain, plants and
// road all follow on the next frame, with no meshes rebuilt.
//
// The road winds within bounded headings (no hairpins), so the far terrain,
// placed along smoother versions of the curve, never folds over itself.
import * as THREE from './vendor/three/three.module.js';
import { detailTexture, roadMaterial, skyDome, vegGeometries, shadowDisc } from './trail.js';

const STEP = 5;                 // metres per curve sample
const RING = 4096;              // samples held on the GPU (20 km)
const TEXW = 1024, TEXR = RING / TEXW;
const LEVELS = [0, 150, 450, 1100];   // half-window (m) of each smoothed curve level
const AHEAD = 1500;             // samples generated ahead of the rider (7.5 km)
const CHUNK = 200;              // metres of road per mesh chunk
const BEHIND = 2, CHUNKS = 22;  // chunks kept behind and ahead of the rider
const PLANT_CHUNKS = 7;         // plants on the nearest chunks only (~1.4 km)

// --- Small deterministic noise -------------------------------------------------

function mulberry(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Smooth 1-D value noise in [0, 1].
function noise1(seed) {
  const r = mulberry(seed), lattice = Float32Array.from({ length: 4096 }, r);
  return (x) => {
    const i = Math.floor(x), f = x - i, t = f * f * (3 - 2 * f);
    const a = lattice[((i % 4096) + 4096) % 4096], b = lattice[(((i + 1) % 4096) + 4096) % 4096];
    return a + (b - a) * t;
  };
}

// Tileable 2-D noise for the terrain, pre-smoothed so linear filtering is enough.
function noiseTexture() {
  const N = 256, r = mulberry(955), raw = new Float32Array(N * N);
  for (let i = 0; i < raw.length; i++) raw[i] = r();
  const blur = (src) => {
    const out = new Float32Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      let s = 0;
      for (let k = -2; k <= 2; k++) s += src[y * N + ((x + k + N) % N)] * [1, 4, 6, 4, 1][k + 2];
      out[y * N + x] = s / 16;
    }
    const out2 = new Float32Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      let s = 0;
      for (let k = -2; k <= 2; k++) s += out[((y + k + N) % N) * N + x] * [1, 4, 6, 4, 1][k + 2];
      out2[y * N + x] = s / 16;
    }
    return out2;
  };
  const sm = blur(raw);
  let lo = Infinity, hi = -Infinity;
  for (const v of sm) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const data = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) { const v = Math.round((sm[i] - lo) / (hi - lo) * 255); data.set([v, v, v, 255], i * 4); }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

// --- The road --------------------------------------------------------------------

// Centreline, elevation and smoothed far curves, generated ahead of the rider.
class EndlessRoute {
  constructor(seed = 128) {
    this.endless = true;
    this.length = Infinity;
    this.step = STEP;
    this.n1 = noise1(seed); this.n2 = noise1(seed + 1); this.n3 = noise1(seed + 2);
    this.x = [0]; this.z = [0]; this.th = [this.heading(0)];
    this.e = [1200];
    this.lv = LEVELS.map(() => ({ x: [], z: [], th: [] }));
    this.nGen = 1;
    this.posDirty = true;
    this.gPlan = 0; this.gTarget = 0; this.gSmooth = 0;
    this.riderIdx = 0;
  }

  // Bounded heading: winding, but never doubling back on itself.
  heading(s) {
    return 0.9 * (this.n1(s / 1400) - 0.5) * 2 + 0.32 * (this.n2(s / 430) - 0.5) * 2 + s / 60000;
  }

  // Small rises and dips of the road's own, on top of the effort grade.
  undulation(s) { return 0.012 * (this.n3(s / 260) - 0.5) * 2; }

  ensure(idx) {
    const need = idx + AHEAD;
    if (this.nGen >= need) return;
    const until = need + 200;          // grow in blocks, so the GPU copy changes rarely
    for (let i = this.nGen; i < until; i++) {
      const th = this.heading(i * STEP);
      const mid = (this.th[i - 1] + th) / 2;
      this.x.push(this.x[i - 1] + Math.cos(mid) * STEP);
      this.z.push(this.z[i - 1] + Math.sin(mid) * STEP);
      this.th.push(th);
      this.e.push(this.e[i - 1] + (this.gPlan + this.undulation(i * STEP)) * STEP);
    }
    this.nGen = until;
    this.smoothLevels();
    this.posDirty = true;
  }

  // Moving averages of the centreline for the far terrain columns.
  smoothLevels() {
    const n = this.nGen;
    LEVELS.forEach((W, l) => {
      const L = this.lv[l], h = Math.round(W / STEP);
      const from = Math.max(0, Math.min(L.x.length, n) - h - 1);   // tail values were provisional
      L.x.length = L.z.length = L.th.length = from;
      for (let i = from; i < n; i++) {
        if (!h) { L.x.push(this.x[i]); L.z.push(this.z[i]); continue; }
        let sx = 0, sz = 0, c = 0;
        for (let k = Math.max(0, i - h); k <= Math.min(n - 1, i + h); k += 2) { sx += this.x[k]; sz += this.z[k]; c++; }
        L.x.push(sx / c); L.z.push(sz / c);
      }
      for (let i = from; i < n; i++) {
        const a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2);
        let th = Math.atan2(L.z[b] - L.z[a], L.x[b] - L.x[a]);
        th += Math.round((this.th[i] - th) / (2 * Math.PI)) * 2 * Math.PI;   // same turn as the road
        L.th[i] = th;
      }
    });
  }

  // Re-plan the road ahead of the rider for the current effort grade.
  replan(s, dt) {
    const idx = Math.max(1, Math.floor(s / STEP));
    this.riderIdx = idx;
    this.ensure(idx);
    this.gSmooth += (this.gTarget - this.gSmooth) * Math.min(1, dt / 1.5);
    this.gPlan += (this.gSmooth - this.gPlan) * Math.min(1, dt / 6);
    for (let i = idx + 1; i < this.nGen; i++) {
      const d = (i - idx) * STEP;
      const g = this.gPlan + (this.gSmooth - this.gPlan) * (1 - Math.exp(-d / 150)) + this.undulation(i * STEP);
      this.e[i] = this.e[i - 1] + Math.max(-0.07, Math.min(0.13, g)) * STEP;
    }
  }

  sample(arr, s) {
    const f = Math.max(0, s / STEP), i = Math.min(this.nGen - 2, Math.floor(f)), t = f - i;
    return arr[i] + (arr[i + 1] - arr[i]) * t;
  }

  elevation(s) { return this.sample(this.e, s); }
  grade(s) { return (this.elevation(s + 5) - this.elevation(s - 5)) / 10; }

  at(s) {
    this.ensure(Math.floor(s / STEP));
    const th = this.sample(this.th, s);
    return { x: this.sample(this.x, s), z: this.sample(this.z, s), e: this.elevation(s), th, nx: Math.sin(th), nz: -Math.cos(th) };
  }
}

// --- Shaders -----------------------------------------------------------------

const CURVE_GLSL = `
  uniform highp sampler2D posTex;    // x, z, heading per sample; one band of rows per level
  uniform highp sampler2D elevTex;   // road elevation per sample
  uniform sampler2D noiseTex;
  ivec2 ringAt(float i, int level) { int k = int(mod(i, ${RING}.0)); return ivec2(k % ${TEXW}, level * ${TEXR} + k / ${TEXW}); }
  vec3 curveAt(float s, int level) {
    float f = s / ${STEP}.0, i0 = floor(f);
    vec3 a = texelFetch(posTex, ringAt(i0, level), 0).xyz, b = texelFetch(posTex, ringAt(i0 + 1.0, level), 0).xyz;
    return mix(a, b, f - i0);
  }
  float roadE(float s) {
    float f = s / ${STEP}.0, i0 = floor(f);
    return mix(texelFetch(elevTex, ringAt(i0, 0), 0).r, texelFetch(elevTex, ringAt(i0 + 1.0, 0), 0).r, f - i0);
  }
  // Centre (xz) and heading for a column u metres off the road: far columns
  // follow smoother versions of the curve, so they never fold on a bend.
  vec3 frameAt(float s, float u) {
    float au = abs(u);
    vec3 c = curveAt(s, 0);
    if (au > 40.0) c = mix(c, curveAt(s, 1), smoothstep(40.0, 160.0, au));
    if (au > 220.0) c = mix(c, curveAt(s, 2), smoothstep(220.0, 520.0, au));
    if (au > 700.0) c = mix(c, curveAt(s, 3), smoothstep(700.0, 1300.0, au));
    return c;
  }
  vec2 leftOf(float th) { return vec2(sin(th), -cos(th)); }
  float nz(vec2 p) { return textureLod(noiseTex, p, 0.0).r; }
  // Texture units for features about L metres across: a bump in the blurred
  // noise spans about 5 of its 256 texels.
  #define NOISE_M(L) ((L) * 51.2)
  float fbm(vec2 p) { return nz(p) * 0.5 + nz(p * 2.03 + 0.17) * 0.25 + nz(p * 4.01 + 0.41) * 0.125 + nz(p * 8.05 + 0.73) * 0.0625; }
  // Ground height at world xz w, for road coordinates (s, u), road elevation e.
  float terrainH(vec2 w, float s, float u, float e) {
    float au = abs(u);
    if (au < 6.2) return e - 0.06;
    float t1 = smoothstep(6.2, 48.0, au);
    float rolling = (fbm(w / NOISE_M(450.0)) - 0.47) * 2.2;
    float bias = (nz(vec2(s / NOISE_M(2200.0), 0.37)) - 0.5) * 2.4;          // hillside: up one side, down the other
    float hill = sign(u) * bias * min(au - 6.2, 520.0) * 0.24;
    float mid = smoothstep(40.0, 520.0, au) * fbm(w / NOISE_M(1300.0) + 3.7) * 260.0;
    float ridge = 1.0 - abs(nz(w / NOISE_M(1700.0) + 1.3) * 2.0 - 1.0);
    float mtn = smoothstep(450.0, 2100.0, au) * (ridge * ridge * 950.0 + fbm(w / NOISE_M(900.0)) * 180.0);
    return e - 0.06 + t1 * (rolling * 14.0 + 1.2 + hill) + mid + mtn;
  }
  float biomeAt(float s) { return smoothstep(0.35, 0.65, nz(vec2(s / NOISE_M(6000.0), 0.81))); }
`;

function curveUniforms(posTex, elevTex, noiseTex) {
  return { posTex: { value: posTex }, elevTex: { value: elevTex }, noiseTex: { value: noiseTex } };
}

// Colours are worked out per vertex (biome, patches, snow, shoulder, light), so
// the pixel shader only adds rock strata on steep faces and grain near the
// camera: the Chromecast's GPU is the limit at 1080p, not its vertex work.
function terrainMaterial(uniforms, detail, sun) {
  return new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      detailMap: { value: detail }, sunDir: { value: sun.clone() },
    }]),
    vertexShader: `
      ${CURVE_GLSL}
      uniform vec3 sunDir;
      uniform sampler2D detailMap;
      varying vec3 vWorld; varying vec3 vGround; varying vec3 vRock; varying float vSteep; varying float vBiome;
      #include <fog_pars_vertex>
      void main() {
        float u = position.x, s = position.z;
        vec3 c = frameAt(s, u);
        vec2 n = leftOf(c.z), t = vec2(-n.y, n.x);
        vec2 w = c.xy + n * u;
        float e = roadE(s);
        float h = terrainH(w, s, u, e);
        float hu = terrainH(w + n * 3.0, s, u + 3.0, e), hs = terrainH(w + t * 3.0, s + 3.0, u, roadE(s + 3.0));
        vec2 g = n * (hu - h) / 3.0 + t * (hs - h) / 3.0;     // world-space slope
        vec3 N = normalize(vec3(-g.x, 1.0, -g.y));
        float light = min(1.25, (0.78 + 0.35 * max(dot(N, sunDir), 0.0)) / (0.78 + 0.35 * sunDir.y));
        float biome = biomeAt(s), au = abs(u);
        float d2 = textureLod(detailMap, w / 211.0 + 0.3, 0.0).r, patchy = smoothstep(0.35, 0.65, d2);
        // Desert: tan ground, sage, red rock. Alpine: grass, dry grass, grey rock, snow.
        vec3 ground = mix(mix(vec3(0.6121, 0.3746, 0.1812), vec3(0.3017, 0.3250, 0.1643), patchy * 0.6),
                          mix(vec3(0.1190, 0.2176, 0.0394), vec3(0.3619, 0.3250, 0.1122), patchy * 0.55), biome);
        vSteep = 1.0 - smoothstep(0.62, 0.84, N.y);
        float snowLine = 420.0 + d2 * 160.0;
        ground = mix(ground, vec3(0.8727, 0.8933, 0.9352), biome * smoothstep(snowLine, snowLine + 60.0, h - e) * (1.0 - vSteep * 0.7));
        ground = mix(vec3(0.2793, 0.2474, 0.2082), ground, smoothstep(5.6, 6.6, au));   // gravel shoulder
        vGround = ground * light;
        vRock = mix(vec3(0.5156, 0.1643, 0.0760), vec3(0.2793, 0.2578, 0.2273), biome) * light;
        vBiome = biome;
        vWorld = vec3(w.x, h, w.y);
        vec4 mvPosition = viewMatrix * vec4(vWorld, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      uniform sampler2D detailMap;
      varying vec3 vWorld; varying vec3 vGround; varying vec3 vRock; varying float vSteep; varying float vBiome;
      #include <common>
      #include <fog_pars_fragment>
      void main() {
        float d1 = texture2D(detailMap, vWorld.xz / 37.0).r;
        vec3 col = vGround;
        if (vSteep > 0.02) {
          // Strata, faded out where they'd be finer than a pixel (they shimmer as moire).
          float fb = fwidth(vWorld.y);
          float bands = mix(0.5 + 0.5 * sin(vWorld.y * 1.6 + d1 * 5.0), 0.5, smoothstep(0.3, 0.9, fb * 1.6) + vBiome * 0.6);
          float layer = mix(0.5 + 0.5 * sin(vWorld.y * 0.19 + d1 * 2.0), 0.5, smoothstep(0.3, 0.9, fb * 0.19));
          col = mix(col, vRock * (0.8 + 0.3 * bands) * (0.86 + 0.26 * layer), vSteep);
        }
        // Fine grain only near the camera, where it shows.
        if (vFogDepth < 180.0) {
          float dt = texture2D(detailMap, vWorld.xz / 2.5).r * texture2D(detailMap, vWorld.xz / 23.0).r * 4.0;
          col *= mix(dt, 1.0, smoothstep(12.0, 180.0, vFogDepth));
        }
        gl_FragColor = vec4(col * (0.88 + 0.24 * d1), 1.0);
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
    fog: true,
  });
}

// Plants and rocks: an instanced geometry per kind, placed on the ground in the
// shader. They vanish on slopes too steep for them, and the shadow variant lays
// a soft disc on the ground, stretched away from the sun.
function plantMaterial(kind, shadow, sun) {
  const tint = [[0.36, 0.42, 0.24], [0.30, 0.40, 0.22], [0.66, 0.50, 0.40]][kind];
  const foot = [1.2, 0.1, 1.1][kind], tall = [0.6, 0.8, 0.4][kind], radius = [1.35, 0.38, 1.15][kind];
  const away = new THREE.Vector2(-sun.x, -sun.z).normalize();
  const cot = Math.min(2.5, Math.hypot(sun.x, sun.z) / sun.y);
  return new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {}]),
    vertexShader: `
      attribute vec4 inst;       // x, ground y, z, scale (0: not here)
      attribute vec4 inst2;      // seed, ground slope x, slope z, biome
      attribute vec3 color;
      varying vec3 vCol; varying float vAlpha;
      #include <fog_pars_vertex>
      void main() {
        vec2 w = inst.xz;
        float h = inst.y, sc = inst.w, seed = inst2.x, biome = inst2.w;
        vec2 g = inst2.yz;
        float slope = length(g);
        ${shadow ? `
        vec2 away = vec2(${away.x.toFixed(4)}, ${away.y.toFixed(4)}), side = vec2(-away.y, away.x);
        float off = sc * ${tall} * ${cot.toFixed(3)} * 0.45, r = sc * ${radius};
        vec2 d = away * off + side * position.x * r + away * position.z * (r + off * 0.9);
        vec3 world = vec3(w.x + d.x, h + 0.06 + dot(g, d), w.y + d.y);
        vCol = vec3(0.0); vAlpha = color.r;` : `
        float a = seed * 6.2832, ca = cos(a), sa = sin(a);
        vec3 p = position * sc;
        if (${kind} == 2) p *= vec3(0.8 + 0.4 * fract(seed * 7.0), 0.7 + 0.5 * fract(seed * 5.0), 0.8 + 0.4 * fract(seed * 3.0));
        p.xz = vec2(ca * p.x - sa * p.z, sa * p.x + ca * p.z);
        float sink = 0.15 + min(slope * sc * ${foot} * 0.75, 3.0);
        vec3 world = vec3(w.x, h - sink, w.y) + p;
        vec3 tintC = vec3(${tint.join(', ')});
        ${kind === 2 ? 'tintC = mix(tintC, vec3(0.55, 0.53, 0.50), biome);' : 'tintC = mix(tintC * vec3(1.1, 1.0, 0.9), tintC * vec3(0.85, 1.05, 0.8), biome);'}
        vCol = pow(tintC * (0.85 + 0.3 * fract(seed * 13.0)), vec3(2.2)) * color * 1.6; vAlpha = 1.0;`}
        vec4 mvPosition = viewMatrix * vec4(world, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      varying vec3 vCol; varying float vAlpha;
      #include <common>
      #include <fog_pars_fragment>
      void main() {
        gl_FragColor = vec4(vCol, vAlpha);
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
    fog: true,
    transparent: shadow,
    depthWrite: !shadow,
    side: shadow ? THREE.DoubleSide : THREE.FrontSide,
    polygonOffset: shadow, polygonOffsetFactor: shadow ? -4 : 0, polygonOffsetUnits: shadow ? -4 : 0,
  });
}

// The same ground on the CPU, for placing plants: an exact copy of the GLSL above
// (frameAt, terrainH, biomeAt) reading the same noise bytes with the same
// bilinear filter. Plants used to work out the ground in their vertex shader,
// once per vertex of every plant, and that alone held the Chromecast to 10 fps.
function cpuGround(noiseData, route) {
  const N = 256;
  const nz = (px, py) => {
    const x = px * N - 0.5, y = py * N - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const X0 = ((x0 % N) + N) % N, X1 = (X0 + 1) % N, Y0 = ((y0 % N) + N) % N, Y1 = (Y0 + 1) % N;
    const a = noiseData[(Y0 * N + X0) * 4], b = noiseData[(Y0 * N + X1) * 4];
    const c = noiseData[(Y1 * N + X0) * 4], d = noiseData[(Y1 * N + X1) * 4];
    return ((a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy) / 255;
  };
  const fbm = (x, y) => nz(x, y) * 0.5 + nz(x * 2.03 + 0.17, y * 2.03 + 0.17) * 0.25 +
    nz(x * 4.01 + 0.41, y * 4.01 + 0.41) * 0.125 + nz(x * 8.05 + 0.73, y * 8.05 + 0.73) * 0.0625;
  const M = (L) => L * 51.2;      // same as NOISE_M in the shader
  const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const curveAt = (sv, l) => {
    const L = route.lv[l], f = sv / STEP, i = Math.floor(f), t = f - i;
    return [L.x[i] + (L.x[i + 1] - L.x[i]) * t, L.z[i] + (L.z[i + 1] - L.z[i]) * t, L.th[i] + (L.th[i + 1] - L.th[i]) * t];
  };
  const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const frameAt = (sv, u) => {
    const au = Math.abs(u);
    let c = curveAt(sv, 0);
    if (au > 40) c = mix3(c, curveAt(sv, 1), ss(40, 160, au));
    if (au > 220) c = mix3(c, curveAt(sv, 2), ss(220, 520, au));
    if (au > 700) c = mix3(c, curveAt(sv, 3), ss(700, 1300, au));
    return c;
  };
  const terrainH = (wx, wz, sv, u, e) => {
    const au = Math.abs(u);
    if (au < 6.2) return e - 0.06;
    const t1 = ss(6.2, 48, au);
    const rolling = (fbm(wx / M(450), wz / M(450)) - 0.47) * 2.2;
    const bias = (nz(sv / M(2200), 0.37) - 0.5) * 2.4;
    const hill = Math.sign(u) * bias * Math.min(au - 6.2, 520) * 0.24;
    const mid = ss(40, 520, au) * fbm(wx / M(1300) + 3.7, wz / M(1300) + 3.7) * 260;
    const ridge = 1 - Math.abs(nz(wx / M(1700) + 1.3, wz / M(1700) + 1.3) * 2 - 1);
    const mtn = ss(450, 2100, au) * (ridge * ridge * 950 + fbm(wx / M(900), wz / M(900)) * 180);
    return e - 0.06 + t1 * (rolling * 14 + 1.2 + hill) + mid + mtn;
  };
  const biomeAt = (sv) => ss(0.35, 0.65, nz(sv / M(6000), 0.81));
  // Fills inst (x, ground y, z, scale or 0 if it doesn't belong) and inst2 (seed,
  // world slope x, slope z, biome) from src (s, u, scale, seed).
  return function place(src, kind, inst, inst2) {
    const steepest = kind === 2 ? 1.1 : 0.55;
    for (let i = 0; i < src.length; i += 4) {
      const sv = src[i], u = src[i + 1];
      const c = frameAt(sv, u), nx = Math.sin(c[2]), nzz = -Math.cos(c[2]), tx = -nzz, tz = nx;
      const wx = c[0] + nx * u, wz = c[1] + nzz * u;
      const e = route.elevation(sv);
      const h = terrainH(wx, wz, sv, u, e);
      const hu = terrainH(wx + nx * 2, wz + nzz * 2, sv, u + 2, e);
      const hs = terrainH(wx + tx * 2, wz + tz * 2, sv + 2, u, route.elevation(sv + 2));
      const gx = nx * (hu - h) / 2 + tx * (hs - h) / 2, gz = nzz * (hu - h) / 2 + tz * (hs - h) / 2;
      const biome = biomeAt(sv);
      const keep = Math.hypot(gx, gz) <= steepest && h - e <= 380 - biome * 60;
      inst[i] = wx; inst[i + 1] = h; inst[i + 2] = wz; inst[i + 3] = keep ? src[i + 2] : 0;
      inst2[i] = src[i + 3]; inst2[i + 1] = gx; inst2[i + 2] = gz; inst2[i + 3] = biome;
    }
  };
}

// --- World -------------------------------------------------------------------

const COLS = [3, 5.4, 6.2, 8, 11, 15, 21, 30, 42, 60, 85, 120, 170, 240, 330, 450, 600, 800, 1050, 1350, 1700, 2100, 2500];
const U_ALL = [...COLS.map((u) => -u).reverse(), 0, ...COLS];

function chunkGeometry(s0, rowStep) {
  const rows = Math.round(CHUNK / rowStep) + 1, cols = U_ALL.length;
  const pos = new Float32Array(rows * cols * 3);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const k = (r * cols + c) * 3;
    pos[k] = U_ALL[c]; pos[k + 2] = s0 + r * rowStep;
  }
  const index = [];
  for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++) {
    const a = r * cols + c, b = a + 1, d = a + cols, e = d + 1;
    index.push(a, d, b, b, d, e);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(index);
  return geo;
}

function roadGeometry(s0) {
  const rows = CHUNK / STEP + 1, half = 4.6;
  const pos = new Float32Array(rows * 2 * 3), road = new Float32Array(rows * 2 * 2);
  for (let r = 0; r < rows; r++) for (let side = 0; side < 2; side++) {
    const k = r * 2 + side, u = side ? -half : half, s = s0 + r * STEP;
    pos[k * 3] = u; pos[k * 3 + 2] = s;
    road[k * 2] = u; road[k * 2 + 1] = s;
  }
  const index = [];
  for (let i = 0; i < rows - 1; i++) { const a = i * 2; index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('road', new THREE.BufferAttribute(road, 2));
  geo.setIndex(index);
  return geo;
}

function plantsFor(chunkIdx, route) {
  const r = mulberry(chunkIdx * 7919 + 17);
  const biome = route.n3((chunkIdx * CHUNK) / 9000 + 11.3);   // CPU stand-in for density only
  const counts = [Math.round(110 + 60 * (1 - biome)), Math.round(30 + 90 * biome), Math.round(45 + 50 * (1 - biome))];
  return counts.map((count, kind) => {
    const data = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const side = r() < 0.5 ? 1 : -1;
      const u = side * (8.5 + 330 * Math.pow(r(), kind === 1 ? 1.3 : 1.7));
      const scale = kind === 1 ? 2.6 + r() * 3.4 : kind === 0 ? 0.45 + r() * 0.8 : 0.35 + r() * 0.9;
      data.set([chunkIdx * CHUNK + r() * CHUNK, u, scale, r()], i * 4);
    }
    return data;
  });
}

export async function loadEndless(scene, renderer, opts = {}) {
  const route = new EndlessRoute(opts.seed || 128);
  const sun = new THREE.Vector3(0.45, 0.62, -0.64).normalize();
  const detail = detailTexture();
  const noiseTex = noiseTexture();

  const posData = new Float32Array(TEXW * TEXR * LEVELS.length * 4);
  const posTex = new THREE.DataTexture(posData, TEXW, TEXR * LEVELS.length, THREE.RGBAFormat, THREE.FloatType);
  const elevData = new Float32Array(TEXW * TEXR);
  const elevTex = new THREE.DataTexture(elevData, TEXW, TEXR, THREE.RedFormat, THREE.FloatType);
  for (const t of [posTex, elevTex]) { t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; }
  const shared = curveUniforms(posTex, elevTex, noiseTex);
  // Every material points at the same uniform objects, so one texture update reaches all.
  const bind = (mat) => { Object.assign(mat.uniforms, shared); return mat; };

  function uploadPositions() {
    const lo = Math.max(0, route.nGen - RING);
    for (let i = lo; i < route.nGen; i++) {
      const k = i % RING;
      LEVELS.forEach((_, l) => {
        const L = route.lv[l], o = ((l * TEXR + Math.floor(k / TEXW)) * TEXW + (k % TEXW)) * 4;
        posData[o] = L.x[i]; posData[o + 1] = L.z[i]; posData[o + 2] = L.th[i];
      });
    }
    posTex.needsUpdate = true;
    route.posDirty = false;
  }
  function uploadElevation() {
    const lo = Math.max(0, route.nGen - RING);
    for (let i = lo; i < route.nGen; i++) elevData[i % RING] = route.e[i];
    elevTex.needsUpdate = true;
  }

  const group = new THREE.Group();
  scene.add(group);
  const terrainMat = bind(terrainMaterial(null, detail, sun));
  const roadMat = roadMaterial(detail, sun, {
    key: 'endless', uniforms: shared, glsl: CURVE_GLSL,
    place: `{ vec3 c = curveAt(road.y, 0); vec2 n = leftOf(c.z); vec2 w = c.xy + n * road.x;
              transformed = vec3(w.x, roadE(road.y) + 0.02, w.y); }`,
  });
  const vegGeos = vegGeometries(sun);
  const disc = shadowDisc();
  // The disc's alpha (4th colour channel) as a plain 3-channel colour for the shader.
  const discAlpha = new THREE.BufferAttribute(new Float32Array(
    Array.from(disc.attributes.color.array).filter((_, i) => i % 4 === 3).flatMap((a) => [a, a, a])), 3);
  const plantMats = [0, 1, 2].map((k) => plantMaterial(k, false, sun));
  const shadowMats = [0, 1, 2].map((k) => plantMaterial(k, true, sun));
  const place = cpuGround(noiseTex.image.data, route);

  const sky = skyDome(sun);
  scene.add(sky);

  const chunks = new Map();        // chunk index -> { meshes, lod }
  // Plants for one chunk: per kind, the source placements (s, u, scale, seed) and
  // the placed attributes both the plant and its shadow read.
  function plantMeshes(idx) {
    const out = [], sets = [];
    plantsFor(idx, route).forEach((data, kind) => {
      const inst = new THREE.InstancedBufferAttribute(new Float32Array(data.length), 4);
      const inst2 = new THREE.InstancedBufferAttribute(new Float32Array(data.length), 4);
      place(data, kind, inst.array, inst2.array);
      sets.push({ data, kind, inst, inst2 });
      for (const shadow of [false, true]) {
        const base = shadow ? disc : vegGeos[kind];
        const geo = new THREE.InstancedBufferGeometry();
        geo.index = base.index;
        geo.setAttribute('position', base.attributes.position);
        geo.setAttribute('color', shadow ? discAlpha : base.attributes.color);
        geo.setAttribute('inst', inst);
        geo.setAttribute('inst2', inst2);
        geo.instanceCount = data.length / 4;
        const m = new THREE.Mesh(geo, shadow ? shadowMats[kind] : plantMats[kind]);
        m.frustumCulled = false;
        // Chunks ahead within which this layer is drawn: small things only up close.
        m.userData.reach = shadow ? 2 : [3, PLANT_CHUNKS, 4][kind];
        if (shadow) m.renderOrder = 1;
        out.push(m);
      }
    });
    out.sets = sets;
    return out;
  }
  // The road ahead re-plans with effort; move the plants ahead with it. The two
  // nearest chunks every time, the farther ones one per tick in turn (they move
  // least, and redoing them all at once made the frame rate stutter).
  let turn = 0;
  function replacePlants() {
    const c0 = Math.floor(riderS / CHUNK);
    const far = [...chunks.keys()].filter((i) => chunks.get(i).plants && i > c0 + 1).sort((a, b) => a - b);
    const pick = new Set([c0, c0 + 1]);
    if (far.length) pick.add(far[turn++ % far.length]);
    for (const i of pick) {
      const ch = chunks.get(i);
      if (!ch || !ch.plants) continue;
      for (const st of ch.plants.sets) {
        place(st.data, st.kind, st.inst.array, st.inst2.array);
        st.inst.needsUpdate = true; st.inst2.needsUpdate = true;
      }
    }
  }
  function buildChunk(idx, lod) {
    const s0 = idx * CHUNK;
    const t = new THREE.Mesh(chunkGeometry(s0, lod ? 20 : STEP), terrainMat);
    const r = new THREE.Mesh(roadGeometry(s0), roadMat);
    for (const m of [t, r]) m.frustumCulled = false;
    const meshes = [t, r];
    return { meshes, lod, plants: null };
  }
  function dropMeshes(list) {
    // Instanced geometries share their base buffers; disposing one only makes
    // three upload those small buffers again for the others.
    for (const m of list) { group.remove(m); m.geometry.dispose(); }
  }

  let riderS = opts.s || 30, timer = 0, elevTimer = 0;
  route.replan(riderS, 0);
  uploadPositions();
  uploadElevation();

  function updateChunks(force) {
    const c0 = Math.floor(riderS / CHUNK);
    let budget = force ? Infinity : 2;
    const want = new Set();
    for (let i = c0 - BEHIND; i <= c0 + CHUNKS; i++) if (i >= 0) want.add(i);
    for (const [i, ch] of chunks) if (!want.has(i)) {
      dropMeshes(ch.meshes); if (ch.plants) dropMeshes(ch.plants);
      chunks.delete(i);
    }
    for (const i of [...want].sort((a, b) => Math.abs(a - c0) - Math.abs(b - c0))) {
      const lod = Math.abs(i - c0) > 4 ? 1 : 0;
      let ch = chunks.get(i);
      if (!ch || ch.lod !== lod) {
        if (budget-- <= 0) continue;
        if (ch) dropMeshes(ch.meshes);
        const fresh = buildChunk(i, lod);
        fresh.plants = ch ? ch.plants : null;
        ch = fresh; chunks.set(i, ch);
        for (const m of ch.meshes) group.add(m);
      }
      // Nearest first: the meshes' own bounds are in road space, so three can't
      // sort them, and drawing far hills under near ground wasted the GPU.
      for (const m of ch.meshes) m.renderOrder = Math.abs(i - c0);
      const near = !opts.noPlants && i - c0 >= -1 && i - c0 < PLANT_CHUNKS;
      if (near && !ch.plants) { ch.plants = plantMeshes(i); for (const m of ch.plants) group.add(m); }
      if (ch.plants) for (const m of ch.plants) {
        if (m.material.depthWrite) m.renderOrder = Math.abs(i - c0);
        m.visible = i - c0 < m.userData.reach;
      }
      else if (!near && ch.plants) { dropMeshes(ch.plants); ch.plants = null; }
    }
  }

  return {
    route,
    meta: { name: 'Endless road', id: 'endless' },
    // Grade the road should settle to for the rider's effort (a fraction, 0.05 = 5%).
    setTargetGrade(g) { route.gTarget = Math.max(-0.06, Math.min(0.12, g)); },
    setRider(s) { riderS = s; },
    update(camera, dt = 0, force = false) {
      sky.position.copy(camera.position);
      timer += dt; elevTimer += dt;
      if (force || elevTimer >= 0.25) {
        route.replan(riderS, force ? 0 : elevTimer);
        elevTimer = 0;
        if (route.posDirty) uploadPositions();
        uploadElevation();
        replacePlants();
      }
      if (!force && timer < 0.2) return;
      timer = 0;
      updateChunks(force);
    },
    stats() {
      let plants = 0;
      for (const ch of chunks.values()) if (ch.plants) for (const m of ch.plants) plants += m.geometry.instanceCount;
      return { nearTiles: chunks.size, farTiles: 0, plants: plants / 2 };
    },
  };
}

// --- Effort --------------------------------------------------------------------

// Rider effort as an equivalent knob position (quarter turns from off), and the
// grade it maps to. The knob comes, in order, from: the remote (the rider tells
// the TV when they turn it), the current step of a LiveLink plan, or the heart
// rate. The heart-rate model comes from the first Knob Ladder ride: steady HR
// rose about 10.5 bpm per quarter turn from about 116 at k2, and lags the knob,
// so its recent trend is added to anticipate where it's heading.
export class Effort {
  constructor() {
    this.remote = null;          // knob reported with the remote
    this.planKnob = null;
    this.planOffset = 0;         // remote nudges on top of a plan step
    this.hrS = null; this.dhr = 0;
    this.k = 2; this.source = 'start';
  }

  nudge(d) {
    if (this.planKnob != null) this.planOffset = Math.max(-this.planKnob, Math.min(18 - this.planKnob, this.planOffset + d));
    else this.remote = Math.max(0, Math.min(18, (this.remote ?? Math.round(this.k)) + d));
  }

  setPlanKnob(k) {
    if (k !== this.planKnob) this.planOffset = 0;
    this.planKnob = k;
  }

  update(dt, hr, cad) {
    if (hr) {
      if (this.hrS == null) this.hrS = hr;
      const prev = this.hrS;
      this.hrS += (hr - this.hrS) * Math.min(1, dt / 4);
      const rate = dt > 0 ? (this.hrS - prev) / dt : 0;
      this.dhr += (rate - this.dhr) * Math.min(1, dt / 15);
    }
    let base;
    if (this.planKnob != null) { base = this.planKnob + this.planOffset; this.source = this.planOffset ? 'plan + remote' : 'plan'; }
    else if (this.remote != null) { base = this.remote; this.source = 'remote'; }
    else if (this.hrS != null) {
      const ahead = this.hrS + 35 * Math.max(-0.4, Math.min(0.4, this.dhr));
      base = Math.max(0, Math.min(14, (ahead - 95) / 10.5)); this.source = 'heart rate';
    } else { base = 2; this.source = 'start'; }
    // Power scales with cadence at a given knob; express it back as a knob.
    const c = cad == null ? 85 : cad;
    const watts = (60 + 28 * base) * Math.max(0.3, Math.min(1.25, c / 85));
    const k = c < 25 ? -1 : (watts - 60) / 28;
    this.k += (k - this.k) * Math.min(1, dt / 1.2);
    return this.k;
  }

  // About 1.2% per quarter turn above k2; easing off or coasting tips it downhill.
  grade() { return Math.max(-0.05, Math.min(0.12, 0.012 * (this.k - 2))); }

  get knob() { return this.planKnob != null ? this.planKnob + this.planOffset : this.remote; }
}
