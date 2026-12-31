// SPDX-License-Identifier: GPL-3.0-or-later
// Real-trail renderer: draws a baked route pack (tools/routes/bake_route.py).
// Near terrain comes from an 8 m DEM corridor and aerial imagery, in 1 km tiles
// whose detail drops with distance; the horizon comes from a coarse 80 km square
// tiled the same way. Lighting from the real slopes is baked into vertex colours.
import * as THREE from './vendor/three/three.module.js';

export const TRAIL_STYLE = {
  id: 'trail',
  name: 'Real trail',
  blurb: 'Real elevation and aerial imagery',
  near: 1,
  far: 60000,
  terrainDetail: 1,
  treesPerChunk: 0,
  rocksPerChunk: 0,
  backdrop: null,
  setup(scene, renderer) {
    scene.background = new THREE.Color(0xc9d7e4);
    scene.fog = new THREE.FogExp2(0xc9d7e4, 0.000022);
    renderer.toneMapping = THREE.NoToneMapping;
  },
  terrainMaterial: () => null,
  roadMaterial: () => null,
  scenery: () => [],
};

class TrailRoute {
  constructor(meta) {
    this.step = meta.step;
    this.length = meta.length;
    const p = meta.points;
    this.x = Float32Array.from(p, (q) => q[0]);
    this.z = Float32Array.from(p, (q) => q[1]);
    this.e = Float32Array.from(p, (q) => q[2]);
    this.n = p.length;
  }

  idx(s) {
    const f = Math.min(this.n - 1.001, Math.max(0, s / this.step));
    const i = Math.floor(f);
    return [i, f - i];
  }

  elevation(s) {
    const [i, t] = this.idx(s);
    return this.e[i] + (this.e[i + 1] - this.e[i]) * t;
  }

  grade(s) {
    return (this.elevation(s + 15) - this.elevation(s - 15)) / 30;
  }

  at(s) {
    const [i, t] = this.idx(s);
    const a = Math.max(0, i - 3), b = Math.min(this.n - 1, i + 4);
    const dx = this.x[b] - this.x[a], dz = this.z[b] - this.z[a];
    const len = Math.hypot(dx, dz) || 1;
    return {
      x: this.x[i] + (this.x[i + 1] - this.x[i]) * t,
      z: this.z[i] + (this.z[i + 1] - this.z[i]) * t,
      e: this.elevation(s),
      th: Math.atan2(dz, dx),
      // Unit normal to the rider's left (x east, z south: left of east is north, -z).
      nx: dz / len, nz: -dx / len,
    };
  }
}

function detailTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const img = g.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 128 + (Math.random() - 0.5) * 60;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  for (let k = 0; k < 900; k++) {
    g.fillStyle = Math.random() < 0.5 ? 'rgba(70,70,70,0.35)' : 'rgba(190,190,190,0.35)';
    const r = 1 + Math.random() * 3;
    g.beginPath(); g.arc(Math.random() * 256, Math.random() * 256, r, 0, Math.PI * 2); g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function roadTexture() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#3d3b3a'; g.fillRect(0, 0, 128, 256);
  const img = g.getImageData(0, 0, 128, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 26;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  g.fillStyle = '#d9d6cc'; g.fillRect(5, 0, 3, 256); g.fillRect(120, 0, 3, 256);
  g.fillStyle = '#d8b13f'; g.fillRect(60, 0, 3, 256); g.fillRect(65, 0, 3, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

// Terrain material: imagery x baked slope light, plus a grain texture near the
// camera. far=true pushes the horizon terrain down wherever near tiles cover it.
function terrainMaterial(map, detail, opts) {
  const m = new THREE.MeshBasicMaterial({ map, vertexColors: true });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.detailMap = { value: detail };
    shader.uniforms.nearBox = { value: opts.nearBox || new THREE.Vector4() };
    shader.uniforms.camXZ = opts.camXZ;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec2 vWorldXZ;
        uniform vec4 nearBox;
        uniform vec2 camXZ;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldXZ = wp.xz;
        ${opts.far ? `
        float inside = step(nearBox.x, wp.x) * step(wp.x, nearBox.z) * step(nearBox.y, wp.z) * step(wp.z, nearBox.w);
        float d = distance(wp.xz, camXZ);
        transformed.y -= 3000.0 * inside * (1.0 - smoothstep(2450.0, 2750.0, d));` : ''}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vWorldXZ;
        uniform sampler2D detailMap;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        float fade = smoothstep(12.0, 180.0, vFogDepth);
        vec3 dt = texture2D(detailMap, vWorldXZ / 2.5).rgb * texture2D(detailMap, vWorldXZ / 23.0).rgb * 4.0;
        diffuseColor.rgb *= mix(dt, vec3(1.0), fade);`);
  };
  return m;
}

// A height grid drawn as square tiles whose vertex stride grows with distance.
class TiledTerrain {
  constructor(grid, img, material, lods, tileCells, sun, group) {
    Object.assign(this, { grid, img, material, lods, tileCells, sun, group });
    this.tiles = new Map();
    this.tx = Math.ceil((grid.w - 1) / tileCells);
    this.tz = Math.ceil((grid.h - 1) / tileCells);
    this.flatLight = 0.78 + 0.35 * sun.y;
  }

  height(ix, iz) {
    const g = this.grid;
    ix = Math.min(g.w - 1, Math.max(0, ix)); iz = Math.min(g.h - 1, Math.max(0, iz));
    return (g.data[iz * g.w + ix] - 10000) / 10;
  }

  lodFor(tx, tz, cx, cz) {
    const g = this.grid, size = this.tileCells * g.res;
    const minX = g.x0 + tx * size, minZ = g.z0 + tz * size;
    const dx = Math.max(minX - cx, 0, cx - (minX + size));
    const dz = Math.max(minZ - cz, 0, cz - (minZ + size));
    const d = Math.hypot(dx, dz);
    for (const [maxD, stride] of this.lods) if (d < maxD) return stride;
    return 0;
  }

  build(tx, tz, stride) {
    const g = this.grid, img = this.img, cells = this.tileCells;
    const ix0 = tx * cells, iz0 = tz * cells;
    const n = Math.floor(cells / stride) + 1;
    const skirt = 4 * (n - 1);
    const count = n * n + skirt * 2;
    const pos = new Float32Array(count * 3), uv = new Float32Array(count * 2), col = new Float32Array(count * 3);
    const imgW = img.w * img.res, imgH = img.h * img.res;
    const sun = this.sun, flat = this.flatLight;
    const put = (i, ix, iz, drop) => {
      const x = g.x0 + ix * g.res, z = g.z0 + iz * g.res;
      const h = this.height(ix, iz);
      pos[i * 3] = x; pos[i * 3 + 1] = h - drop; pos[i * 3 + 2] = z;
      uv[i * 2] = (x - img.x0) / imgW; uv[i * 2 + 1] = 1 - (z - img.z0) / imgH;
      const sx = (this.height(ix + stride, iz) - this.height(ix - stride, iz)) / (2 * stride * g.res);
      const sz = (this.height(ix, iz + stride) - this.height(ix, iz - stride)) / (2 * stride * g.res);
      const inv = 1 / Math.hypot(sx, 1, sz);
      const ndl = Math.max(0, (-sx * sun.x + sun.y - sz * sun.z) * inv);
      const light = Math.min(1.25, (0.78 + 0.35 * ndl) / flat);
      col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = light;
    };
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) put(r * n + c, ix0 + c * stride, iz0 + r * stride, 0);
    // Skirts: a strip hanging below each edge hides cracks between detail levels.
    const edge = [];
    for (let c = 0; c < n - 1; c++) edge.push([c, 0]);
    for (let r = 0; r < n - 1; r++) edge.push([n - 1, r]);
    for (let c = n - 1; c > 0; c--) edge.push([c, n - 1]);
    for (let r = n - 1; r > 0; r--) edge.push([0, r]);
    const base = n * n;
    edge.forEach(([c, r], k) => {
      put(base + k, ix0 + c * stride, iz0 + r * stride, 0);
      put(base + skirt + k, ix0 + c * stride, iz0 + r * stride, 25 + 6 * stride);
    });
    const index = [];
    for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) {
      const a = r * n + c, b = a + 1, d = a + n, e = d + 1;
      index.push(a, d, b, b, d, e); // counter-clockwise seen from above
    }
    for (let k = 0; k < skirt; k++) {
      const a = base + k, b = base + (k + 1) % skirt, a2 = a + skirt, b2 = b + skirt;
      index.push(a, a2, b, b, a2, b2, a, b, a2, b, b2, a2); // both windings: skirts face either way
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(index);
    geo.computeBoundingSphere();
    return new THREE.Mesh(geo, this.material);
  }

  update(cx, cz, budget) {
    for (let tz = 0; tz < this.tz; tz++) {
      for (let tx = 0; tx < this.tx; tx++) {
        const key = tz * 1000 + tx;
        const want = this.lodFor(tx, tz, cx, cz);
        const have = this.tiles.get(key);
        if (have && have.stride === want) continue;
        if (!want) {
          if (have) { this.group.remove(have.mesh); have.mesh.geometry.dispose(); this.tiles.delete(key); }
          continue;
        }
        if (budget <= 0) continue;
        budget--;
        const mesh = this.build(tx, tz, want);
        if (have) { this.group.remove(have.mesh); have.mesh.geometry.dispose(); }
        this.group.add(mesh);
        this.tiles.set(key, { stride: want, mesh });
      }
    }
    return budget;
  }

  get triangles() { let t = 0; for (const v of this.tiles.values()) t += v.mesh.geometry.index.count / 3; return t; }
}

function skyDome(sun) {
  const mat = new THREE.ShaderMaterial({
    uniforms: { sunDir: { value: sun.clone() } },
    vertexShader: `varying vec3 vDir;
      void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec3 vDir; uniform vec3 sunDir;
      void main() {
        float h = max(vDir.y, 0.0);
        vec3 zenith = vec3(0.16, 0.38, 0.72), horizon = vec3(0.79, 0.85, 0.90);
        vec3 col = mix(horizon, zenith, pow(h, 0.42));
        float sd = max(dot(normalize(vDir), sunDir), 0.0);
        col += vec3(1.0, 0.92, 0.78) * (pow(sd, 6.0) * 0.18 + pow(sd, 64.0) * 0.35) + vec3(1.0) * smoothstep(0.9993, 0.9997, sd);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide, depthWrite: false, fog: false,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(55000, 32, 16), mat);
  m.renderOrder = -1;
  return m;
}

function roadMesh(route) {
  const n = route.n, half = 4.6;
  const pos = new Float32Array(n * 2 * 3), uv = new Float32Array(n * 2 * 2);
  for (let i = 0; i < n; i++) {
    const p = route.at(i * route.step);
    for (let side = 0; side < 2; side++) {
      const u = side ? -half : half, k = i * 2 + side;
      pos[k * 3] = p.x + p.nx * u; pos[k * 3 + 1] = p.e + 0.12; pos[k * 3 + 2] = p.z + p.nz * u;
      uv[k * 2] = side; uv[k * 2 + 1] = i * route.step / 14;
    }
  }
  const index = [];
  for (let i = 0; i < n - 1; i++) { const a = i * 2; index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(index);
  const mat = new THREE.MeshBasicMaterial({ map: roadTexture(), color: 0xe0dcd6, side: THREE.DoubleSide });
  return new THREE.Mesh(geo, mat);
}

export async function loadTrail(id, scene, renderer) {
  const base = `routes/${id}/`;
  const meta = await (await fetch(base + 'route.json')).json();
  const [nearData, farData] = await Promise.all(['near_height.bin', 'far_height.bin']
    .map((f) => fetch(base + f).then((r) => r.arrayBuffer()).then((b) => new Uint16Array(b))));
  const loader = new THREE.TextureLoader();
  const [nearTex, farTex] = await Promise.all([loader.loadAsync(base + 'near_img.jpg'), loader.loadAsync(base + 'far_img.jpg')]);
  for (const t of [nearTex, farTex]) {
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  }

  const az = THREE.MathUtils.degToRad(meta.sun.azimuth), el = THREE.MathUtils.degToRad(meta.sun.elevation);
  const sun = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();

  const group = new THREE.Group();
  scene.add(group);
  const detail = detailTexture();
  const camXZ = { value: new THREE.Vector2() };
  const nm = meta.near;
  const nearGrid = { data: nearData, w: nm.w, h: nm.h, res: nm.res, x0: nm.x0, z0: nm.z0 };
  const nearImg = { w: nm.img.w, h: nm.img.h, res: nm.img.res, x0: nm.x0, z0: nm.z0 };
  const fm = meta.far;
  const farGrid = { data: farData, w: fm.n, h: fm.n, res: fm.res, x0: fm.x0, z0: fm.z0 };
  const farImg = { w: 1, h: 1, res: fm.res * (fm.n - 1), x0: fm.x0, z0: fm.z0 };
  const margin = 4 * nm.res;
  const nearBox = new THREE.Vector4(nm.x0 + margin, nm.z0 + margin, nm.x0 + (nm.w - 1) * nm.res - margin, nm.z0 + (nm.h - 1) * nm.res - margin);

  const near = new TiledTerrain(nearGrid, nearImg, terrainMaterial(nearTex, detail, { camXZ }),
    [[450, 1], [1300, 2], [2800, 4]], 128, sun, group);
  const far = new TiledTerrain(farGrid, farImg, terrainMaterial(farTex, detail, { far: true, nearBox, camXZ }),
    [[4000, 1], [14000, 2], [60000, 4]], 80, sun, group);

  const route = new TrailRoute(meta);
  group.add(roadMesh(route));
  const sky = skyDome(sun);
  scene.add(sky);

  let timer = 0;
  return {
    route,
    meta,
    update(camera, dt = 0, force = false) {
      sky.position.copy(camera.position);
      camXZ.value.set(camera.position.x, camera.position.z);
      timer += dt;
      if (!force && timer < 0.2) return;
      timer = 0;
      const budget = force ? Infinity : 2;
      const left = near.update(camera.position.x, camera.position.z, budget);
      far.update(camera.position.x, camera.position.z, force ? Infinity : Math.max(0, left));
    },
    stats() { return { nearTiles: near.tiles.size, farTiles: far.tiles.size }; },
  };
}
