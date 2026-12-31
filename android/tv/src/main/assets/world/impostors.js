// SPDX-License-Identifier: GPL-3.0-or-later
// Impostor trees: each tree variant is rendered once into an atlas, then distant
// trees are drawn as camera-facing cards (two triangles each) that turn about
// their own vertical axis. Thousands of trees cost about what a few dozen
// modelled ones would.
import * as THREE from './vendor/three/three.module.js';

const CELL_W = 256, CELL_H = 512;     // atlas cell, in pixels
const FRAME_W = 8, FRAME_H = 16;      // world units the ortho camera frames per cell

export function buildImpostorAtlas(renderer, variants) {
  const n = variants.length;
  const rt = new THREE.WebGLRenderTarget(CELL_W * n, CELL_H, {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-FRAME_W / 2, FRAME_W / 2, FRAME_H, 0, -50, 50);
  cam.position.set(0, 0, 10);
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true });
  const prevTarget = renderer.getRenderTarget();
  const prevClear = renderer.getClearColor(new THREE.Color());
  const prevAlpha = renderer.getClearAlpha();
  const prevTone = renderer.toneMapping;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setRenderTarget(rt);
  renderer.setClearColor(0x2f4a2c, 0); // dark green with zero alpha, so mip edges don't halo white
  renderer.clear();
  rt.scissorTest = true;
  variants.forEach((geo, i) => {
    rt.viewport.set(i * CELL_W, 0, CELL_W, CELL_H);
    rt.scissor.set(i * CELL_W, 0, CELL_W, CELL_H);
    renderer.setRenderTarget(rt);
    const mesh = new THREE.Mesh(geo, mat);
    scene.add(mesh);
    renderer.render(scene, cam);
    scene.remove(mesh);
  });
  rt.scissorTest = false;
  rt.viewport.set(0, 0, CELL_W * n, CELL_H);
  renderer.setRenderTarget(prevTarget);
  renderer.setClearColor(prevClear, prevAlpha);
  renderer.toneMapping = prevTone;
  return { texture: rt.texture, count: n, target: rt };
}

const vertexShader = /* glsl */ `
  attribute vec3 offset;
  attribute vec2 size;
  attribute float variant;
  attribute vec3 tint;
  uniform float cells;
  varying vec2 vUv;
  varying vec3 vTint;
  #include <fog_pars_vertex>
  void main() {
    vec3 toCam = cameraPosition - offset;
    toCam.y = 0.0;
    vec3 right = normalize(vec3(toCam.z, 0.0, -toCam.x));
    vec3 world = offset + right * position.x * size.x + vec3(0.0, position.y * size.y, 0.0);
    vec4 mvPosition = viewMatrix * vec4(world, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    vUv = vec2((variant + uv.x) / cells, uv.y);
    vTint = tint;
    #include <fog_vertex>
  }`;

const fragmentShader = /* glsl */ `
  uniform sampler2D atlas;
  varying vec2 vUv;
  varying vec3 vTint;
  #include <fog_pars_fragment>
  void main() {
    vec4 c = texture2D(atlas, vUv);
    if (c.a < 0.5) discard;
    gl_FragColor = vec4(c.rgb * vTint, 1.0);
    #include <colorspace_fragment>
    #include <fog_fragment>
  }`;

let sharedMaterial = null;
function material(atlas) {
  if (sharedMaterial) return sharedMaterial;
  sharedMaterial = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { atlas: { value: null }, cells: { value: atlas.count } }]),
    vertexShader,
    fragmentShader,
    fog: true,
  });
  sharedMaterial.uniforms.atlas.value = atlas.texture;
  return sharedMaterial;
}

const card = (() => {
  const g = new THREE.PlaneGeometry(1, 1);
  g.translate(0, 0.5, 0);
  return g;
})();

const tints = [[1, 1, 1], [0.9, 0.97, 0.88], [0.82, 0.9, 0.8], [1.05, 1.02, 0.92]];

export function impostorMesh(atlas, list) {
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = card.index;
  geo.setAttribute('position', card.attributes.position);
  geo.setAttribute('uv', card.attributes.uv);
  const offset = new Float32Array(list.length * 3), size = new Float32Array(list.length * 2);
  const variant = new Float32Array(list.length), tint = new Float32Array(list.length * 3);
  list.forEach((t, i) => {
    offset.set([t.x, t.y - 0.3, t.z], i * 3);
    size.set([FRAME_W * t.scale, FRAME_H * t.scale], i * 2);
    variant[i] = Math.floor(t.pick * atlas.count) % atlas.count;
    tint.set(tints[Math.floor(t.rot * 7) % tints.length], i * 3);
  });
  geo.setAttribute('offset', new THREE.InstancedBufferAttribute(offset, 3));
  geo.setAttribute('size', new THREE.InstancedBufferAttribute(size, 2));
  geo.setAttribute('variant', new THREE.InstancedBufferAttribute(variant, 1));
  geo.setAttribute('tint', new THREE.InstancedBufferAttribute(tint, 3));
  geo.instanceCount = list.length;
  const mesh = new THREE.Mesh(geo, material(atlas));
  mesh.frustumCulled = false;
  return mesh;
}
