import { clamp, damp } from "../core/rng";
import { roadX, roadYaw, surfaceAt, type Surface } from "../world/road";
import type { Contact } from "../world/chunks";

/**
 * Car dynamics: a four-wheel bicycle model with a magic-formula tyre curve, longitudinal weight
 * transfer, a six-speed auto box, handbrake drifts, ramps and real terrain. The game steps it at a
 * fixed 120 Hz; everything visual (body roll, wheel travel, spoke blur) is derived from the state
 * here so the car never looks like it is floating.
 */

export const CAR = {
  mass: 1180,
  inertia: 1780,
  wheelbase: 2.55,
  /** CG to front axle (m, ahead). */
  cgFront: 1.24,
  /** CG to rear axle (m, behind). */
  cgRear: 1.31,
  track: 1.58,
  wheelR: 0.35,
  /** CG height above the contact patch. */
  cgHeight: 0.52,
  maxSteer: 0.55,
  /** Six speeds, then reverse. */
  gears: [3.6, 2.4, 1.8, 1.45, 1.25, 1.12] as const,
  final: 3.7,
  idle: 850,
  redline: 7000,
  shiftUp: 6650,
  shiftDown: 2600,
  peakTorque: 320,
  /** Rolling start position (left lane, facing down the road). */
  startZ: -38,
} as const;

const G = 9.81;
const SUB = 1 / 120;

export interface CarControls {
  /** 0…1. */
  throttle: number;
  /** 0…1. */
  brake: number;
  /** -1 (right) … 1 (left). */
  steer: number;
  /** 0…1 handbrake: locks the rear axle and lets the tail step out. */
  handbrake: number;
  /** Nitro held. */
  nitro: boolean;
  /** Recovery: back onto the road, pointing down it. */
  reset: boolean;
}

export const NO_INPUT: CarControls = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: false, reset: false };

export interface WheelState {
  /** Ground height under the wheel (world Y). */
  h: number;
  /** Offset from the body's ground plane, for the visual suspension. */
  dy: number;
  /** 0…1 how hard the tyre is working (for smoke / audio). */
  slip: number;
}

export type SurfaceKind = Surface["kind"];

const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Peak-normalised tyre curve: ~0.78 at 6°, peak near 7°, then a long slide. */
function tyreCurve(alpha: number): number {
  const B = 8.5, C = 1.45, E = 0.96;
  const x = B * alpha;
  return Math.sin(C * Math.atan(x - E * (x - Math.atan(x))));
}

export class CarPhysics {
  /** World position of the contact plane centre. */
  x = roadX(CAR.startZ) - 0.9;
  y = 0.02;
  z: number = CAR.startZ;
  vx = 0;
  vy = 0;
  vz = 0;
  yaw = roadYaw(CAR.startZ);
  yawRate = 0;

  /** Smoothed controls (also exposed for the HUD / audio). */
  throttle = 0;
  brake = 0;
  steer = 0;
  handbrake = 0;
  steerIn = 0;
  nitro = 1;
  boost = 0;
  boosting = false;

  gear = 1;
  reverseMode = false;
  rpm: number = CAR.idle;
  private shiftT = 0;
  private clutch = 1;

  /** Grounded / airborne, and how long since the wheels left the ground. */
  onGround = true;
  airT = 0;
  /** Impact strength of the last landing / collision (0…1). */
  bump = 0;
  /** 0…1 lateral slide of the rear axle. */
  slip = 0;
  /** 0…1 water splash / dust activity. */
  spray = 0;
  damage = 0;

