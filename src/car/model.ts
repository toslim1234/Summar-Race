import * as THREE from "three";
import { ID, M, box, cyl, merge, prep, xf } from "../world/geo";
import { uberWith } from "../render/materials";
import { LAYER_REFLECT, LAYER_SHADOW, onLayers } from "../render/lightpasses";

type Geo = THREE.BufferGeometry;

/**
 * The rally coupé, built the same way as the rest of the world: flat-shaded procedural meshes
 * with vertex colours and the shared uber toon material. Every part of the car that does not move
 * relative to the body is merged into a single draw call; the four wheels are separate so they can
 * spin, steer and travel on their suspension.
 *
 * Local frame: +Z is the tail, -Z the nose (the car drives toward -Z at yaw 0, like the bicycle),
 * +X the driver's right, +Y up. The root sits on the ground plane at the centre of the wheelbase.
 */

export interface CarVisual {
  /** Smoothed steering input, -1 (right) … 1 (left). */
  steer: number;
  /** Wheel rotation, radians (already distance / radius). */
  spin: number;
  /** Forward speed, m/s: drives the spoke motion blur. */
  speed: number;
  /** Body pitch from the terrain + suspension, radians (+ = nose up). */
  pitch: number;
  /** Body roll, radians (+ = right side up). */
  roll: number;
  /** Vertical body offset from suspension squat, metres. */
  squat: number;
  /** Per-wheel ground offset from the body centre (FL, FR, RL, RR), metres. */
  wheels: [number, number, number, number];
  /** 0…1 brake light brightness. */
  brake: number;
  /** 0…1 reverse light. */
  reverse: number;
  /** 0…1 headlight glow (night). */
  lamp: number;
  /** 0…1 damage: scuffed, dulled paint (see uDamage in the toon shader). */
  damage: number;
}

export const WHEEL = {
  radius: 0.35,
  width: 0.25,
  front: -1.24,
  rear: 1.31,
  track: 0.79,
  rest: 0.35,
} as const;

/** Body paint / livery colours, shared with the HUD and the race class. */
export const LIVERY = {
  paint: "#eadfc6",
  paintDark: "#d8c9a8",
  stripe: "#2f6f8f",
  accent: "#c8402f",
  trim: "#26282b",
  glass: "#7c9ba0",
  chrome: "#d9d4c6",
} as const;

// ------------------------------------------------------------------ helpers

/** Extrude a side profile (x = along the car, y = height) across the car's width. */
function profile(points: readonly [number, number][], width: number, color: string, mat: number, bevel = 0.035): Geo {
  const s = new THREE.Shape();
  s.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) s.lineTo(points[i][0], points[i][1]);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: width,
    bevelEnabled: bevel > 0,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 2,
    curveSegments: 3,
    steps: 1,
  });
  g.translate(0, 0, -width / 2);
  g.rotateY(-Math.PI / 2);
  g.computeVertexNormals();
  return prep(g, color, mat);
}

/** Interpolate the top edge of a profile at a given z. */
function topAt(points: readonly [number, number][], z: number): number {
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i], [x1, y1] = points[i + 1];
    if ((z >= x0 && z <= x1) || (z <= x0 && z >= x1)) {
      const t = Math.abs(x1 - x0) < 1e-6 ? 0 : (z - x0) / (x1 - x0);
      return y0 + (y1 - y0) * t;
    }
  }
  return 0.8;
}

/** Thin ribbon that follows a height function: the racing stripe over the bonnet and boot. */
function stripe(z0: number, z1: number, halfW: number, yAt: (z: number) => number, color: string, mat: number, xOff = 0): Geo {
  const n = 18;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= n; i++) {
    const z = z0 + ((z1 - z0) * i) / n;
    const y = yAt(z) + 0.006;
    pos.push(xOff - halfW, y, z, xOff + halfW, y, z);
  }
  for (let i = 0; i < n; i++) {
    const a = i * 2;
    idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return prep(g, color, mat);
}

/** A cylinder along X (wheels, discs, roundels). */
function discX(r: number, depth: number, color: string, mat: number, seg = 16): Geo {
  const g = new THREE.CylinderGeometry(r, r, depth, seg, 1);
  g.rotateZ(Math.PI / 2);
  return prep(g, color, mat);
}

