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

export const STYLES = [lowpoly, toon, neon, semi];
export const styleById = (id) => STYLES.find((s) => s.id === id) || lowpoly;
