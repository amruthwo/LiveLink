// SPDX-License-Identifier: GPL-3.0-or-later
// The four candidate looks for the ride world. Each style supplies materials,
// scenery shapes, terrain colouring, sky and fog; world.js does the rest.
import * as THREE from './vendor/three/three.module.js';

const lerp = (a, b, t) => a + (b - a) * t;
const mix = (c1, c2, t) => [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
const hex = (h) => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; };

function canvasTexture(w, h, draw, { repeat = null, srgb = true } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  t.anisotropy = 2;
  return t;
}

function gradientSky(top, mid, bottom) {
  return canvasTexture(4, 256, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, top); grad.addColorStop(0.55, mid); grad.addColorStop(1, bottom);
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
  });
}

// Road texture: asphalt with edge lines and a dashed centre line. v runs along the road.
function roadTexture({ asphalt, edge, dash, noise = 18 }) {
  return canvasTexture(128, 256, (g, w, h) => {
    g.fillStyle = asphalt; g.fillRect(0, 0, w, h);
    const img = g.getImageData(0, 0, w, h);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = (Math.random() - 0.5) * noise;
      img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
    }
    g.putImageData(img, 0, 0);
    g.fillStyle = edge; g.fillRect(6, 0, 4, h); g.fillRect(w - 10, 0, 4, h);
    g.fillStyle = dash; g.fillRect(w / 2 - 2, 0, 4, h * 0.45);
  }, { repeat: true });
}

const toonRamp = (() => {
  const data = new Uint8Array([90, 90, 90, 255, 170, 170, 170, 255, 255, 255, 255, 255]);
  const t = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
})();

// --- A. Low-poly daylight ---------------------------------------------------
const lowpoly = {
  id: 'lowpoly',
  name: 'Low-poly daylight',
  blurb: 'Flat-shaded hills, warm late-afternoon light',
  terrainDetail: 1,
  treesPerChunk: 260,
  rocksPerChunk: 40,
  setup(scene, renderer) {
    scene.background = gradientSky('#5b8fd6', '#a9c8ea', '#f3d7b5');
    scene.fog = new THREE.Fog(0xe6d3bd, 250, 1500);
    scene.add(new THREE.HemisphereLight(0xcfe4ff, 0x5a6b3a, 1.1));
    const sun = new THREE.DirectionalLight(0xffe2b8, 2.0);
    sun.position.set(-0.6, 0.8, 0.35);
    scene.add(sun);
    renderer.toneMapping = THREE.NoToneMapping;
  },
  terrainColor(hAbove, slope, r, au) {
    if (au < 5) return mix(hex('#8a7d63'), hex('#a39373'), r);
    const grass = mix(hex('#7fae4a'), hex('#5e9440'), r);
    const dry = mix(hex('#b8a65e'), hex('#a8984f'), r);
    const rock = mix(hex('#8d8478'), hex('#a2998b'), r);
    const snow = hex('#f4f4f2');
    let c = mix(grass, dry, Math.min(1, Math.max(0, (hAbove - 20) / 60)));
    c = mix(c, rock, Math.min(1, Math.max(0, slope * 1.6 - 0.5)));
    return mix(c, snow, Math.min(1, Math.max(0, (hAbove - 140) / 30)));
  },
  terrainMaterial: () => new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  roadMaterial: () => new THREE.MeshLambertMaterial({ map: roadTexture({ asphalt: '#4a4a50', edge: '#e8e8e0', dash: '#f2c94c' }) }),
  scenery() {
    const foliage = new THREE.ConeGeometry(2.4, 7, 6, 1); foliage.translate(0, 5.5, 0);
    const trunk = new THREE.CylinderGeometry(0.35, 0.45, 2.5, 5); trunk.translate(0, 1.25, 0);
    const rock = new THREE.IcosahedronGeometry(1.4, 0);
    return [
      { geo: foliage, mat: new THREE.MeshLambertMaterial({ color: 0x3f7d3a, flatShading: true }), kind: 'tree', tint: [0x3f7d3a, 0x2f6a35, 0x5a8f3c] },
      { geo: trunk, mat: new THREE.MeshLambertMaterial({ color: 0x6b4a2f, flatShading: true }), kind: 'trunk' },
      { geo: rock, mat: new THREE.MeshLambertMaterial({ color: 0x9a9286, flatShading: true }), kind: 'rock' },
    ];
  },
  backdrop: { color: 0x9fb0c4, snow: true },
};