  /** Per-wheel ground contact. */
  readonly wheels: WheelState[] = [
    { h: 0, dy: 0, slip: 0 },
    { h: 0, dy: 0, slip: 0 },
    { h: 0, dy: 0, slip: 0 },
    { h: 0, dy: 0, slip: 0 },
  ];
  /** Ground height under the car centre. */
  groundY = 0.02;
  /** Terrain pitch / roll (rad) and the smoothed body attitude. */
  pitchT = 0;
  rollT = 0;
  pitch = 0;
  roll = 0;
  /** Wheel spin (rad) and distance travelled. */
  spin = 0;
  distance = 0;
  /** Longitudinal / lateral acceleration in g (for the HUD and audio). */
  longG = 0;
  latG = 0;
  /** Surface under the centre (asphalt, dirt, grass, water). */
  surface: Surface = surfaceAt(0, CAR.startZ);
  /** Autopilot for the attract mode / captures. */
  autopilot = false;
  /** Total simulated time. */
  time = 0;

  private stuckT = 0;
  private revT = 0;
  /** Smoothed terrain climb rate, so a one-frame height jump can't fling the car. */
  private climb = 0;

  constructor(startZ: number = CAR.startZ) {
    this.resetTo(startZ);
  }

  get speed(): number {
    return Math.hypot(this.vx, this.vz);
  }

  /** Signed forward speed (negative in reverse). */
  get forwardSpeed(): number {
    return this.vx * -Math.sin(this.yaw) + this.vz * -Math.cos(this.yaw);
  }

  get u(): number {
    return this.x - roadX(this.z);
  }

  get gearLabel(): string {
    if (this.reverseMode) return "R";
    return String(this.gear);
  }

  resetTo(z = this.z, u = -0.9, yaw?: number): void {
    this.z = z;
    this.x = roadX(z) + u;
    this.yaw = yaw ?? roadYaw(z);
    this.y = surfaceAt(this.x - roadX(z), z).h;
    this.groundY = this.y;
    this.vx = this.vy = this.vz = 0;
    this.yawRate = 0;
    this.steer = this.steerIn = 0;
    this.throttle = this.brake = this.handbrake = 0;
    this.gear = 1;
    this.reverseMode = false;
    this.rpm = CAR.idle;
    this.shiftT = 0;
    this.clutch = 1;
    this.onGround = true;
    this.airT = 0;
    this.climb = 0;
    this.slip = 0;
    this.spray = 0;
    this.damage = 0;
    this.pitch = this.roll = 0;
    this.pitchT = this.rollT = 0;
    this.spin = 0;
    this.distance = 0;
    this.longG = this.latG = 0;
    this.bump = 0;
  }

