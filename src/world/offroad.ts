import * as THREE from "three";
import { M, beam, box, cyl, merge, prep, xf } from "./geo";
import type { Ramp } from "./road";

type Geo = THREE.BufferGeometry;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

const DIRT = "#8a6544";
const DIRT_DARK = "#6a4a2f";
const DIRT_LIGHT = "#a9835c";
const WOOD = "#7a5a3a";
const WOOD_DARK = "#4a3422";
const TYRE = "#1e1d1f";
const STRAW = "#c9a85c";
const RED = "#c8402f";
const CREAM = "#f2e7cf";

/** Triangular launch ramp: flat approach at z=0, rising to a lip at z=-len. */
export function rampWedge(r: Ramp): Geo {
  const len = r.z0 - r.z1;
  const w = r.w;
  const h = r.h;
  const pos = [
    // top slope (two triangles)
    -w, 0, 0, w, 0, 0, w, h, -len,
    -w, 0, 0, w, h, -len, -w, h, -len,
    // back face
    -w, h, -len, w, h, -len, w, 0, -len,
    -w, h, -len, w, 0, -len, -w, 0, -len,
    // left side
    -w, 0, 0, -w, h, -len, -w, 0, -len,
    // right side
    w, 0, 0, w, 0, -len, w, h, -len,
    // bottom
    -w, 0, 0, -w, 0, -len, w, 0, -len,
    -w, 0, 0, w, 0, -len, w, 0, 0,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  const out: Geo[] = [prep(g, DIRT, M.ground)];

  // Plank lip and edge rails: a visible wooden edge to aim at.
  out.push(xf(box(w * 2 + 0.16, 0.12, 0.4, WOOD, M.planks), 0, h - 0.02, -len + 0.18));
  for (const s of [-1, 1]) {
    out.push(beam(V(s * w, 0.02, -0.1), V(s * w, h, -len + 0.1), 0.055, WOOD_DARK, M.planks, 5));
    out.push(xf(box(0.1, 0.1, len, WOOD_DARK, M.planks), s * (w - 0.06), h * 0.5, -len * 0.5, Math.atan2(h, len)));
  }
  // Cream chevrons painted up the face, three bands.
  for (let i = 0; i < 3; i++) {
    const t = 0.18 + i * 0.24;
    const z = -len * t;
    const y = h * t + 0.03;
    out.push(xf(box(w * 1.5, 0.09, 0.18, i % 2 ? CREAM : RED, M.plain), 0, y, z));
  }
  return merge(out);
}

/** Stack of old tyres marking a corner; one painted band makes it read at speed. */
export function tyreStack(n = 3, band = false): Geo {
  const out: Geo[] = [];
  for (let i = 0; i < n; i++) {
    const y = 0.13 + i * 0.24;
    out.push(xf(cyl(0.46, 0.5, 0.22, TYRE, M.plain, 14), 0, y, 0));
    out.push(xf(cyl(0.22, 0.22, 0.235, "#2a2826", M.plain, 10), 0, y, 0));
    if (band && i === n - 1) out.push(xf(cyl(0.51, 0.51, 0.1, CREAM, M.plain, 14), 0, y + 0.06, 0));
  }
  return merge(out);
}

/** Round hay bale, end-on to the trail. */
export function hayBale(): Geo {
  const out: Geo[] = [];
  const b = cyl(0.62, 0.62, 1.15, STRAW, M.planks, 14);
  b.rotateZ(Math.PI / 2);
  b.translate(0, 0.62, 0);
  out.push(b);
  for (const s of [-1, 1]) out.push(xf(cyl(0.5, 0.5, 0.04, "#b08d45", M.planks, 14), s * 0.59, 0.62, 0, 0, 0, Math.PI / 2));
  return merge(out);
}

/** Tall marker post with red/white bands. */
export function trailPost(seed = 0): Geo {
  const out: Geo[] = [];
  out.push(xf(box(0.11, 1.45, 0.11, WOOD, M.planks), 0, 0.72, 0));
  for (let i = 0; i < 3; i++) out.push(xf(box(0.13, 0.16, 0.13, i % 2 ? CREAM : RED, M.plain), 0, 0.35 + i * 0.36, 0));
  out.push(xf(box(0.34, 0.22, 0.03, CREAM, M.sign), 0, 1.28, 0.07 + (seed % 2) * 0.01));
  return merge(out);
}

/** Cloth pennant on a slim pole. */
export function rallyFlag(color: string, h = 2.6): Geo {
  const out: Geo[] = [];
  out.push(xf(cyl(0.035, 0.05, h, "#d8d4c8", M.metal, 6), 0, h / 2, 0));
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.lineTo(0.95, -0.16);
  s.lineTo(0, -0.52);
  s.lineTo(0, 0);
  const f = new THREE.ExtrudeGeometry(s, { depth: 0.025, bevelEnabled: false });
  f.translate(0, h - 0.18, -0.012);
  out.push(prep(f, color, M.cloth));
  return merge(out);
}

/** Chevron board pointing left (-1) or right (1). */
export function arrowBoard(dir: 1 | -1): Geo {
  const out: Geo[] = [];
  out.push(xf(box(0.1, 1.5, 0.1, WOOD_DARK, M.planks), 0, 0.75, 0));
  out.push(xf(box(1.15, 0.7, 0.06, CREAM, M.sign), 0, 1.45, 0.05));
  for (let i = 0; i < 3; i++) {
    const x = -0.3 + i * 0.3;
    out.push(xf(box(0.16, 0.46, 0.07, RED, M.plain), x, 1.45, 0.1, 0, 0, dir * 0.6));
  }
  return merge(out);
}

/** Small wooden distance board beside the trail. */
export function trailBoard(text = "RALLY"): Geo {
  const out: Geo[] = [];
  out.push(xf(box(0.1, 1.1, 0.1, WOOD_DARK, M.planks), -0.45, 0.55, 0));
  out.push(xf(box(0.1, 1.1, 0.1, WOOD_DARK, M.planks), 0.45, 0.55, 0));
  out.push(xf(box(1.2, 0.5, 0.07, "#3b3a36", M.sign), 0, 1.1, 0.02));
  // Painted dashes stand in for lettering at a distance.
  const n = Math.min(7, text.length * 2);
  for (let i = 0; i < n; i++) out.push(xf(box(0.09, 0.16, 0.02, CREAM, M.plain), -0.42 + i * 0.14, 1.1, 0.07));
  return merge(out);
}

/** Service-park fuel drum (red) for the paddock. */
export function fuelDrum(color = RED): Geo {
  const out: Geo[] = [];
  out.push(xf(cyl(0.34, 0.34, 0.9, color, M.metal, 12), 0, 0.45, 0));
  for (const y of [0.22, 0.68]) out.push(xf(cyl(0.355, 0.355, 0.05, "#2a2a2a", M.metal, 12), 0, y, 0));
  out.push(xf(cyl(0.12, 0.12, 0.06, "#c9c6bc", M.metal, 8), 0.16, 0.92, 0));
  return merge(out);
}