// --- B. Painterly / toon ----------------------------------------------------
const toon = {
  id: 'toon',
  name: 'Painterly toon',
  blurb: 'Cel shading, outlined trees, pastel sky and clouds',
  terrainDetail: 1,
  treesPerChunk: 180,
  rocksPerChunk: 24,
  outlines: true,
  clouds: true,
  setup(scene, renderer) {
    scene.background = gradientSky('#6fb7ff', '#bfe3ff', '#fff1d6');
    scene.fog = new THREE.Fog(0xe9f1f7, 300, 1600);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8fae6a, 0.9));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(0.5, 0.9, -0.3);
    scene.add(sun);
    renderer.toneMapping = THREE.NoToneMapping;
  },
  terrainColor(hAbove, slope, r, au) {
    if (au < 5) return hex('#d9c9a3');
    const a = hex('#8fd16a'), b = hex('#6cbf5a'), c = hex('#c9b87a'), rock = hex('#b7a9a0');
    let col = mix(a, b, r > 0.5 ? 1 : 0);
    col = mix(col, c, Math.min(1, Math.max(0, (hAbove - 40) / 50)));
    col = mix(col, rock, slope > 0.75 ? 1 : 0);
    return mix(col, hex('#ffffff'), hAbove > 150 ? 1 : 0);
  },
  terrainMaterial: () => new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonRamp }),
  roadMaterial: () => new THREE.MeshToonMaterial({ gradientMap: toonRamp, map: roadTexture({ asphalt: '#7d7a86', edge: '#ffffff', dash: '#ffffff', noise: 6 }) }),
  scenery() {
    const foliage = new THREE.IcosahedronGeometry(2.8, 1); foliage.scale(1, 1.25, 1); foliage.translate(0, 5.6, 0);
    const trunk = new THREE.CylinderGeometry(0.4, 0.5, 3, 6); trunk.translate(0, 1.5, 0);
    const rock = new THREE.DodecahedronGeometry(1.3, 0);
    return [
      { geo: foliage, mat: new THREE.MeshToonMaterial({ color: 0x5fbf55, gradientMap: toonRamp }), kind: 'tree', tint: [0x5fbf55, 0x48a84f, 0x8acb5a, 0xe0a347], outline: true },
      { geo: trunk, mat: new THREE.MeshToonMaterial({ color: 0x8a5a3c, gradientMap: toonRamp }), kind: 'trunk', outline: true },
      { geo: rock, mat: new THREE.MeshToonMaterial({ color: 0xb9b0a8, gradientMap: toonRamp }), kind: 'rock', outline: true },
    ];
  },
  backdrop: { color: 0xa9c4dd, snow: true },
};

// --- C. Neon grid / night ---------------------------------------------------
const neon = {
  id: 'neon',
  name: 'Neon night grid',
  blurb: 'Glowing wireframe terrain, synth sun, stars',
  terrainDetail: 1,
  treesPerChunk: 70,
  rocksPerChunk: 0,
  lines: true,
  stars: true,
  synthSun: true,
  setup(scene, renderer) {
    scene.background = gradientSky('#05010f', '#1a0636', '#4a0f5c');
    scene.fog = new THREE.Fog(0x2a0840, 200, 1500);
    renderer.toneMapping = THREE.NoToneMapping;
  },
  terrainColor() { return [0, 0, 0]; },
  terrainMaterial: () => new THREE.MeshBasicMaterial({ color: 0x07020f, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
  lineColor(au) { return au < 6 ? hex('#ff3bd4') : mix(hex('#18e7ff'), hex('#7a3cff'), Math.min(1, au / 300)); },
  roadMaterial: () => new THREE.MeshBasicMaterial({ map: roadTexture({ asphalt: '#0b0614', edge: '#ff3bd4', dash: '#18e7ff', noise: 0 }) }),
  scenery() {
    const pyramid = new THREE.ConeGeometry(2.2, 7, 4, 1); pyramid.translate(0, 3.5, 0);
    return [
      { geo: pyramid, mat: new THREE.MeshBasicMaterial({ color: 0x18e7ff, wireframe: true, fog: true }), kind: 'tree' },
    ];
  },
  backdrop: { color: 0x2a0b45, wire: 0xff3bd4 },
};

// --- D. Semi-realistic ------------------------------------------------------
function grassTexture() {
  return canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = '#5f7d3a'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) {
      const v = Math.random();
      g.fillStyle = v < 0.5 ? 'rgba(40,70,25,0.35)' : v < 0.85 ? 'rgba(120,150,70,0.3)' : 'rgba(150,130,80,0.3)';
      g.fillRect(Math.random() * w, Math.random() * h, 2, 2 + Math.random() * 3);
    }
  }, { repeat: true });
}