/** Half-torus wheel arch, sitting over a wheel with its axis along X. */
function arch(r: number, tube: number, color: string, mat: number): Geo {
  const g = new THREE.TorusGeometry(r, tube, 5, 12, Math.PI);
  g.rotateY(Math.PI / 2);
  return prep(g, color, mat);
}

// ------------------------------------------------------------------ the body

const BODY: readonly [number, number][] = [
  [-1.94, 0.24],
  [-2.06, 0.34],
  [-2.08, 0.52],
  [-1.96, 0.68],
  [-1.55, 0.76],
  [-0.80, 0.82],
  [0.00, 0.85],
  [0.90, 0.86],
  [1.62, 0.84],
  [1.94, 0.72],
  [2.04, 0.50],
  [2.00, 0.32],
  [1.86, 0.24],
];

const CABIN: readonly [number, number][] = [
  [-0.86, 0.80],
  [-0.18, 1.24],
  [0.62, 1.27],
  [1.12, 0.84],
];

function buildBody(): Geo {
  const out: Geo[] = [];

  // Shell and greenhouse.
  out.push(profile(BODY, 1.78, LIVERY.paint, M.gloss));
  out.push(profile(CABIN, 1.44, LIVERY.glass, M.glass, 0.02));

  // Roof panel in body colour over the glasshouse, plus slim rails.
  out.push(xf(box(1.30, 0.045, 0.78, LIVERY.paint, M.gloss), 0, 1.268, 0.22));
  for (const s of [-1, 1]) out.push(xf(box(0.05, 0.04, 0.80, LIVERY.trim, M.plain), s * 0.63, 1.262, 0.22));

  // Pillars: A, B and C on both sides.
  const pil: [number, number, number, number][] = [
    [-0.86, 0.80, -0.18, 1.24],
    [0.14, 0.84, 0.14, 1.265],
    [0.62, 1.27, 1.12, 0.84],
  ];
  for (const s of [-1, 1])
    for (const [z0, y0, z1, y1] of pil) {
      const g = box(0.06, Math.hypot(z1 - z0, y1 - y0), 0.075, LIVERY.paint, M.gloss);
      const a = Math.atan2(z1 - z0, y1 - y0);
      out.push(xf(g, s * 0.735, (y0 + y1) / 2, (z0 + z1) / 2, a, 0, 0));
    }

  // Racing stripe: bonnet, roof and boot, following the shell exactly.
  const halfStripe = 0.16;
  out.push(stripe(-1.92, -0.86, halfStripe, (z) => topAt(BODY, z), LIVERY.stripe, M.gloss));
  out.push(stripe(-0.10, 0.56, halfStripe, () => 1.272, LIVERY.stripe, M.gloss));
  out.push(stripe(1.14, 1.94, halfStripe, (z) => topAt(BODY, z), LIVERY.stripe, M.gloss));
  // Thin accent pinstripes flanking the main stripe.
  for (const s of [-1, 1]) out.push(stripe(-1.9, -0.9, 0.018, (z) => topAt(BODY, z) - 0.001, LIVERY.accent, M.gloss, s * 0.21));

  // Wheel arches and side skirts.
  for (const s of [-1, 1]) {
    for (const z of [WHEEL.front, WHEEL.rear]) out.push(xf(arch(0.455, 0.055, LIVERY.trim, M.plain), s * 0.86, WHEEL.radius, z));
    out.push(xf(box(0.07, 0.13, 1.62, LIVERY.trim, M.plain), s * 0.9, 0.27, 0.02));
    // Door seam, handle and a small roundel with a painted number.
    out.push(xf(box(0.02, 0.46, 0.012, LIVERY.paintDark, M.plain), s * 0.9, 0.56, -0.38));
    out.push(xf(box(0.02, 0.44, 0.012, LIVERY.paintDark, M.plain), s * 0.9, 0.56, 0.92));
    out.push(xf(box(0.035, 0.055, 0.24, LIVERY.chrome, M.chrome), s * 0.905, 0.79, 0.62));
    out.push(xf(discX(0.27, 0.02, LIVERY.accent, M.gloss), s * 0.906, 0.63, 0.14));
    out.push(xf(discX(0.235, 0.022, "#f4ecd9", M.plain), s * 0.912, 0.63, 0.14));
    out.push(xf(box(0.024, 0.26, 0.05, LIVERY.trim, M.plain), s * 0.925, 0.63, 0.14));
    out.push(xf(box(0.024, 0.05, 0.16, LIVERY.trim, M.plain), s * 0.925, 0.72, 0.12));
    // Mirror on a short stalk.
    out.push(xf(box(0.12, 0.03, 0.035, LIVERY.trim, M.plain), s * 0.94, 0.93, -0.58));
    out.push(xf(box(0.15, 0.085, 0.07, LIVERY.paint, M.gloss), s * 1.0, 0.94, -0.59));
    out.push(xf(box(0.13, 0.05, 0.012, LIVERY.glass, M.glass), s * 1.0, 0.94, -0.626));
    // Mudflaps behind each wheel.
    out.push(xf(box(0.3, 0.22, 0.02, LIVERY.trim, M.plain), s * 0.8, 0.19, WHEEL.front + 0.5));
    out.push(xf(box(0.3, 0.22, 0.02, LIVERY.trim, M.plain), s * 0.8, 0.19, WHEEL.rear + 0.5));
  }

  // Bumpers, splitter, grille.
  out.push(xf(box(1.7, 0.2, 0.16, LIVERY.trim, M.plain), 0, 0.38, -2.0));
  out.push(xf(box(1.72, 0.2, 0.16, LIVERY.trim, M.plain), 0, 0.4, 1.99));
  out.push(xf(box(1.78, 0.05, 0.3, LIVERY.trim, M.plain), 0, 0.235, -2.0));
  out.push(xf(box(0.9, 0.15, 0.05, "#1b1d20", M.plain), 0, 0.56, -2.08));
  for (let i = 0; i < 3; i++) out.push(xf(box(0.82, 0.02, 0.06, LIVERY.chrome, M.chrome), 0, 0.515 + i * 0.045, -2.09));
  out.push(xf(box(0.36, 0.12, 0.04, "#1b1d20", M.plain), 0, 0.36, 2.03));

  // Headlights: two main units and a four-lamp rally pod on the bumper.
  for (const s of [-1, 1]) {
    out.push(xf(box(0.36, 0.15, 0.06, "#fdf6e0", M.lens), s * 0.56, 0.63, -2.055, -0.08, 0, 0));
    out.push(xf(box(0.31, 0.1, 0.07, "#2a2c30", M.plain), s * 0.56, 0.62, -2.045));
  }
  out.push(xf(box(0.94, 0.055, 0.06, LIVERY.chrome, M.chrome), 0, 0.47, -2.13));
  for (let i = 0; i < 4; i++) {
    const x = -0.36 + i * 0.24;
    out.push(xf(cyl(0.085, 0.085, 0.09, "#fdf6e0", M.lens, 10), x, 0.47, -2.15, Math.PI / 2, 0, 0));
    out.push(xf(cyl(0.1, 0.1, 0.05, LIVERY.trim, M.plain, 10), x, 0.47, -2.11, Math.PI / 2, 0, 0));
  }

  // Tail lights, brake bar, rear number plate.
  for (const s of [-1, 1]) out.push(xf(box(0.3, 0.13, 0.05, "#d33a2c", M.lens), s * 0.62, 0.7, 2.055));
  out.push(xf(box(0.46, 0.035, 0.03, "#d33a2c", M.lens), 0, 0.79, 2.06));
  out.push(xf(box(0.34, 0.13, 0.02, "#f4ecd9", M.plain), 0, 0.45, 2.075));

  // Spoiler.
  for (const s of [-1, 1]) out.push(xf(box(0.055, 0.17, 0.11, LIVERY.trim, M.plain), s * 0.6, 0.92, 1.84));
  out.push(xf(box(1.5, 0.05, 0.27, LIVERY.paint, M.gloss), 0, 1.0, 1.88, 0.08, 0, 0));
  out.push(xf(box(1.52, 0.015, 0.05, LIVERY.stripe, M.gloss), 0, 1.03, 1.9));

  // Exhaust, tow hook, fuel cap, antenna.
  out.push(xf(cyl(0.05, 0.055, 0.16, LIVERY.chrome, M.chrome, 10), 0.48, 0.29, 2.06, Math.PI / 2, 0, 0));
  out.push(xf(box(0.08, 0.08, 0.06, LIVERY.accent, M.plain), -0.55, 0.3, 2.06));
  out.push(xf(cyl(0.07, 0.07, 0.03, LIVERY.chrome, M.chrome, 10), -0.68, 0.75, 1.4, Math.PI / 2, 0, 0));
  out.push(xf(cyl(0.012, 0.02, 0.5, LIVERY.trim, M.plain, 5), 0.62, 1.42, 1.18, 0.12, 0, -0.08));

  // Simple interior: a dark tub so the cockpit camera sees door cards and a floor instead of the
  // outside world through the back of the shell, plus a dash, wheel, seats and mirror.
  out.push(xf(box(1.34, 0.04, 1.46, "#26282b", M.plain), 0, 0.58, 0.12));
  out.push(xf(box(1.36, 0.26, 0.05, "#2a2c30", M.plain), 0, 0.71, -0.82));
  out.push(xf(box(1.36, 0.34, 0.05, "#2a2c30", M.plain), 0, 0.76, 0.94));
  for (const s of [-1, 1]) out.push(xf(box(0.04, 0.26, 1.36, "#3b372f", M.cloth), s * 0.70, 0.70, 0.12));
  out.push(xf(box(0.2, 0.13, 1.2, "#26282b", M.plain), 0, 0.65, 0.2));
  out.push(xf(box(1.28, 0.14, 0.3, "#2a2c30", M.plain), 0, 0.85, -0.62));
  out.push(xf(box(0.34, 0.03, 0.12, "#1f2124", M.plain), 0.34, 0.93, -0.6));
  out.push(xf(cyl(0.17, 0.17, 0.035, "#1f2124", M.plain, 14), 0.34, 0.87, -0.44, 1.2, 0, 0));
  out.push(xf(cyl(0.035, 0.035, 0.22, "#3a3c40", M.plain, 8), 0.34, 0.82, -0.53, 1.2, 0, 0));
  out.push(xf(cyl(0.028, 0.03, 0.16, "#3a3c40", M.plain, 8), 0.06, 0.72, -0.06));
  out.push(xf(cyl(0.045, 0.045, 0.04, "#6d6557", M.plain, 10), 0.06, 0.8, -0.06));
  for (const s of [-1, 1]) {
    out.push(xf(box(0.42, 0.5, 0.16, "#5a5348", M.cloth), s * 0.34, 1.0, 0.3));
    out.push(xf(box(0.44, 0.12, 0.4, "#5a5348", M.cloth), s * 0.34, 0.82, 0.14));
    out.push(xf(box(0.16, 0.16, 0.1, "#6d6557", M.cloth), s * 0.34, 1.24, 0.32));
  }
  out.push(xf(box(0.24, 0.075, 0.035, "#1f2124", M.plain), 0.02, 1.2, -0.28));
  out.push(xf(box(0.03, 0.03, 0.1, "#3a3c40", M.plain), 0.02, 1.225, -0.235));

  // Brake calipers (static, visible through the spokes).
  for (const s of [-1, 1])
    for (const z of [WHEEL.front, WHEEL.rear]) out.push(xf(box(0.06, 0.16, 0.1, LIVERY.accent, M.plain), s * 0.9, 0.35, z + 0.12));

  return merge(out);
}

