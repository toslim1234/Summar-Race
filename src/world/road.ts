/**
 * The road runs toward -Z. Its centreline x(z) is periodic with period L, so the world is built
 * as L-long content that is recycled in chunks ahead of the rider. Lateral coordinate `u` is a
 * horizontal (sheared) offset from the centreline: world x = roadX(z) + u. +u is the rider's right
 * (houses), -u the left (rice paddies).
 */
/**
 * The road runs toward -Z. Its centreline x(z) is periodic with period L, so the world is built
 * as L-long content that is recycled in chunks ahead of the driver. Lateral coordinate `u` is a
 * horizontal (sheared) offset from the centreline: world x = roadX(z) + u. +u is the driver's
 * right (houses, meadow and the rally trail), -u the left (rice paddies).
 *
 * The loop grew from 640 m to 960 m for the car game: the extra third carries a second hamlet,
 * a forest climb and a long dirt section. Everything stays periodic in z, so streaming and the
 * paddy mirror keep working unchanged.
 */
export const L = 960;
export const CHUNK = 80;
export const NCHUNK = L / CHUNK;
export const ROAD_HALF = 2.4; // asphalt half width
export const RIBBON_HALF = 3.6; // road mesh half width (edges blend into dirt/grass)
export const RAIL = 2.75; // legacy bicycle guide rail (the car uses the whole map)

const TAU = Math.PI * 2;
const K = TAU / L;

export function roadX(z: number): number {
  const a = K * z;
  return 7 * Math.sin(a) + 3 * Math.sin(3 * a + 1.3) + 1.2 * Math.sin(5 * a + 0.4);
}

export function roadDX(z: number): number {
  const a = K * z;
  return K * (7 * Math.cos(a) + 9 * Math.cos(3 * a + 1.3) + 6 * Math.cos(5 * a + 0.4));
}

/** Yaw (three.js rotation.y) of a rider travelling toward -Z along the road at z. */
export function roadYaw(z: number): number {
  return Math.atan(roadDX(z));
}

/** Rotation.y that makes local +Z face the road from the +u side (house fronts). */
export function faceRoadFromRight(z: number): number {
  return Math.atan2(-1, -roadDX(z));
}

/** Rotation.y that makes local +Z face the road from the -u side. */
export function faceRoadFromLeft(z: number): number {
  return Math.atan2(1, roadDX(z));
}

/** Terrain height on the right side (u > 0) and verges. */
export function groundH(u: number, z: number): number {
  if (u < 3.4 && u > -4.6) return -0.04;
  if (u <= -4.6) return -0.3;
  const a = K * z;
  const bumps = (Math.sin(u * 0.23 + a * 13) + Math.sin(u * 0.08 - a * 21 + 1.7)) * 0.12;
  const h1 = Math.sin(a * 3 + u * 0.021) * 0.5 + Math.sin(a * 7 - u * 0.034 + 2.1) * 0.35 + Math.sin(a * 17 + u * 0.05 + 0.6) * 0.2;
  const hill = smooth(34, 150, u) * (9 + 7 * h1);
  return bumps * smooth(3.4, 8, u) + hill;
}

/** Periodic-in-z pseudo noise in [0,1] for placement decisions. */
export function pnoise(u: number, z: number, s = 0): number {
  const a = K * z;
  const v = Math.sin(a * 11 + u * 0.3 + s * 1.7) * 0.5 + Math.sin(a * 29 - u * 0.51 + s * 3.1) * 0.3 + Math.sin(a * 53 + u * 0.9 + s) * 0.2;
  return v * 0.5 + 0.5;
}