const semi = {
  id: 'semi',
  name: 'Semi-realistic',
  blurb: 'Textured terrain, PBR-lite trees, haze, tone mapping',
  terrainDetail: 2,
  treesPerChunk: 420,
  rocksPerChunk: 60,
  textured: true,
  setup(scene, renderer) {
    scene.background = gradientSky('#3f78c2', '#8fb6de', '#d9e3ea');
    scene.fog = new THREE.FogExp2(0xc8d5df, 0.0011);
    scene.add(new THREE.HemisphereLight(0xdfeaff, 0x4a5530, 1.0));
    const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
    sun.position.set(-0.4, 0.7, 0.5);
    scene.add(sun);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
  },
  terrainColor(hAbove, slope, r, au) {
    if (au < 5) return mix(hex('#9a8f78'), hex('#8a806a'), r);
    const grass = mix(hex('#ffffff'), hex('#d7e0b8'), r);
    const rock = hex('#b0a89c');
    let c = mix(grass, rock, Math.min(1, Math.max(0, slope * 1.4 - 0.45)));
    return mix(c, hex('#ffffff'), Math.min(1, Math.max(0, (hAbove - 150) / 25)));
  },
  terrainMaterial() {
    const map = grassTexture();
    map.repeat.set(1, 1);
    return new THREE.MeshStandardMaterial({ vertexColors: true, map, roughness: 0.95, metalness: 0 });
  },
  roadMaterial: () => new THREE.MeshStandardMaterial({ map: roadTexture({ asphalt: '#3c3d42', edge: '#d8d8d0', dash: '#e8c547', noise: 26 }), roughness: 0.9 }),
  scenery() {
    const lower = new THREE.ConeGeometry(2.6, 6, 8, 1); lower.translate(0, 4.5, 0);
    const upper = new THREE.ConeGeometry(1.8, 5, 8, 1); upper.translate(0, 8, 0);
    const trunk = new THREE.CylinderGeometry(0.3, 0.42, 2.5, 6); trunk.translate(0, 1.25, 0);
    const rock = new THREE.DodecahedronGeometry(1.5, 1);
    return [
      { geo: lower, mat: new THREE.MeshStandardMaterial({ color: 0x2f5a2a, roughness: 0.9 }), kind: 'tree', tint: [0x2f5a2a, 0x3b6b30, 0x27492a] },
      { geo: upper, mat: new THREE.MeshStandardMaterial({ color: 0x356533, roughness: 0.9 }), kind: 'tree2' },
      { geo: trunk, mat: new THREE.MeshStandardMaterial({ color: 0x5a4330, roughness: 1 }), kind: 'trunk' },
      { geo: rock, mat: new THREE.MeshStandardMaterial({ color: 0x8c877e, roughness: 1 }), kind: 'rock' },
    ];
  },
  backdrop: { color: 0x8fa3b8, snow: true },
};

// --- E. Realistic-lite --------------------------------------------------------
// Photographic sky panorama, lighting baked into vertex colours (unlit, cheap),
// grey detail textures that fade with distance, forests in clusters, 3D trees
// near the road and camera-facing impostor cards (pre-rendered once) beyond it.
const SKY_U_AHEAD = 0.45;               // panorama column that faces down the route
const SUN_U = 0.6, SUN_ELEV = 44 * Math.PI / 180;
const sunPhi = 2 * Math.PI * (SUN_U - SKY_U_AHEAD);
export const REAL_SUN = new THREE.Vector3(Math.cos(sunPhi) * Math.cos(SUN_ELEV), Math.sin(SUN_ELEV), Math.sin(sunPhi) * Math.cos(SUN_ELEV)).normalize();