// ------------------------------------------------------------------ wheels

function buildWheel(): Geo {
  const out: Geo[] = [];
  const tyre = new THREE.CylinderGeometry(WHEEL.radius, WHEEL.radius, WHEEL.width, 20, 1);
  tyre.rotateZ(Math.PI / 2);
  out.push(prep(tyre, "#1d1d1f", M.plain));

  // Rounded shoulders: two thinner rings just inside the tread.
  for (const s of [-1, 1]) out.push(xf(discX(0.345, 0.03, "#17171a", M.plain, 20), s * (WHEEL.width / 2 - 0.01), 0, 0));

  out.push(discX(0.235, WHEEL.width + 0.012, "#cfc7b6", M.chrome, 16));
  out.push(discX(0.075, WHEEL.width + 0.03, "#b9b1a0", M.chrome, 10));

  // Five spokes, uv.y = 0 so the shader draws them as solid metal.
  for (let i = 0; i < 5; i++) {
    const g = box(0.05, 0.2, 0.06, "#e7e0d0", M.spoke);
    g.translate(0, 0.115, 0);
    g.rotateX((i * Math.PI * 2) / 5);
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let v = 0; v < uv.count; v++) uv.setY(v, 0);
    out.push(g);
  }

  // Motion-blur disc: uv.y = 1 fades in with speed (see the spoke branch in the shader).
  for (const s of [-1, 1]) {
    const c = new THREE.CircleGeometry(0.3, 18);
    c.rotateY((Math.PI / 2) * s);
    const g = prep(c, "#b9b1a0", M.spoke);
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let v = 0; v < uv.count; v++) uv.setY(v, 1);
    g.translate(s * (WHEEL.width / 2 + 0.004), 0, 0);
    out.push(g);
  }
  return merge(out);
}

