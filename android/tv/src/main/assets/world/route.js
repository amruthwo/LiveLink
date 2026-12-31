// SPDX-License-Identifier: GPL-3.0-or-later
// A ride route: a centreline with heading and elevation, sampled every STEP metres,
// plus the terrain height beside it. Pure maths, no three.js, so it can be tested
// and later fed from real GPX-derived route packs instead of the procedural one.

export const STEP = 2;

// Deterministic value noise and fBm, seeded.
function hash(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
const smooth = (t) => t * t * (3 - 2 * t);
export function noise2(x, y, seed = 1) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = smooth(x - xi), yf = smooth(y - yi);
  const a = hash(xi, yi, seed), b = hash(xi + 1, yi, seed);
  const c = hash(xi, yi + 1, seed), d = hash(xi + 1, yi + 1, seed);
  return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
}
export function fbm(x, y, octaves = 4, seed = 1) {
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2(x * freq, y * freq, seed + i * 17);
    norm += amp; amp *= 0.5; freq *= 2.03;
  }
  return sum / norm;
}

// Seeded RNG for scenery placement.
export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9 >>> 0) / 4294967296);
}

// Procedural route: gentle curves (radius > ~900 m, so terrain ribbons never fold)
// and rolling hills up to about 8%.
export class ProceduralRoute {
  constructor({ hilliness = 1, seed = 7 } = {}) {
    this.hilliness = hilliness;
    this.seed = seed;
    this.x = [0]; this.z = [0]; this.h = [0];
  }

  heading(s) {
    return 0.34 * Math.sin(s / 900 + this.seed) + 0.22 * Math.sin(s / 370 + 1.3 * this.seed);
  }

  elevation(s) {
    const k = this.hilliness;
    return k * (22 * Math.sin(s / 720 + 0.5) + 9 * Math.sin(s / 260 + 2) + 2.5 * Math.sin(s / 95 + 4));
  }

  extend(s) {
    const need = Math.ceil(s / STEP) + 2;
    for (let i = this.x.length; i <= need; i++) {
      const th = this.heading((i - 0.5) * STEP);
      this.x.push(this.x[i - 1] + Math.cos(th) * STEP);
      this.z.push(this.z[i - 1] + Math.sin(th) * STEP);
    }
  }

  // Position, heading and elevation at distance s along the route.
  at(s) {
    if (s < 0) s = 0;
    this.extend(s);
    const f = s / STEP, i = Math.floor(f), t = f - i;
    const th = this.heading(s);
    return {
      x: this.x[i] + (this.x[i + 1] - this.x[i]) * t,
      z: this.z[i] + (this.z[i + 1] - this.z[i]) * t,
      th,
      e: this.elevation(s),
      nx: -Math.sin(th), nz: Math.cos(th), // unit normal to the left
    };
  }

  grade(s) {
    return (this.elevation(s + 10) - this.elevation(s - 10)) / 20;
  }
}

// Terrain height beside the route: the road's own elevation near it, rising into
// hills, then mountains, with distance from the road (u metres to the side).
export function terrainHeight(route, s, u, wx, wz, rugged = 1) {
  const e = route.elevation(s);
  const au = Math.abs(u);
  const shoulder = au < 4 ? 0 : -0.25;
  const ramp = smooth(Math.min(1, Math.max(0, (au - 5) / 70)));
  const amp = (6 + 0.32 * au) * rugged;
  const n = fbm(wx / 260, wz / 260, 4, 3) - 0.38;
  const ridges = Math.pow(1 - Math.abs(fbm(wx / 900, wz / 900, 3, 9) * 2 - 1), 2);
  return e + shoulder + ramp * (amp * n + ridges * au * 0.22 * rugged);
}