function detailTexture() {
  // Grey noise around mid-grey: multiplied by 2 in the shader, so it averages to 1.
  return canvasTexture(512, 512, (g, w, h) => {
    const img = g.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const n = 128 + (Math.random() - 0.5) * 70 + 18 * Math.sin(x * 0.21 + Math.sin(y * 0.17) * 2);
      img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.max(0, Math.min(255, n)); img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    g.globalAlpha = 0.25;
    for (let k = 0; k < 2200; k++) {
      g.fillStyle = Math.random() < 0.5 ? '#3a3a3a' : '#c8c8c8';
      g.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * 2, 2 + Math.random() * 5);
    }
  }, { repeat: true, srgb: false });
}

function detailMaterial(map, scale) {
  const m = new THREE.MeshBasicMaterial({ vertexColors: true, map });
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
      #ifdef USE_MAP
        float dDist = vFogDepth;
        vec3 d1 = texture2D(map, vMapUv).rgb;
        vec3 d2 = texture2D(map, vMapUv * 0.11 + 0.37).rgb;
        float fade = smoothstep(18.0, 260.0, dDist);
        vec3 detail = mix(d1 * 2.0 * mix(d2 * 2.0, vec3(1.0), 0.5), vec3(1.0), fade);
        diffuseColor.rgb *= detail;
      #endif`);
  };
  map.repeat.set(scale, scale);
  return m;
}

// A tree with its lighting baked into vertex colours, built from jittered cones
// (conifer) or blobs (broadleaf). Returns a non-indexed BufferGeometry.
export function bakedTree(kind, seed) {
  let s = seed * 9301 + 49297;
  const r = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const parts = [];
  const add = (geo, color, dark) => parts.push({ geo: geo.index ? geo.toNonIndexed() : geo, color: new THREE.Color(color), dark });
  const trunk = new THREE.CylinderGeometry(0.22, 0.34, 3.2, 6); trunk.translate(0, 1.6, 0);
  add(trunk, 0x5a4433, 0.6);
  if (kind === 'broad') {
    for (let i = 0; i < 4; i++) {
      const b = new THREE.IcosahedronGeometry(1.7 + r() * 0.9, 1);
      b.translate((r() - 0.5) * 2.2, 4.6 + r() * 2.4, (r() - 0.5) * 2.2);
      add(b, i % 2 ? 0x4f7a32 : 0x5e8a3a, 0.45);
    }
  } else {
    const tiers = kind === 'tall' ? 5 : 4;
    const height = kind === 'tall' ? 13 : 10;
    for (let i = 0; i < tiers; i++) {
      const t = i / tiers;
      const radius = (kind === 'tall' ? 1.9 : 2.7) * (1 - t * 0.75);
      const cone = new THREE.ConeGeometry(radius, height / tiers * 1.9, 9, 2, true);
      cone.translate(0, 2.2 + t * height * 0.86 + height / tiers * 0.6, 0);
      add(cone, i % 2 ? 0x2c4f2b : 0x325a30, 0.35);
    }
  }
  const pos = [], col = [];
  const n = new THREE.Vector3();
  for (const part of parts) {
    const p = part.geo.attributes.position;
    part.geo.computeVertexNormals();
    const nn = part.geo.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i) + (part.dark < 0.5 ? (r() - 0.5) * 0.35 : 0);
      const y = p.getY(i) + (part.dark < 0.5 ? (r() - 0.5) * 0.3 : 0);
      const z = p.getZ(i) + (part.dark < 0.5 ? (r() - 0.5) * 0.35 : 0);
      pos.push(x, y, z);
      n.set(nn.getX(i), nn.getY(i), nn.getZ(i));
      const sun = Math.max(0, n.dot(REAL_SUN));
      const sky = 0.5 + 0.5 * n.y;
      const height = Math.min(1, y / 12);
      const light = (0.32 + 0.38 * sky + 0.75 * sun) * (part.dark + (1 - part.dark) * (0.55 + 0.45 * height));
      const v = 0.85 + r() * 0.3;
      col.push(part.color.r * light * v, part.color.g * light * v, part.color.b * light * v);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return geo;
}