export function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function hash(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export function noise2(x: number, y: number): number {
  // Periodic in z (y) so recycled chunks stay continuous: wrap the z lattice on L * scale.
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

// ------------------------------------------------------------------ rally trail + ramps
//
// A second, dirt ribbon weaves through the meadow and the lower hills on the right of the road.
// It is visual only: the car reads the same functions for height and grip, so the wheels always
// sit exactly on the painted surface. Periodic in z like everything else, so chunks recycle.

/** Half width of the packed-dirt rally trail. */
export const TRAIL_HALF = 3.6;

/** Lateral offset of the rally trail centreline at z. */
export function trailU(z: number): number {
  const a = K * z;
  return 38 + 9 * Math.sin(2 * a + 0.5) + 5 * Math.sin(5 * a + 2.2) + 2.2 * Math.sin(11 * a + 1.1);
}

/** Is (u, z) on the dirt ribbon (a little wider than the mesh so the car feels the edge)? */
export function onTrail(u: number, z: number): boolean {
  return Math.abs(u - trailU(z)) < TRAIL_HALF + 0.6;
}

export interface Ramp {
  /** Centreline u at the lip. */
  u: number;
  /** High-z end (approach) and low-z end (lip). */
  z0: number;
  z1: number;
  /** Half width. */
  w: number;
  h: number;
}

function ramp(z0: number, len: number, h: number, w = 3.1, du = 0): Ramp {
  return { u: trailU(z0) + du, z0, z1: z0 - len, w, h };
}

/** Hand-placed jumps on the trail. Driving toward -Z, each one rises to a lip and launches. */
export const RAMPS: readonly Ramp[] = [
  ramp(-198, 12, 1.25, 3.2),
  ramp(-356, 14, 1.7, 3.0, 0.4),
  ramp(-516, 17, 2.1, 2.8, -0.5),
  ramp(-662, 12, 1.45, 3.1, 0.3),
  ramp(-806, 15, 1.9, 2.9, -0.3),
];

/** Map any world z into the canonical (-L, 0] layout range. */
export const canonZ = (z: number): number => z - L * Math.ceil(z / L);

/** Extra height of a ramp at (u, z); 0 when off the ramp or past the lip. */
export function rampH(u: number, z: number): number {
  const zc = canonZ(z);
  for (let i = 0; i < RAMPS.length; i++) {
    const r = RAMPS[i];
    if (u < r.u - r.w || u > r.u + r.w) continue;
    if (zc > r.z0 || zc < r.z1) continue;
    const t = (r.z0 - zc) / (r.z0 - r.z1);
    // Slight ease-in so the tyres load up, then a straight launch face.
    return r.h * t * (0.65 + 0.35 * t);
  }
  return 0;
}

export type SurfaceKind = "asphalt" | "dirt" | "grass" | "verge" | "water";

export interface Surface {
  /** Ground height at the contact point. */
  h: number;
  kind: SurfaceKind;
  /** Peak friction coefficient (1 = clean dry asphalt). */
  grip: number;
  /** Rolling-resistance coefficient (fraction of weight). */
  drag: number;
  /** 0…1 visual/audio roughness. */
  rough: number;
}

const ASPHALT: Surface = { h: 0.02, kind: "asphalt", grip: 1.0, drag: 0.014, rough: 0.08 };
const WATER: Surface = { h: -0.3, kind: "water", grip: 0.35, drag: 0.26, rough: 0.5 };

/** Surface under a wheel at road-relative (u, z). */
export function surfaceAt(u: number, z: number): Surface {
  if (u <= -4.6) return WATER;
  if (Math.abs(u) <= RIBBON_HALF) return ASPHALT;
  const zc = canonZ(z);
  const h = groundH(u, zc) + rampH(u, z);
  if (onTrail(u, zc)) {
    // The dirt mesh has a shallow crown; the wheels ride on it, not under it.
    const o = Math.abs(u - trailU(zc));
    const crown = 0.075 - 0.03 * Math.min(1, o / TRAIL_HALF) ** 2;
    return { h: h + crown, kind: "dirt", grip: 0.84, drag: 0.045, rough: 0.62 };
  }
  if (u > 0 && u < 7.2) return { h, kind: "verge", grip: 0.72, drag: 0.07, rough: 0.78 };
  return { h, kind: "grass", grip: 0.63, drag: 0.095, rough: 0.9 };
}

/** Ground height (ramps included) used by the car physics and the camera. */
export function terrainH(u: number, z: number): number {
  return surfaceAt(u, z).h;
}