  /** One fixed step. `blocked` reports the deepest circle collision at a point. */
  update(dt: number, c: CarControls, blocked: (x: number, z: number, r: number) => Contact): void {
    this.time += dt;
    this.bump = 0;

    let ctl = c;
    if (this.autopilot) ctl = this.autoControls(dt);

    const speed = this.speed;
    this.steerIn = damp(this.steerIn, clamp(ctl.steer, -1, 1), 11, dt);
    this.throttle = damp(this.throttle, clamp(ctl.throttle, 0, 1), 9, dt);
    this.brake = damp(this.brake, clamp(ctl.brake, 0, 1), 12, dt);
    this.handbrake = damp(this.handbrake, clamp(ctl.handbrake, 0, 1), 10, dt);

    // ---- steering: less lock the faster you go, so a tap is not a spin at 180 km/h
    const steerLimit = CAR.maxSteer / (1 + speed * 0.052);
    this.steer = damp(this.steer, this.steerIn * steerLimit, 12, dt);

    // ---- gearbox + engine speed
    if (this.shiftT > 0) {
      this.shiftT -= dt;
      this.clutch = Math.min(1, this.clutch + dt * 5);
    } else this.clutch = Math.min(1, this.clutch + dt * 8);

    const vf0 = this.forwardSpeed;
    const wheelRps = Math.abs(vf0) / CAR.wheelR;
    const ratio = this.reverseMode ? -3.3 : CAR.gears[this.gear - 1] * CAR.final;
    const rpmTarget = Math.max(CAR.idle, Math.abs(wheelRps * ratio) * (60 / (2 * Math.PI)));
    this.rpm = damp(this.rpm, Math.min(rpmTarget, CAR.redline + 250), 10, dt);

    if (this.shiftT <= 0) {
      if (!this.reverseMode && this.rpm > CAR.shiftUp && this.gear < 6) this.shift(1);
      else if (!this.reverseMode && this.rpm < CAR.shiftDown && this.gear > 1) this.shift(-1);
    }

    // S at a standstill selects reverse (after a short hold, so a normal stop does not roll back);
    // W at a standstill in reverse selects first.
    if (!this.reverseMode && this.brake > 0.6 && this.throttle < 0.15 && vf0 < 0.6) this.revT += dt;
    else this.revT = 0;
    if (!this.reverseMode && this.revT > 0.45) {
      this.reverseMode = true;
      this.gear = 1;
      this.shiftT = 0.12;
      this.revT = 0;
    } else if (this.reverseMode && this.throttle > 0.5 && vf0 > -0.8) {
      this.reverseMode = false;
      this.gear = 1;
      this.shiftT = 0.12;
      this.revT = 0;
    }

    let throttle = this.throttle;
    let brake = this.brake;
    if (this.reverseMode) {
      const t = throttle;
      throttle = brake * 0.75;
      brake = t;
    }

    // ---- surfaces under the four wheels
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    let sumH = 0;
    for (let i = 0; i < 4; i++) {
      const ahead = i < 2 ? CAR.cgFront : -CAR.cgRear;
      const side = i % 2 === 0 ? -CAR.track / 2 : CAR.track / 2;
      const wx = this.x + fx * ahead + rx * side;
      const wz = this.z + fz * ahead + rz * side;
      const s = surfaceAt(wx - roadX(wz), wz);
      const w = this.wheels[i];
      w.h = s.h;
      w.slip = damp(w.slip, 0, 8, dt);
      sumH += s.h;
    }
    const prevGround = this.groundY;
    this.groundY = sumH / 4;
    this.surface = surfaceAt(this.x - roadX(this.z), this.z);

    // ---- vertical: ballistics plus terrain follow. A ramp lip hands the climb rate to vy, which
    // is what makes the kickers launch the car instead of gluing it to the slope. The rate is
    // low-passed: a collision push or a paddy bank can move the ground a whole step at once, and
    // that single-frame jump must not read as a 30 m/s launch.
    const wasGround = this.onGround;
    const rawClimb = (this.groundY - prevGround) / dt;
    const climbCap = Math.abs(this.forwardSpeed) * 0.7 + 2;
    this.climb = damp(this.climb, clamp(rawClimb, -climbCap, climbCap), 14, dt);
    this.vy -= G * dt;
    this.y += this.vy * dt;
    const gap = this.y - this.groundY;
    if (gap <= 0) {
      const impact = -this.vy;
      this.y = this.groundY;
      this.vy = clamp(this.climb, -30, 30) * 0.92;
      if (!wasGround) {
        this.bump = Math.max(this.bump, clamp(impact / 11, 0, 1));
        this.damage = Math.min(1, this.damage + Math.max(0, impact - 7) * 0.006);
      }
      this.onGround = true;
      this.airT = 0;
    } else if (wasGround && gap < 0.12) {
      // Glued over small bumps and crests, but keep the climb rate so the ramp face still pushes.
      this.y = this.groundY;
      this.vy = clamp(this.climb, -30, 30) * 0.92;
      this.onGround = true;
      this.airT = 0;
    } else {
      this.onGround = false;
      this.airT += dt;
    }

    // ---- forces in the car frame
    const vf = this.vx * fx + this.vz * fz;
    const vr = this.vx * rx + this.vz * rz;
    let Fx = 0;
    let Fy = 0;
    let Mz = 0;
    const surf = this.surface;
    const grip = surf.grip;

    if (this.onGround) {
      // Nitro: a short overboost with a recharge.
      const wantBoost = ctl.nitro && this.nitro > 0.02 && throttle > 0.2 && !this.reverseMode;
      this.boosting = wantBoost;
      this.nitro = clamp(this.nitro + (wantBoost ? -dt / 4.2 : dt / 22), 0, 1);
      this.boost = damp(this.boost, wantBoost ? 1 : 0, 6, dt);

      // A bent car still runs, but a hard hit costs up to a quarter of its pull.
      const torque = CAR.peakTorque * this.torqueCurve(this.rpm) * (this.reverseMode ? 0.6 : 1)
        * throttle * (1 + 0.45 * this.boost) * (1 - 0.26 * this.damage);
      // Reverse runs the same torque backwards through the final drive.
      const driveForce = ((torque * Math.abs(ratio) * 0.9) / CAR.wheelR) * (this.reverseMode ? -1 : 1);
      const engineBrake = throttle < 0.05 ? Math.sign(vf) * 130 * (this.rpm / 3200) : 0;

      // Brakes: 15 kN, split 62/38 front/rear, plus the handbrake on the rear axle only. Capped
      // just under the available grip (ABS-like) so the tyres can still steer while stopping hard.
      const brakeCap = CAR.mass * G * grip * 0.86;
      const brakeTotal = Math.min(brake * 15000 + this.handbrake * 5200, brakeCap);
      const drag = 0.42 * vf * Math.abs(vf);
      const roll = surf.drag * CAR.mass * G * Math.sign(vf);
      const water = surf.kind === "water" ? 2600 * Math.sign(vf) : 0;
      const sgn = Math.sign(vf);

      // Longitudinal weight transfer under acceleration / braking.
      const aLong = (driveForce - brakeTotal * sgn - drag - roll - water) / CAR.mass;
      const wb = CAR.wheelbase;
      const loadF = Math.max(CAR.mass * G * 0.14, (CAR.mass * G * CAR.cgRear) / wb - (CAR.mass * aLong * CAR.cgHeight) / wb);
      const loadR = Math.max(CAR.mass * G * 0.14, (CAR.mass * G * CAR.cgFront) / wb + (CAR.mass * aLong * CAR.cgHeight) / wb);

      // Drive and brake forces at each axle, then a friction circle: what is spent going forwards
      // or backwards is not available sideways, which is what stops a hard stop from spinning the
      // car and makes a locked handbrake actually slide.
      const hb = this.handbrake;
      const driveF = driveForce * 0.42;
      const driveR = driveForce * 0.58;
      const brakeF = brakeTotal * (0.62 - 0.24 * hb) * sgn;
      const brakeR = brakeTotal * (0.38 + 0.24 * hb) * sgn;
      const muF = grip;
      const muR = grip * (1 - 0.4 * hb);
      const capF = muF * loadF;
      const capR = muR * loadR;
      const FxF = clamp(driveF - brakeF, -capF, capF);
      const FxR = clamp(driveR - brakeR, -capR, capR);
      if (Math.abs(driveR - brakeR) > capR + 1) this.wheels[2].slip = Math.min(1, this.wheels[2].slip + 0.2);
      const availF = Math.sqrt(Math.max(0, capF * capF - FxF * FxF));
      const availR = Math.sqrt(Math.max(0, capR * capR - FxR * FxR));

      // Tyre slip angles. Positive steer = wheels to the left; the magic formula then pushes the
      // car left, which is the sign convention the yaw integration below expects.
      const vref = Math.abs(vf) + 0.7;
      // Velocity at each axle in the car frame: the nose moves left (negative right) and the tail
      // right (positive right) as the car yaws left, which is what makes the model self-stable.
      const alphaF = Math.atan2(vr - this.yawRate * CAR.cgFront, vref) + this.steer;
      const alphaR = Math.atan2(vr + this.yawRate * CAR.cgRear, vref);
      // No lateral force without forward motion: otherwise a car parked with full lock would slide.
      const rollOn = clamp(Math.abs(vf) / 2.5, 0, 1);
      const Fyf = -tyreCurve(alphaF) * availF * rollOn;
      const Fyr = -tyreCurve(alphaR) * availR * rollOn;
      this.wheels[0].slip = Math.min(1, Math.abs(alphaF) * 2.2);
      this.wheels[1].slip = this.wheels[0].slip;
      this.wheels[2].slip = Math.max(this.wheels[2].slip, Math.min(1, Math.abs(alphaR) * 2.2));
      this.wheels[3].slip = this.wheels[2].slip;

      Fx = FxF + FxR - engineBrake - drag - roll - water - Fyf * Math.sin(this.steer);
      Fy = Fyf * Math.cos(this.steer) + Fyr;
      Mz = -CAR.cgFront * Fyf * Math.cos(this.steer) + CAR.cgRear * Fyr;

      // A touch of self-aligning damping keeps the model calm at a crawl.
      Mz -= this.yawRate * 220 * Math.min(1, Math.abs(vf) / 4);
    } else {
      this.boosting = false;
      this.boost = damp(this.boost, 0, 3, dt);
      Fx = -0.2 * vf * Math.abs(vf);
      Fy = -0.35 * vr * Math.abs(vr);
      Mz = -this.yawRate * 60;
    }

    const ax = Fx / CAR.mass;
    const ay = Fy / CAR.mass;
    this.vx += (fx * ax + rx * ay) * dt;
    this.vz += (fz * ax + rz * ay) * dt;    this.yawRate = (this.yawRate + (Mz / CAR.inertia) * dt) * (1 - 1.1 * dt);
    this.yaw = wrapPi(this.yaw + this.yawRate * dt);

    // ---- integrate and resolve collisions at six points around the shell
    this.x += this.vx * dt;
    this.z += this.vz * dt;
    this.collide(blocked);

    // ---- visual attitude: terrain plane + weight transfer
    const hFL = this.wheels[0].h, hFR = this.wheels[1].h, hRL = this.wheels[2].h, hRR = this.wheels[3].h;
    const pitchT = Math.atan2((hFL + hFR) / 2 - (hRL + hRR) / 2, CAR.wheelbase);
    const rollT = Math.atan2((hFR + hRR) / 2 - (hFL + hRL) / 2, CAR.track);
    const vfNow = this.forwardSpeed;
    // Real accelerations (not v·ω, which overstates the lean in a drift).
    this.longG = damp(this.longG, clamp(ax / G, -2, 2), 8, dt);
    this.latG = damp(this.latG, clamp(ay / G, -2, 2), 8, dt);
    const pitchDyn = clamp(this.longG * 0.05, -0.055, 0.055);
    // Body leans away from the corner: a left turn (ay < 0) puts the right side down.
    const rollDyn = clamp(this.latG * 0.055, -0.1, 0.1);
    this.pitchT = pitchT;
    this.rollT = rollT;
    if (this.onGround) {
      this.pitch = damp(this.pitch, pitchT + pitchDyn, 9, dt);
      this.roll = damp(this.roll, rollT + rollDyn, 9, dt);
    } else {
      const airPitch = clamp(Math.atan2(this.vy, Math.max(Math.abs(vfNow), 5)), -0.45, 0.45);
      this.pitch = damp(this.pitch, airPitch, 4, dt);
      this.roll = damp(this.roll, 0, 2.5, dt);
    }

    // ---- wheel travel for the visual suspension
    for (let i = 0; i < 4; i++) this.wheels[i].dy = clamp(this.wheels[i].h - this.groundY, -0.16, 0.16);

    // ---- slip / spray
    const rearSlip = Math.min(1, Math.max(0, (Math.abs(vr) - 2.2) / 9));
    this.slip = damp(this.slip, this.onGround ? rearSlip : 0, 8, dt);
    const wet = surf.kind === "water" ? 1 : surf.kind === "dirt" ? 0.35 : surf.kind === "grass" ? 0.5 : 0;
    this.spray = damp(this.spray, Math.min(1, wet * (speed / 22) + this.slip * 0.8), 5, dt);

    // ---- wheel spin + distance
    this.spin += (vfNow / CAR.wheelR) * dt;
    this.distance += Math.abs(vfNow) * dt;

    if (ctl.reset) this.resetTo(this.z, clamp(this.u, -2.2, 2.2), roadYaw(this.z));
  }

