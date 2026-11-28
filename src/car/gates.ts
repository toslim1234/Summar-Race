import * as THREE from "three";
import { ID, M, box, cyl, merge, xf, windByHeight } from "../world/geo";
import { uberWith } from "../render/materials";
import { LAYER_REFLECT, LAYER_SHADOW, onLayers } from "../render/lightpasses";
import { L, roadX, roadYaw, surfaceAt } from "../world/road";
import { GATE_COUNT, gateZ } from "./race";

/**
 * Checkpoint gantries. One merged mesh per gate, drawn three times so the gantries stay around the
 * car while the loop streams past; the next checkpoint swaps to a lens-lit material so the player
 * always knows where to aim.
 */

type Geo = THREE.BufferGeometry;

const RED = "#c8402f";
const CREAM = "#eadfc6";
const DARK = "#26282b";
const BLUE = "#2f6f8f";
const GOLD = "#f2c028";

function buildGate(start: boolean): Geo {
  const parts: Geo[] = [];
  const accent = start ? RED : BLUE;
  for (const s of [-1, 1]) {
    parts.push(xf(box(1.05, 0.26, 1.05, DARK, M.stone), s * 5.5, 0.13, 0));
    parts.push(xf(box(0.3, 4.4, 0.3, CREAM, M.gloss), s * 5.5, 2.2, 0));
    // Painted bands on the posts.
    for (const y of [1.6, 2.6, 3.6]) parts.push(xf(box(0.32, 0.44, 0.32, accent, M.gloss), s * 5.5, y, 0));
    // Lamp lens strip (glows on the next checkpoint).
    parts.push(xf(box(0.34, 0.14, 0.34, CREAM, M.lens), s * 5.5, 4.3, 0));
    // Flag pole + cloth.
    parts.push(xf(cyl(0.045, 0.045, 1.15, DARK, M.metal, 6), s * 5.5, 4.95, 0));
    const flag = box(0.95, 0.58, 0.05, start ? GOLD : accent, M.cloth);
    windByHeight(flag, -0.29, 0.29, 0.7);
    parts.push(xf(flag, s * 5.5 + s * 0.5, 5.42, 0));
  }
  // Top beam and its cap.
  parts.push(xf(box(11.3, 0.42, 0.42, CREAM, M.gloss), 0, 4.42, 0));
  parts.push(xf(box(11.4, 0.1, 0.52, accent, M.gloss), 0, 4.68, 0));
  parts.push(xf(box(11.3, 0.08, 0.08, CREAM, M.lens), 0, 4.36, 0.22));
  // Banner with a chequered strip and a simple colour block.
  parts.push(xf(box(8.7, 1.2, 0.16, start ? RED : "#24465c", M.plain), 0, 3.72, 0));
  for (let i = 0; i < 15; i++)
    for (let j = 0; j < 2; j++) {
      const col = (i + j) % 2 ? CREAM : "#1e2124";
      parts.push(xf(box(8.4 / 15 - 0.012, 0.27, 0.03, col, M.plain), -4.2 + (i + 0.5) * (8.4 / 15), 3.28 + j * 0.29, -0.1));
    }
  // A pair of bright bars under the banner read as the gate's "number" from a distance.
  for (let i = 0; i < (start ? 3 : 1); i++)
    parts.push(xf(box(0.9, 0.18, 0.04, GOLD, M.lens), (i - (start ? 1 : 0)) * 1.25, 3.78, -0.1));
  return merge(parts);
}

export class RaceGates {
  readonly group = new THREE.Group();
  private readonly gates: THREE.Group[][] = [];
  private readonly matIdle: THREE.ShaderMaterial;
  private readonly matNext: THREE.ShaderMaterial;
  private next = -1;

  constructor() {
    // No userData.uber: all shader branches stay compiled (the mesh mixes gloss / cloth / lens).
    this.matIdle = uberWith(ID.sign, 1, { uLamp: { value: 0 } });
    this.matNext = uberWith(ID.sign, 1, { uLamp: { value: 2.4 } });
    for (let i = 0; i < GATE_COUNT; i++) {
      const geo = buildGate(i === 0);
      const copies: THREE.Group[] = [];
      for (let j = 0; j < 3; j++) {
        const g = new THREE.Group();
        const mesh = new THREE.Mesh(geo, this.matIdle);
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        g.add(mesh);
        onLayers(g, LAYER_SHADOW, LAYER_REFLECT);
        this.group.add(g);
        copies.push(g);
      }
      this.gates.push(copies);
    }
    this.group.name = "gates";
  }

  /** Place the gantries around the car and light the next checkpoint. */
  update(pz: number, next: number): void {
    for (let i = 0; i < GATE_COUNT; i++) {
      const zc = gateZ(i);
      const k = Math.round((pz - zc) / L);
      const copies = this.gates[i];
      for (let j = 0; j < 3; j++) {
        const g = copies[j];
        const z = zc + (k + j - 1) * L;
        g.position.set(roadX(z), surfaceAt(0, z).h, z);
        g.rotation.y = roadYaw(z);
      }
    }
    if (next !== this.next) {
      this.next = next;
      for (let i = 0; i < GATE_COUNT; i++) {
        const mat = i === next ? this.matNext : this.matIdle;
        for (const g of this.gates[i]) (g.children[0] as THREE.Mesh).material = mat;
      }
    }
  }

  /** Hide the gantries (attract mode / photo mode). */
  set visible(v: boolean) {
    this.group.visible = v;
  }
}
