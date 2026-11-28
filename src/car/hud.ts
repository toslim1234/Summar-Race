import { L, TRAIL_HALF, canonZ, roadX, trailU } from "../world/road";
import type { CarPhysics } from "./physics";
import { GATE_COUNT, formatTime, gateZ, type Race } from "./race";

/**
 * Dash HUD: speed, gear, rpm, nitro, surface, lap timing and a minimap of the loop. DOM writes are
 * throttled and diffed so a 120 Hz physics loop never turns into 120 layout passes per second.
 */

const SURFACE_LABEL: Record<string, string> = {
  asphalt: "asphalt",
  dirt: "dirt trail",
  grass: "grass",
  verge: "verge",
  water: "paddy water",
};

export class Hud {
  private readonly spd = document.getElementById("spd");
  private readonly gear = document.getElementById("gear");
  private readonly rpm = document.getElementById("rpm-fill");
  private readonly nitro = document.getElementById("nitro-fill");
  private readonly damage = document.getElementById("damage-fill");
  private readonly surf = document.getElementById("surf");
  private readonly lap = document.getElementById("lap");
  private readonly lapTime = document.getElementById("laptime");
  private readonly best = document.getElementById("best");
  private readonly next = document.getElementById("next");
  private readonly trailEl = document.getElementById("trail");
  private readonly msg = document.getElementById("msg");
  private readonly map = document.getElementById("map") as HTMLCanvasElement | null;
  private readonly ctx2d = this.map?.getContext("2d") ?? null;
  private readonly path: { x: number; y: number }[] = [];
  private readonly trail: { x: number; y: number }[] = [];
  private t = 0;
  private mapT = 0;
  private last = { spd: -1, gear: "", surf: "", lap: -1, time: "", best: "", next: "", msg: "", trail: "", damage: -1 };
  private msgT = 0;
  private countT = 0;
  private count = "";