  /** Recover automatically if the car ends up stuck in the flooded paddies. */
  checkStuck(dt: number): void {
    if (this.surface.kind === "water" && this.speed < 1.2) this.stuckT += dt;
    else this.stuckT = 0;
    if (this.stuckT > 2.4) {
      this.stuckT = 0;
      this.resetTo(this.z, -0.9, roadYaw(this.z));
    }
  }

  private shift(dir: number): void {
    this.gear = clamp(this.gear + dir, 1, 6);
    this.shiftT = 0.16;
    this.clutch = 0.1;
  }

  private torqueCurve(rpm: number): number {
    const t = clamp((rpm - 700) / (CAR.redline - 700), 0, 1);
    // A broad plateau: strong from 2500 to 5500, soft at both ends.
    return clamp(0.42 + 0.66 * Math.sin(Math.PI * Math.pow(t, 0.72)) - 0.1 * t, 0.3, 1.0);
  }

  /** Six collision probes around the shell; kills the normal velocity and spins the car. */
  private collide(blocked: (x: number, z: number, r: number) => Contact): void {
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    const probes: [number, number, number][] = [
      [-1.62, -0.72, 0.5],
      [-1.62, 0.72, 0.5],
      [1.62, -0.72, 0.5],
      [1.62, 0.72, 0.5],
      [-2.0, 0, 0.45],
      [1.95, 0, 0.45],
    ];
    for (const [ahead, side, rad] of probes) {
      const px = this.x + fx * ahead + rx * side;
      const pz = this.z + fz * ahead + rz * side;
      const c = blocked(px, pz, rad);
      if (c.pen <= 0) continue;
      // Push the whole shell out along the surface normal.
      this.x += c.nx * c.pen;
      this.z += c.nz * c.pen;
      const vn = this.vx * c.nx + this.vz * c.nz;
      if (vn >= 0) continue;
      const lx = px - this.x, lz = pz - this.z;
      const j = -vn * CAR.mass * 0.55;
      this.vx += (c.nx * j) / CAR.mass;
      this.vz += (c.nz * j) / CAR.mass;
      // Angular impulse about the CG (2D cross product of lever × impulse).
      this.yawRate += (lx * c.nz * j - lz * c.nx * j) / CAR.inertia;
      this.bump = Math.max(this.bump, clamp(-vn / 14, 0, 1));
      this.damage = Math.min(1, this.damage + Math.max(0, -vn - 5) * 0.004);
      if (-vn > 6) {
        this.vx *= 0.82;
        this.vz *= 0.82;
      }
    }
  }

  private autoControls(dt: number): CarControls {
    const speed = this.speed;
    const la = 11 + speed * 0.75;
    const zt = this.z - Math.cos(this.yaw) * la;
    const xt = roadX(zt) - 0.85;
    const want = Math.atan2(this.x - xt, this.z - zt);
    const err = wrapPi(want - this.yaw);
    const steer = clamp(err * 2.6 + this.yawRate * 0.15, -1, 1);
    const target = 27;
    const throttle = speed < target ? 1 : 0;
    const brake = speed > target + 4 ? 0.7 : 0;
    void dt;
    return { throttle, brake, steer, handbrake: 0, nitro: false, reset: false };
  }
}

export { SUB as CAR_STEP };