// ------------------------------------------------------------------ the model

export class CarModel {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  private readonly wheelPivots: THREE.Group[] = [];
  private readonly wheelSpins: THREE.Group[] = [];
  private readonly bodyMat: THREE.ShaderMaterial;
  private readonly wheelMat: THREE.ShaderMaterial;
  private spin = 0;

  constructor() {
    this.root.name = "car";
    // uLamp is per-material, so the body gets its own copy of the uber shader (no cache sharing).
    this.bodyMat = uberWith(ID.car, 1, { uLamp: { value: 0 } });
    this.bodyMat.uniforms.uBlur = { value: 0 };
    this.wheelMat = uberWith(ID.bike, 1, { uBlur: { value: 0 }, uLamp: { value: 0 } });

    const bodyMesh = new THREE.Mesh(buildBody(), this.bodyMat);
    bodyMesh.matrixAutoUpdate = false;
    bodyMesh.updateMatrix();
    this.body.add(bodyMesh);
    this.root.add(this.body);

    const wheelGeo = buildWheel();
    for (let i = 0; i < 4; i++) {
      const front = i < 2;
      const side = i % 2 === 0 ? -1 : 1;
      const pivot = new THREE.Group();
      pivot.position.set(side * WHEEL.track, WHEEL.radius, front ? WHEEL.front : WHEEL.rear);
      const spin = new THREE.Group();
      const mesh = new THREE.Mesh(wheelGeo, this.wheelMat);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      spin.add(mesh);
      pivot.add(spin);
      this.root.add(pivot);
      this.wheelPivots.push(pivot);
      this.wheelSpins.push(spin);
    }

    onLayers(this.root, LAYER_SHADOW, LAYER_REFLECT);
  }