  constructor() {
    // Pre-project the loop (road + rally trail) once, in a square minimap space.
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const raw: { x: number; z: number }[] = [];
    const rawTrail: { x: number; z: number }[] = [];
    for (let z = 0; z >= -L; z -= 8) {
      const rx = roadX(z);
      raw.push({ x: rx, z });
      rawTrail.push({ x: rx + trailU(z), z });
      minX = Math.min(minX, rx, rx + trailU(z));
      maxX = Math.max(maxX, rx, rx + trailU(z));
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    const w = maxX - minX, h = maxZ - minZ;
    // The loop is ~1 km long but only ~100 m wide, so an even scale would draw a hairline. The
    // lateral axis is stretched (capped) to keep the road readable without lying about progress.
    const sy = 132 / h;
    const sx = Math.min(132 / w, sy * 4.5);
    const ox = 75 - (minX + w / 2) * sx;
    const oy = 75 - (minZ + h / 2) * sy;
    for (const p of raw) this.path.push({ x: ox + p.x * sx, y: oy + p.z * sy });
    for (const p of rawTrail) this.trail.push({ x: ox + p.x * sx, y: oy + p.z * sy });
    this.sx = sx;
    this.sy = sy;
    this.ox = ox;
    this.oy = oy;
  }

  private sx = 1;
  private sy = 1;
  private ox = 0;
  private oy = 0;

  /** Big centre text (countdown, "GO", lap result). */
  flash(text: string, seconds = 1.4): void {
    this.msgT = seconds;
    this.count = text;
    this.countT = seconds;
    this.last.msg = "";
  }

  setVisible(v: boolean): void {
    for (const id of ["dash", "race", "mapwrap", "msg"]) {
      const el = document.getElementById(id);
      if (el) el.style.display = v ? "" : "none";
    }
  }

  update(dt: number, p: CarPhysics, race: Race, opts: { muted?: boolean } = {}): void {
    this.t += dt;
    this.msgT = Math.max(0, this.msgT - dt);
    this.countT = Math.max(0, this.countT - dt);
    if (this.t < 0.05) return;
    this.t = 0;

    const kmh = Math.round(p.speed * 3.6);
    if (kmh !== this.last.spd) {
      this.last.spd = kmh;
      if (this.spd) this.spd.textContent = String(kmh);
    }
    const gear = p.reverseMode ? "R" : p.gear === 0 ? "N" : String(p.gear);
    if (gear !== this.last.gear) {
      this.last.gear = gear;
      if (this.gear) {
        this.gear.textContent = gear;
        this.gear.classList.toggle("shift", p.gear !== this.lastGearShown);
        this.lastGearShown = p.gear;
      }
    }
    if (this.rpm) this.rpm.style.transform = `scaleX(${Math.min(1, p.rpm / 7200).toFixed(3)})`;
    if (this.nitro) this.nitro.style.transform = `scaleX(${p.nitro.toFixed(3)})`;
    // Damage drops back to zero on a reset, like the rest of the car state.
    const dent = Math.min(1, p.damage);
    if (dent !== this.last.damage) {
      this.last.damage = dent;
      if (this.damage) this.damage.style.transform = `scaleX(${dent.toFixed(3)})`;
    }
    if (this.surf) {
      const label = SURFACE_LABEL[p.surface.kind] ?? p.surface.kind;
      if (label !== this.last.surf) {
        this.last.surf = label;
        this.surf.textContent = label;
        this.surf.dataset.kind = p.surface.kind;
      }
    }
    if (this.lap && race.lapNumber !== this.last.lap) {
      this.last.lap = race.lapNumber;
      this.lap.textContent = String(race.lapNumber);
    }
    if (this.lapTime) {
      const t = formatTime(race.state === "idle" ? 0 : race.lapTime);
      if (t !== this.last.time) {
        this.last.time = t;
        this.lapTime.textContent = t;
      }
    }
    if (this.best) {
      const b = race.best > 0 ? formatTime(race.best) : "—";
      if (b !== this.last.best) {
        this.last.best = b;
        this.best.textContent = `best ${b}`;
      }
    }
    if (this.next) {
      const n = race.state === "running" ? `checkpoint ${race.target + 1}/${GATE_COUNT} · ${Math.max(0, Math.round(race.toNext))} m` : race.state === "idle" ? "press W to start" : "get ready…";
      if (n !== this.last.next) {
        this.last.next = n;
        this.next.textContent = n;
      }
    }
    if (this.trailEl) {
      const centre = trailU(p.z);
      const edge = Math.abs(centre - p.u) - TRAIL_HALF;
      let text = "";
      if (p.surface.kind === "dirt") text = "rally trail";
      else if (p.speed > 2 && edge < 90) text = `dirt trail ${centre > p.u ? "→" : "←"} ${Math.max(0, Math.round(edge))} m`;
      if (text !== this.last.trail) {
        this.last.trail = text;
        this.trailEl.textContent = text;
      }
    }
    if (this.msg) {
      let text = "";
      if (this.countT > 0) text = this.count;
      else if (race.wrongWay) text = "wrong way";
      else if (opts.muted) text = "muted";
      if (text !== this.last.msg) {
        this.last.msg = text;
        this.msg.textContent = text;
        this.msg.classList.toggle("warn", race.wrongWay);
        this.msg.classList.toggle("big", this.countT > 0);
      }
    }

    // Minimap: redraw at ~15 fps; it only needs to show the car and the next gate.
    this.mapT += dt;
    if (this.mapT > 1 / 15) {
      this.mapT = 0;
      this.drawMap(p, race);
    }
  }

  private lastGearShown = 1;

  private drawMap(p: CarPhysics, race: Race): void {
    const g = this.ctx2d;
    if (!g || !this.map) return;
    const W = 150;
    g.clearRect(0, 0, W, W);
    g.lineCap = "round";
    g.lineJoin = "round";
    // Trail first, then the road on top.
    g.strokeStyle = "rgba(158, 118, 74, 0.45)";
    g.lineWidth = 2.4;
    g.beginPath();
    this.trail.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)));
    g.stroke();
    g.strokeStyle = "rgba(255, 250, 236, 0.55)";
    g.lineWidth = 2;
    g.beginPath();
    this.path.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)));
    g.stroke();

    // Checkpoints.
    for (let i = 0; i < GATE_COUNT; i++) {
      const z = gateZ(i);
      const x = this.ox + roadX(z) * this.sx;
      const y = this.oy + z * this.sy;
      g.beginPath();
      g.arc(x, y, i === race.target ? 3.4 : 1.8, 0, Math.PI * 2);
      g.fillStyle = i === race.target ? "#f2c028" : i === 0 ? "#c8402f" : "rgba(255,250,236,0.55)";
      g.fill();
    }

    // Car: a small heading triangle, wrapped to the nearest lap of the loop.
    const z = canonZ(p.z);
    const x = this.ox + p.x * this.sx;
    const y = this.oy + z * this.sy;
    // Heading on the stretched map: project the forward vector through the same two scales.
    const fx = -Math.sin(p.yaw) * this.sx;
    const fy = -Math.cos(p.yaw) * this.sy;
    g.save();
    g.translate(x, y);
    g.rotate(Math.atan2(fx, -fy));
    g.beginPath();
    g.moveTo(0, -5.4);
    g.lineTo(3.6, 3.6);
    g.lineTo(0, 1.8);
    g.lineTo(-3.6, 3.6);
    g.closePath();
    g.fillStyle = "#ffdf7a";
    g.strokeStyle = "rgba(40,30,20,0.65)";
    g.lineWidth = 1;
    g.fill();
    g.stroke();
    g.restore();
  }

  /** Ground kind under the car, for a one-word badge (tests / debug). */
  static surfaceName(kind: string): string {
    return SURFACE_LABEL[kind] ?? kind;
  }
}
