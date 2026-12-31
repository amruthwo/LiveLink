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
        varying float vWorldY;
        varying vec3 vN;
        attribute vec3 terrN;
        uniform vec4 nearBox;
        uniform vec2 camXZ;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldXZ = wp.xz;
        vWorldY = wp.y;
        vN = terrN;
        ${opts.far ? `
        float inside = step(nearBox.x, wp.x) * step(wp.x, nearBox.z) * step(nearBox.y, wp.z) * step(wp.z, nearBox.w);
        float d = distance(wp.xz, camXZ);
        transformed.y -= 3000.0 * inside * (1.0 - smoothstep(2450.0, 2750.0, d));` : ''}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vWorldXZ;
        varying float vWorldY;
        varying vec3 vN;
        uniform sampler2D detailMap;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        // Steep faces: aerial photos smear down cliffs, so draw layered sandstone
        // in the photo's average colour instead.
        float steep = 1.0 - smoothstep(0.6, 0.82, vN.y);
        if (steep > 0.0) {
          float wa = abs(vN.x) + 0.001, wb = abs(vN.z) + 0.001;
          float n1 = (texture2D(detailMap, vec2(vWorldXZ.y * 0.05, vWorldY * 0.35)).r * wa +
                      texture2D(detailMap, vec2(vWorldXZ.x * 0.05, vWorldY * 0.35)).r * wb) / (wa + wb);
          float bands = 0.5 + 0.5 * sin(vWorldY * 1.7 + n1 * 5.0);
          float layer = 0.5 + 0.5 * sin(vWorldY * 0.21 + n1 * 1.5);
          // Keep the photo's hue but not its baked-in shadows: our sun lights the rock.
          vec3 photo = texture2D(map, vMapUv, 4.0).rgb;
          float lum = dot(photo, vec3(0.3, 0.55, 0.15));
          float shadowed = 1.0 - smoothstep(0.12, 0.38, lum);
          vec3 base = mix(photo / max(lum, 0.03) * 0.42, vec3(0.62, 0.40, 0.29), 0.3 + 0.6 * shadowed);
          vec3 rock = base * (0.78 + 0.32 * bands) * (0.86 + 0.26 * layer) * (0.8 + 0.45 * n1);
          diffuseColor.rgb = mix(diffuseColor.rgb, rock, steep);
        }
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
    const pos = new Float32Array(count * 3), uv = new Float32Array(count * 2), col = new Float32Array(count * 3), nrm = new Float32Array(count * 3);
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
      nrm[i * 3] = -sx * inv; nrm[i * 3 + 1] = inv; nrm[i * 3 + 2] = -sz * inv;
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
    geo.setAttribute('terrN', new THREE.BufferAttribute(nrm, 3));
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
      pos[k * 3] = p.x + p.nx * u; pos[k * 3 + 1] = p.e + 0.02; pos[k * 3 + 2] = p.z + p.nz * u;
      uv[k * 2] = side; uv[k * 2 + 1] = i * route.step / 14;
    }
  }
  const index = [];
  for (let i = 0; i < n - 1; i++) { const a = i * 2; index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(index);
  const mat = new THREE.MeshBasicMaterial({ map: roadTexture(), color: 0xe0dcd6, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  geo.computeBoundingSphere();
  return new THREE.Mesh(geo, mat);
}

function gravelTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const img = g.createImageData(128, 128);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 150 + (Math.random() - 0.5) * 90;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// Verge: finely sampled ground either side of the road, baked so it never rises
// into the road. A gravel shoulder, then cut slopes blending into the terrain.
function buildVerge(route, U, verge, vcol, terrainMat, sun, nearImg) {
  const K = U.length, CH = 100;       // 100 samples = 500 m per mesh, for culling
  const shoulderEnd = U.indexOf(6.2);
  const gravel = new THREE.MeshBasicMaterial({ map: gravelTexture(), vertexColors: true });
  const meshes = [];
  const imgW = nearImg.w * nearImg.res, imgH = nearImg.h * nearImg.res;
  for (let c0 = 0; c0 < route.n - 1; c0 += CH) {
    const c1 = Math.min(route.n - 1, c0 + CH);
    const rows = c1 - c0 + 1;
    for (const part of ['shoulder', 'slope']) {
      const k0 = part === 'shoulder' ? 0 : shoulderEnd, k1 = part === 'shoulder' ? shoulderEnd : K - 1;
      const cols = k1 - k0 + 1;
      const pos = [], uv = [], col = [], index = [];
      for (let side = 0; side < 2; side++) {
        const sg = side ? -1 : 1, base = pos.length / 3;
        const last = new Float32Array(cols * 3).fill(NaN);
        for (let r = 0; r < rows; r++) {
          const i = c0 + r, p = route.at(i * route.step);
          const tx = -p.nz, tz = p.nx;       // travel direction
          for (let k = k0; k <= k1; k++) {
            const u = U[k] * sg;
            let x = p.x + p.nx * u, z = p.z + p.nz * u, y = route.e[i] + verge[(i * 2 + side) * K + k] / 10;
            // Inside a tight bend the outer verge points would run backwards and
            // fold over; hold them where they were instead.
            const L = (k - k0) * 3;
            if (!Number.isNaN(last[L]) && (x - last[L]) * tx + (z - last[L + 2]) * tz < 0.3) {
              x = last[L]; y = last[L + 1]; z = last[L + 2];
            }
            last[L] = x; last[L + 1] = y; last[L + 2] = z;
            pos.push(x, y, z);
            if (part === 'shoulder') {
              uv.push(U[k] / 3, i * route.step / 3);
              const o = (i * 2 + side) * 3;
              // Half photo colour (sampled beside the road), half dusty tan, so a
              // river or a car in the photo can't tint the gravel.
              col.push(vcol[o] / 420 + 0.36, vcol[o + 1] / 420 + 0.29, vcol[o + 2] / 420 + 0.23);
            } else {
              uv.push((x - nearImg.x0) / imgW, 1 - (z - nearImg.z0) / imgH);
            }
          }
        }
        for (let r = 0; r < rows - 1; r++) for (let k = 0; k < cols - 1; k++) {
          const a = base + r * cols + k, b = a + 1, d = a + cols, e = d + 1;
          // Facing up on both sides: winding flips with the side.
          if (side === 0) index.push(a, b, d, b, e, d); else index.push(a, d, b, b, d, e);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(index);
      geo.computeVertexNormals();
      if (part === 'shoulder') {
        geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      } else {
        const nrm = geo.attributes.normal.array, light = new Float32Array(nrm.length);
        const flat = 0.78 + 0.35 * sun.y;
        for (let v = 0; v < nrm.length; v += 3) {
          if (nrm[v + 1] < 0) { nrm[v] *= -1; nrm[v + 1] *= -1; nrm[v + 2] *= -1; }
          const ndl = Math.max(0, nrm[v] * sun.x + nrm[v + 1] * sun.y + nrm[v + 2] * sun.z);
          light[v] = light[v + 1] = light[v + 2] = Math.min(1.25, (0.78 + 0.35 * ndl) / flat);
        }
        geo.setAttribute('color', new THREE.BufferAttribute(light, 3));
        geo.setAttribute('terrN', new THREE.BufferAttribute(nrm, 3));
      }
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, part === 'shoulder' ? gravel : terrainMat);
      mesh.userData.s = ((c0 + c1) / 2) * route.step;
      meshes.push(mesh);
    }
  }
  return meshes;
}

function waterMaterial(noise, sun) {
  return new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      time: { value: 0 }, noise: { value: null }, sunDir: { value: sun.clone() },
    }]),
    vertexShader: `
      #include <common>
      #include <fog_pars_vertex>
      varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      #include <common>
      #include <fog_pars_fragment>
      uniform float time; uniform sampler2D noise; uniform vec3 sunDir;
      varying vec3 vWorld;
      float hgt(vec2 p) { return texture2D(noise, p).r; }
      vec2 grad(vec2 p) {
        const float e = 0.006;
        return vec2(hgt(p + vec2(e, 0.0)) - hgt(p - vec2(e, 0.0)), hgt(p + vec2(0.0, e)) - hgt(p - vec2(0.0, e)));
      }
      void main() {
        vec2 g = grad(vWorld.xz / 21.0 + vec2(time * 0.012, time * 0.007))
               + 0.6 * grad(vWorld.xz / 6.0 - vec2(time * 0.02, -time * 0.011));
        vec3 N = normalize(vec3(-g.x * 1.6, 1.0, -g.y * 1.6));
        vec3 V = normalize(cameraPosition - vWorld);
        float fres = 0.03 + 0.97 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
        vec3 R = reflect(-V, N);
        float h = max(R.y, 0.0);
        vec3 sky = mix(vec3(0.79, 0.85, 0.90), vec3(0.16, 0.38, 0.72), pow(h, 0.42));
        vec3 deep = vec3(0.24, 0.24, 0.16);
        vec3 col = mix(deep, sky, clamp(fres, 0.0, 0.85));
        col += vec3(1.0, 0.95, 0.85) * pow(max(dot(R, sunDir), 0.0), 140.0) * 1.4;
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
    fog: true,
  });
}

// River surface: tiles of flat-ish quads wherever the bake found water.
function buildWater(data, grid, mat) {
  const meshes = [], T = 128, S = 2;
  const lvl = (ix, iz) => { const v = data[iz * grid.w + ix]; return v ? (v - 10000) / 10 : NaN; };
  for (let tz = 0; tz < grid.h - 1; tz += T) for (let tx = 0; tx < grid.w - 1; tx += T) {
    const pos = [], index = [];
    for (let iz = tz; iz < Math.min(grid.h - 1 - S, tz + T); iz += S) for (let ix = tx; ix < Math.min(grid.w - 1 - S, tx + T); ix += S) {
      const c = [lvl(ix, iz), lvl(ix + S, iz), lvl(ix, iz + S), lvl(ix + S, iz + S)];
      if (c.some(Number.isNaN)) continue;
      const b = pos.length / 3, x = grid.x0 + ix * grid.res, z = grid.z0 + iz * grid.res, d = S * grid.res;
      pos.push(x, c[0], z, x + d, c[1], z, x, c[2], z + d, x + d, c[3], z + d);
      index.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
    if (!index.length) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(index);
    geo.computeBoundingSphere();
    meshes.push(new THREE.Mesh(geo, mat));
  }
  return meshes;
}

function shade(geo, sun, tint = (y) => 1) {
  geo.computeVertexNormals();
  const n = geo.attributes.normal, p = geo.attributes.position, col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const ndl = Math.max(0, n.getX(i) * sun.x + n.getY(i) * sun.y + n.getZ(i) * sun.z);
    const l = (0.55 + 0.65 * ndl) * tint(p.getY(i), i);
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = l;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function vegGeometries(sun) {
  const bush = new THREE.IcosahedronGeometry(1, 0);
  bush.scale(1.25, 0.7, 1.25); bush.translate(0, 0.45, 0);
  shade(bush, sun, (y) => 0.7 + 0.5 * y);

  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.035, 0.06, 0.45, 5, 1, true).toNonIndexed();
  trunk.translate(0, 0.22, 0);
  shade(trunk, sun, () => 0.35);
  parts.push(trunk);
  for (const [x, y, z, r] of [[0, 0.62, 0, 0.36], [0.2, 0.5, 0.1, 0.27], [-0.18, 0.52, -0.08, 0.28], [0.05, 0.8, -0.05, 0.24]]) {
    const b = new THREE.IcosahedronGeometry(r, 0);
    b.scale(1, 0.85, 1); b.translate(x, y, z);
    shade(b, sun, (yy) => 0.7 + 0.45 * yy);
    parts.push(b);
  }
  const tree = mergeGeos(parts);

  const rock = new THREE.DodecahedronGeometry(1, 0);
  const rp = rock.attributes.position;
  for (let i = 0; i < rp.count; i++) {
    const k = 0.8 + 0.4 * Math.abs(Math.sin(i * 12.9898 + rp.getX(i) * 7.1));
    rp.setXYZ(i, rp.getX(i) * k, rp.getY(i) * k * 0.62, rp.getZ(i) * k);
  }
  rock.translate(0, 0.25, 0);
  shade(rock, sun);
  return [bush, tree, rock];
}

function mergeGeos(list) {
  let n = 0;
  for (const g of list) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  let o = 0;
  for (const g of list) {
    pos.set(g.attributes.position.array, o * 3);
    col.set(g.attributes.color.array, o * 3);
    o += g.attributes.position.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  return geo;
}

// Vegetation and boulders, grouped by 200 m of route and built near the rider.
class Placements {
  constructor(data, sun, group) {
    this.group = group;
    this.geos = vegGeometries(sun);
    this.mat = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.chunks = new Map();
    this.byChunk = new Map();
    for (let i = 0; i < data.length; i += 9) {
      const k = Math.floor(data[i + 8] / 40);
      if (!this.byChunk.has(k)) this.byChunk.set(k, []);
      this.byChunk.get(k).push(i);
    }
    this.data = data;
  }

  build(k) {
    const d = this.data, list = this.byChunk.get(k) || [];
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3(), c = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0);
    const meshes = [];
    for (let kind = 0; kind < 3; kind++) {
      const items = list.filter((i) => d[i + 3] === kind);
      if (!items.length) continue;
      const mesh = new THREE.InstancedMesh(this.geos[kind], this.mat, items.length);
      items.forEach((i, j) => {
        const s = d[i + 4], spin = (i * 0.618) % 6.283;
        q.setFromAxisAngle(up, spin);
        if (kind === 2) sc.set(s * (0.8 + (i % 7) / 10), s * (0.7 + (i % 5) / 10), s * (0.8 + (i % 3) / 5));
        else sc.set(s * (0.85 + (i % 4) / 10), s, s * (0.85 + (i % 3) / 10));
        ps.set(d[i], d[i + 2], d[i + 1]);
        m.compose(ps, q, sc);
        mesh.setMatrixAt(j, m);
        const boost = kind === 2 ? 1.15 : 1.25;
        c.setRGB(Math.min(1, d[i + 5] * boost), Math.min(1, d[i + 6] * boost), Math.min(1, d[i + 7] * boost), THREE.SRGBColorSpace);
        mesh.setColorAt(j, c);
      });
      mesh.computeBoundingSphere();
      meshes.push(mesh);
      this.group.add(mesh);
    }
    return meshes;
  }

  update(sampleIndex, budget = 2) {
    const k0 = Math.floor(sampleIndex / 40);
    const want = new Set();
    for (let k = k0 - 1; k <= k0 + 6; k++) want.add(k);   // ~200 m behind, ~1.2 km ahead
    for (const [k, meshes] of this.chunks) if (!want.has(k)) {
      for (const mesh of meshes) { this.group.remove(mesh); mesh.dispose(); }
      this.chunks.delete(k);
    }
    for (const k of want) if (!this.chunks.has(k) && budget-- > 0) this.chunks.set(k, this.build(k));
  }

  get count() { let n = 0; for (const ms of this.chunks.values()) for (const m of ms) n += m.count; return n; }
}

// White roadside delineator posts with amber reflectors, every 50 m on the right.
function buildPosts(route, U, verge, sun) {
  const K = U.length, parts = [];
  const post = new THREE.BoxGeometry(0.09, 1.05, 0.05).toNonIndexed();
  post.translate(0, 0.52, 0);
  const py = post.attributes.position;
  shade(post, sun, (y) => (y > 0.82 && y < 0.98 ? 0.0 : 1.05));
  const pc = post.attributes.color;
  for (let i = 0; i < py.count; i++) if (py.getY(i) > 0.82 && py.getY(i) < 0.98) pc.setXYZ(i, 1.0, 0.62, 0.1);
  for (let i = 10; i < route.n - 10; i += 10) {
    const p = route.at(i * route.step), u = -5.8;
    const g = post.clone();
    g.rotateY(-p.th);
    g.translate(p.x + p.nx * u, route.e[i] + verge[(i * 2 + 1) * K + 1] / 10, p.z + p.nz * u);
    parts.push(g);
  }
  return new THREE.Mesh(mergeGeos(parts), new THREE.MeshBasicMaterial({ vertexColors: true }));
}

export async function loadTrail(id, scene, renderer) {
  const base = `routes/${id}/`;
  const meta = await (await fetch(base + 'route.json')).json();
  const bin = (f) => fetch(base + f).then((r) => r.arrayBuffer());
  const [nearData, farData, waterData, vergeData, vergeCol, vegData] = await Promise.all([
    bin('near_height.bin').then((b) => new Uint16Array(b)), bin('far_height.bin').then((b) => new Uint16Array(b)),
    bin('water.bin').then((b) => new Uint16Array(b)), bin('verge.bin').then((b) => new Int16Array(b)),
    bin('verge_col.bin').then((b) => new Uint8Array(b)), bin('veg.bin').then((b) => new Float32Array(b))]);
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

  const nearMat = terrainMaterial(nearTex, detail, { camXZ });
  const near = new TiledTerrain(nearGrid, nearImg, nearMat,
    [[450, 1], [1300, 2], [2800, 4]], 128, sun, group);
  const far = new TiledTerrain(farGrid, farImg, terrainMaterial(farTex, detail, { far: true, nearBox, camXZ }),
    [[4000, 1], [14000, 2], [60000, 4]], 80, sun, group);

  const route = new TrailRoute(meta);
  group.add(roadMesh(route));
  const vergeMeshes = buildVerge(route, meta.verge.offsets, vergeData, vergeCol, nearMat, sun, nearImg);
  for (const m of vergeMeshes) group.add(m);
  group.add(buildPosts(route, meta.verge.offsets, vergeData, sun));
  const waterMat = waterMaterial(detail, sun);
  waterMat.uniforms.noise.value = detail;
  for (const m of buildWater(waterData, nearGrid, waterMat)) group.add(m);
  const plants = new Placements(vegData, sun, group);
  const sky = skyDome(sun);
  scene.add(sky);

  let lastSample = 0;
  function sampleNear(x, z) {
    // Search near the last match: the rider only moves forward a little at a time.
    let best = lastSample, bd = Infinity;
    const lo = Math.max(0, lastSample - 400), hi = Math.min(route.n - 1, lastSample + 400);
    for (let i = lo; i <= hi; i++) {
      const d = (route.x[i] - x) ** 2 + (route.z[i] - z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (bd > 400 * 400) { for (let i = 0; i < route.n; i++) { const d = (route.x[i] - x) ** 2 + (route.z[i] - z) ** 2; if (d < bd) { bd = d; best = i; } } }
    return (lastSample = best);
  }
  let timer = 0;
  return {
    route,
    meta,
    update(camera, dt = 0, force = false) {
      sky.position.copy(camera.position);
      waterMat.uniforms.time.value += dt;
      camXZ.value.set(camera.position.x, camera.position.z);
      timer += dt;
      if (!force && timer < 0.2) return;
      timer = 0;
      const si = sampleNear(camera.position.x, camera.position.z);
      for (const m of vergeMeshes) m.visible = Math.abs(m.userData.s - si * route.step) < 3500;
      plants.update(si, force ? Infinity : 1);
      const budget = force ? Infinity : 2;
      const left = near.update(camera.position.x, camera.position.z, budget);
      far.update(camera.position.x, camera.position.z, force ? Infinity : Math.max(0, left));
    },
    stats() { return { nearTiles: near.tiles.size, farTiles: far.tiles.size, plants: plants.count }; },
  };
}
