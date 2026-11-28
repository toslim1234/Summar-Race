import { L, roadYaw, surfaceAt } from "../world/road";
import type { CarPhysics } from "./physics";

/**
 * Rally race: eight checkpoints spaced around the 960 m loop, a standing start, lap timing and a
 * wrong-way warning. Distance is accumulated from the car's own z, so the race keeps working while
 * the world streams past for as many laps as the player wants.
 */

export const GATE_COUNT = 8;
export const GATE_SPACING = L / GATE_COUNT;
/** Canonical z of checkpoint 0 (the start / finish line). */
export const GATE_Z0 = -60;
export const START_Z = -38;

export const gateZ = (i: number): number => GATE_Z0 - i * GATE_SPACING;

export type RaceState = "idle" | "countdown" | "running";

const mod = (a: number, n: number) => ((a % n) + n) % n;
const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export function formatTime(s: number): string {
  if (!Number.isFinite(s) || s <= 0) return "0:00.00";
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return `${m}:${sec < 10 ? "0" : ""}${sec.toFixed(2)}`;
}

const BEST_KEY = "summer-cycle.rally.best";

export class Race {
  state: RaceState = "idle";
  /** Countdown remaining (s), 0 once racing. */
  countdown = 0;
  /** Seconds since the start line was crossed on this lap. */
  lapTime = 0;
  /** Total race time. */
  time = 0;
  laps = 0;
  best = 0;
  last = 0;
  /** Signed distance from the start line, metres (negative before the first crossing). */
  d = 0;
  /** Index of the next checkpoint (0…7). */
  nextGate = 0;
  /** 0…1 flash when a checkpoint is taken. */
  flash = 0;
  /** True while the car is pointing against the racing direction. */
  wrongWay = false;
  private wrongT = 0;
  private prevS = 0;
  private prevGate = 0;
  private prevLap = 0;
  /** Called for countdown / checkpoint / lap sounds. */
  onBeep: ((freq: number, dur: number, gain: number) => void) | null = null;
  /** Called on a completed lap. */
  onLap: ((lap: number, time: number, best: boolean) => void) | null = null;

  constructor() {
    this.reset();
    try {
      const b = Number(localStorage.getItem(BEST_KEY));
      if (Number.isFinite(b) && b > 0) this.best = b;
    } catch {
      /* storage blocked: best just lives for the session */
    }
  }

  /** Distance to the next checkpoint (m). */
  get toNext(): number {
    return GATE_SPACING - mod(this.d, GATE_SPACING);
  }

  /** Checkpoint the player is heading for, 0…7. */
  get target(): number {
    return mod(Math.floor(this.d / GATE_SPACING) + 1, GATE_COUNT);
  }

  get lapNumber(): number {
    return Math.max(1, this.laps + 1);
  }

  /** Controls are ignored during the countdown. */
  get locked(): boolean {
    return this.state === "countdown";
  }

  reset(): void {
    this.state = "idle";
    this.countdown = 0;
    this.lapTime = 0;
    this.time = 0;
    this.laps = 0;
    this.last = 0;
    this.d = 0;
    this.nextGate = 0;
    this.flash = 0;
    this.wrongWay = false;
    this.wrongT = 0;
    this.prevS = 0;
    this.prevGate = 0;
    this.prevLap = 0;
  }

  /** Snap the accumulator to wherever the car was placed (teleport / reset). */
  sync(p: CarPhysics): void {
    const s = mod(-p.z, L);
    const rel = mod(s + GATE_Z0 + L / 2, L) - L / 2;
    this.d = rel;
    this.prevS = s;
    this.prevGate = Math.floor(this.d / GATE_SPACING);
    this.prevLap = Math.floor(this.d / L);
    this.lapTime = 0;
    this.wrongT = 0;
  }

  update(dt: number, p: CarPhysics): void {
    this.flash = Math.max(0, this.flash - dt * 2.2);
    const speed = p.forwardSpeed;

    if (this.state === "idle") {
      // The first throttle press starts the standing countdown.
      if (p.throttle > 0.12 || p.brake > 0.12) {
        this.state = "countdown";
        this.countdown = 3.0;
        this.sync(p);
        this.onBeep?.(520, 0.16, 0.09);
      }
      return;
    }

    if (this.state === "countdown") {
      const before = Math.ceil(this.countdown);
      this.countdown -= dt;
      const after = Math.ceil(this.countdown);
      if (after !== before && after > 0) this.onBeep?.(620, 0.14, 0.1);
      if (this.countdown <= 0) {
        this.state = "running";
        this.time = 0;
        this.lapTime = 0;
        // Start from where the car actually is (a little before the line), so the first crossing
        // is a real checkpoint rather than an instant lap.
        const s = mod(-p.z, L);
        this.d = mod(s + GATE_Z0 + L / 2, L) - L / 2;
        this.prevS = s;
        this.prevGate = Math.floor(this.d / GATE_SPACING);
        this.prevLap = 0;
        this.nextGate = mod(this.prevGate + 1, GATE_COUNT);
        this.onBeep?.(980, 0.34, 0.13);
      }
      return;
    }

    // ---- running: accumulate forward distance along the loop
    this.time += dt;
    this.lapTime += dt;
    const s = mod(-p.z, L);
    let ds = s - this.prevS;
    if (ds > L / 2) ds -= L;
    else if (ds < -L / 2) ds += L;
    this.prevS = s;
    // Ignore teleports (resets) so a warp never counts as a lap.
    if (Math.abs(ds) < 25) this.d += ds;

    // ---- checkpoints and laps
    const gate = Math.floor(this.d / GATE_SPACING);
    if (gate !== this.prevGate) {
      const crossedForward = gate > this.prevGate;
      this.prevGate = gate;
      this.nextGate = mod(gate + 1, GATE_COUNT);
      if (crossedForward) {
        this.flash = 1;
        this.onBeep?.(760, 0.1, 0.08);
      }
    }
    const lap = Math.floor(this.d / L);
    if (lap > this.prevLap) {
      this.prevLap = lap;
      const t = this.lapTime;
      this.laps = lap;
      this.last = t;
      this.lapTime = 0;
      const isBest = this.best === 0 || t < this.best;
      if (isBest) {
        this.best = t;
        try {
          localStorage.setItem(BEST_KEY, String(t));
        } catch {
          /* ignore */
        }
      }
      this.onLap?.(lap, t, isBest);
      this.onBeep?.(isBest ? 1320 : 1040, 0.3, 0.12);
    }

    // ---- wrong way: moving backwards along the road, or pointing against it
    const yaw = roadYaw(p.z);
    const along = p.vx * -Math.sin(yaw) + p.vz * -Math.cos(yaw);
    const facing = wrapPi(p.yaw - yaw);
    const bad = speed > 2 && (along < -1.5 || Math.abs(facing) > 2.1);
    this.wrongT = bad ? this.wrongT + dt : Math.max(0, this.wrongT - dt * 2);
    this.wrongWay = this.wrongT > 0.6;
  }
}

/** Ground height at the centre of a gate (the posts sink into the verge). */
export function gateGround(i: number, z = gateZ(i)): number {
  return surfaceAt(0, z).h;
}