const real = {
  id: 'real',
  name: 'Realistic-lite',
  blurb: 'Photo sky, baked light, impostor forests, detail textures',
  terrainDetail: 2,
  treeCandidates: 1100,
  rocksPerChunk: 0,
  impostors: true,
  nearTreeU: 38,
  baked: true,
  textured: true,
  panorama: { url: 'sky/alps_field.jpg', uAhead: SKY_U_AHEAD, band: 0.5625 },
  maxScale: 0.8,
  setup(scene, renderer) {
    scene.background = new THREE.Color(0x8fa6bd);
    scene.fog = new THREE.FogExp2(0x93a8bc, 0.00125);
    renderer.toneMapping = THREE.NoToneMapping;
  },
  forest(wx, wz) {
    return fbmLite(wx / 210, wz / 210);
  },
  terrainColor(hAbove, slope, r, au, wx, wz) {
    if (au < 4.2) return mix(hex('#77706a'), hex('#857d74'), r);
    const f = this.forest(wx, wz);
    const meadow = mix(hex('#6f9a43'), hex('#86a94e'), r * 0.6 + 0.4 * fbmLite(wx / 40, wz / 40));
    const floor = mix(hex('#3f5a2c'), hex('#4b6432'), r);
    let c = mix(meadow, floor, Math.min(1, Math.max(0, (f - 0.42) * 6)));
    c = mix(c, mix(hex('#8a857c'), hex('#a09a90'), r), Math.min(1, Math.max(0, slope * 1.5 - 0.5)));
    return mix(c, hex('#eef1f4'), Math.min(1, Math.max(0, (hAbove - 150) / 25)));
  },
  bake(n) {
    const sun = Math.max(0, n.x * REAL_SUN.x + n.y * REAL_SUN.y + n.z * REAL_SUN.z);
    return 0.42 + 0.33 * (0.5 + 0.5 * n.y) + 0.62 * sun;
  },
  acceptTree(wx, wz, u, rnd) {
    const f = this.forest(wx, wz);
    if (Math.abs(u) < 9) return rnd < 0.05;
    return f > 0.45 ? rnd < 0.95 : rnd < 0.04;
  },
  terrainMaterial() { return detailMaterial(detailTexture(), 1); },
  roadMaterial: () => new THREE.MeshBasicMaterial({ map: roadTexture({ asphalt: '#3e3f44', edge: '#c9c9c2', dash: '#d9b948', noise: 30 }), color: 0xd8d8d8 }),
  scenery() {
    return [
      { geo: bakedTree('conifer', 1), mat: new THREE.MeshBasicMaterial({ vertexColors: true }), kind: 'tree', tint: [0xffffff, 0xe6f0e0, 0xd8e4d0] },
    ];
  },
  impostorVariants: () => [bakedTree('conifer', 1), bakedTree('tall', 2), bakedTree('conifer', 3), bakedTree('broad', 4)],
  backdrop: null,
};

function fbmLite(x, y) {
  // Small value-noise fBm, local so styles.js doesn't depend on route.js.
  const h = (ix, iy) => { let n = (ix * 374761393 + iy * 668265263) | 0; n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967295; };
  const sm = (t) => t * t * (3 - 2 * t);
  let sum = 0, amp = 0.5, norm = 0, fx = x, fy = y;
  for (let o = 0; o < 3; o++) {
    const xi = Math.floor(fx), yi = Math.floor(fy), xf = sm(fx - xi), yf = sm(fy - yi);
    const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
    sum += amp * (a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf);
    norm += amp; amp *= 0.5; fx *= 2.1; fy *= 2.1;
  }
  return sum / norm;
}

export const STYLES = [lowpoly, toon, neon, semi, real];
export const styleById = (id) => STYLES.find((s) => s.id === id) || lowpoly;