  /** World-space point at the driver's eye, for the cockpit camera. */
  eye(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(0.34, 1.1, 0.0).applyMatrix4(this.root.matrixWorld);
  }

  /** Centre of the car in world space (roof height reference). */
  centre(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(0, 0.7, 0).applyMatrix4(this.root.matrixWorld);
  }

  /** Lamp glow 0…1 (headlights + tail glow at night). */
  setLamp(v: number): void {
    this.bodyMat.uniforms.uLamp.value = v;
    this.wheelMat.uniforms.uLamp.value = v * 0.4;
  }

  update(v: CarVisual): void {
    this.spin = v.spin;
    this.body.position.y = v.squat;
    this.body.rotation.x = v.pitch;
    this.body.rotation.z = v.roll;
    for (let i = 0; i < 4; i++) {
      const front = i < 2;
      this.wheelPivots[i].position.y = WHEEL.radius + v.wheels[i];
      this.wheelPivots[i].rotation.y = front ? v.steer * 0.52 : 0;
      this.wheelSpins[i].rotation.x = -this.spin;
    }
    // Spoke motion blur: fade the painted spokes into a disc above ~14 m/s.
    this.wheelMat.uniforms.uBlur.value = Math.min(1, Math.max(0, (Math.abs(v.speed) - 14) / 26));
    this.setLamp(v.lamp);
    // Brake / reverse lights share the lens material, which only knows one glow level: lift the
    // whole lens set slightly when braking so the tail lamps read in daylight.
    const lens = Math.min(1, v.brake * 0.55 + v.reverse * 0.25);
    this.bodyMat.uniforms.uLamp.value = Math.max(v.lamp, lens);
  }
}
