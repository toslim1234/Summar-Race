import * as THREE from "three";
import { G } from "../render/materials";
import { mulberry32, range } from "../core/rng";
import type { CarPhysics } from "./physics";
import { WHEEL, type CarModel } from "./model";

/**
 * Dust and tyre smoke. One instanced draw of camera-facing quads, animated entirely in the vertex
 * shader from a spawn position, an initial velocity and a birth time; the CPU only writes a ring
 * buffer when a wheel actually kicks something up. Coverage (alpha-to-coverage with MSAA, a
 * screen-fixed dither without) keeps the soft edges in the same visual language as the leaves.
 */

const VERT = /* glsl */ `
uniform float uTime;
uniform vec2 uWind;
in vec4 aP;   // xyz spawn point, w birth time
in vec4 aV;   // xyz initial velocity, w base size
in vec4 aK;   // x kind (0 dust, 1 smoke), y seed, z lifetime, w unused
out vec2 vQ;
out float vA;
out float vK;
void main() {
  float age = uTime - aP.w;
  float life = max(aK.z, 0.001);
  float k = clamp(age / life, 0.0, 1.0);
  vA = (age < 0.0 || age > life) ? 0.0 : smoothstep(0.0, 0.11, age) * (1.0 - k) * (1.0 - k);
  vec3 c = aP.xyz + aV.xyz * age;
  c.y += 0.42 * age * age;
  c.xz += uWind * age * (0.5 + aK.y * 0.2);
  float s = aV.w * (0.7 + 1.35 * k);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vQ = position.xy * 2.0;
  vK = aK.x;
  gl_Position = projectionMatrix * viewMatrix * vec4(c + (right * position.x + up * position.y) * s, 1.0);
  if (vA <= 0.001) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const FRAG = /* glsl */ `
uniform float uDither;
in vec2 vQ;
in float vA;
in float vK;
layout(location = 0) out vec4 gColor;
layout(location = 1) out vec4 gNormal;
const float BAYER4[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
void main() {
  float r = length(vQ);
  if (r > 1.0) discard;
  float a = vA * 0.66 * (1.0 - smoothstep(0.15, 1.0, r));
  if (uDither > 0.5) {
    ivec2 q = ivec2(gl_FragCoord.xy) & 3;
    if (a * 16.0 <= BAYER4[q.y * 4 + q.x] + 0.5) discard;
    a = 0.66;
  } else if (a < 0.012) discard;
  vec3 dust = vec3(0.79, 0.69, 0.52);
  vec3 smoke = vec3(0.74, 0.75, 0.73);
  gColor = vec4(mix(dust, smoke, vK) * (1.0 + vA * 0.15), a);
  gNormal = vec4(0.5, 0.5, 0.0, -1.0);
}`;

export class Dust {
  readonly mesh: THREE.Mesh;
  private readonly aP: THREE.InstancedBufferAttribute;
  private readonly aV: THREE.InstancedBufferAttribute;
  private readonly aK: THREE.InstancedBufferAttribute;
  private readonly p: Float32Array;
  private readonly v: Float32Array;
  private readonly k: Float32Array;
  private readonly r = mulberry32(2027);
  private readonly n: number;
  private readonly at = new THREE.Vector3();
  private cursor = 0;
  private credit = 0;

  constructor(n = 260) {
    this.n = n;
    this.p = new Float32Array(n * 4);
    this.v = new Float32Array(n * 4);
    this.k = new Float32Array(n * 4);
    // Birth times in the future keep every slot invisible until it is first used.
    for (let i = 0; i < n; i++) this.p[i * 4 + 3] = 1e6;
    const quad = new THREE.PlaneGeometry(1, 1);
    const g = new THREE.InstancedBufferGeometry();
    g.index = quad.index;
    g.setAttribute("position", quad.attributes.position);
    g.instanceCount = n;
    this.aP = new THREE.InstancedBufferAttribute(this.p, 4).setUsage(THREE.DynamicDrawUsage);
    this.aV = new THREE.InstancedBufferAttribute(this.v, 4).setUsage(THREE.DynamicDrawUsage);
    this.aK = new THREE.InstancedBufferAttribute(this.k, 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("aP", this.aP);
    g.setAttribute("aV", this.aV);
    g.setAttribute("aK", this.aK);
    const mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: { uTime: G.uTime, uWind: G.uWindDir, uDither: G.uDither },
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: THREE.DoubleSide,
      alphaToCoverage: true,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
  }

  private spawn(x: number, y: number, z: number, p: CarPhysics, smoke: boolean): void {
    const i = this.cursor++ % this.n;
    const j = i * 4;
    const r = this.r;
    this.p[j] = x + range(r, -0.14, 0.14);
    this.p[j + 1] = y + range(r, 0, 0.09);
    this.p[j + 2] = z + range(r, -0.14, 0.14);
    this.p[j + 3] = G.uTime.value;
    this.v[j] = p.vx * 0.13 + range(r, -1.1, 1.1);
    this.v[j + 1] = range(r, 0.25, 0.8);
    this.v[j + 2] = p.vz * 0.13 + range(r, -1.1, 1.1);
    this.v[j + 3] = smoke ? range(r, 0.3, 0.5) : range(r, 0.4, 0.75);
    this.k[j] = smoke ? 1 : 0;
    this.k[j + 1] = r();
    this.k[j + 2] = smoke ? range(r, 0.75, 1.15) : range(r, 1.1, 1.8);
    this.aP.needsUpdate = this.aV.needsUpdate = this.aK.needsUpdate = true;
  }

  /** Call after the car's world matrix has been updated. */
  update(dt: number, p: CarPhysics, model: CarModel): void {
    const speed = p.speed;
    const kind = p.surface.kind;
    const loose = kind === "dirt" || kind === "grass" || kind === "verge";
    const smoking = !loose && speed > 6 && (p.slip > 0.32 || p.handbrake > 0.45);
    let rate = 0;
    if (p.onGround && speed > 4 && loose) rate = Math.min(46, speed * 1.5 * (0.5 + p.surface.rough));
    if (p.onGround && smoking) rate = Math.min(26, speed * 0.8 * p.slip);
    if (!p.onGround && p.bump > 0.24) {
      rate = 30;
      for (const s of [-1, 1]) {
        this.at.set(s * WHEEL.track, 0.1, WHEEL.rear).applyMatrix4(model.root.matrixWorld);
        this.spawn(this.at.x, this.at.y, this.at.z, p, false);
      }
    }
    this.credit = Math.min(this.credit + rate * dt, 8);
    let n = 0;
    while (this.credit >= 1 && n < 8) {
      this.credit -= 1;
      n++;
      const s = this.cursor % 2 === 0 ? -1 : 1;
      this.at.set(s * WHEEL.track, 0.1, WHEEL.rear).applyMatrix4(model.root.matrixWorld);
      this.spawn(this.at.x, this.at.y, this.at.z, p, smoking);
    }
  }
}
