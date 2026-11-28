import * as THREE from "three";
import { damp, clamp } from "../core/rng";
import { roadX, surfaceAt } from "../world/road";
import type { CarPhysics } from "./physics";
import type { CarModel } from "./model";

/**
 * Chase / cockpit / trackside camera for the rally car. The chase rig follows the direction of
 * travel rather than the body, so a drift visibly rotates the car under the lens; speed opens the
 * field of view, rough ground and landings shake it, and mouse look orbits without ever leaving the
 * car behind.
 */

export type CarCamMode = "chase" | "close" | "hood" | "cockpit" | "drone" | "trackside" | "custom";

const MODES: CarCamMode[] = ["chase", "close", "hood", "cockpit", "drone", "trackside"];
const BASE_FOV = 54;
const COCKPIT_FOV = 68;
const NEAR_CHASE = 0.16;
const NEAR_COCKPIT = 0.03;

const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class CarCamera {
  readonly cam: THREE.PerspectiveCamera;
  mode: CarCamMode = "chase";
  /** Mouse look is disabled for scripted captures. */
  mouseLook = true;
  /** Orbit offsets (radians) from mouse look; eased back to zero after a quiet spell. */
  private lookYaw = 0;
  private lookPitch = 0;
  private lookYawS = 0;
  private lookPitchS = 0;
  private lookIdle = 99;
  private yaw = 0;
  private init = false;
  private seeded = false;
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3();
  private fov = BASE_FOV;
  /** 0…1 camera shake energy, decays every frame. */
  private trauma = 0;
  private shakeT = 0;
  /** Trackside rig: where it sits and how long until it repositions. */
  private trackZ = 0;
  private trackSide = 1;
  private trackT = 0;
  /** Capture mode eye / target, in world space. */
  readonly customPos = new THREE.Vector3();
  readonly customLook = new THREE.Vector3();
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private eye = new THREE.Vector3();
  private target = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);

  constructor(aspect: number) {
    this.cam = new THREE.PerspectiveCamera(BASE_FOV, aspect, NEAR_CHASE, 4200);
  }

  /** Bump the camera (landings, collisions, kerbs). */
  kick(strength: number): void {
    this.trauma = Math.min(1, this.trauma + strength);
  }

  lookBy(mx: number, my: number): void {
    if (!this.mouseLook) return;
    if (this.mode === "cockpit" || this.mode === "hood") {
      this.lookYaw = clamp(this.lookYaw - mx * 0.0026, -1.5, 1.5);
      this.lookPitch = clamp(this.lookPitch - my * 0.0022, -0.7, 0.6);
    } else {
      this.lookYaw = clamp(this.lookYaw - mx * 0.0042, -2.6, 2.6);
      this.lookPitch = clamp(this.lookPitch + my * 0.0032, -0.2, 0.95);
    }
    this.lookIdle = 0;
  }

  get lookState(): { yaw: number; pitch: number } {
    return { yaw: this.lookYawS, pitch: this.lookPitchS };
  }

  /** V: cockpit ↔ chase. */
  toggle(): void {
    this.mode = this.mode === "cockpit" || this.mode === "hood" ? "chase" : "cockpit";
    this.init = false;
    this.seeded = false;
  }

  /** C: cycle through the rigs. */
  cycle(): void {
    const i = MODES.indexOf(this.mode);
    this.mode = MODES[(i < 0 ? 0 : i + 1) % MODES.length];
    this.init = false;
    this.seeded = false;
  }

  setMode(m: CarCamMode): void {
    this.mode = m;
    this.init = false;
    this.seeded = false;
  }

  /** Snap the camera to a pose (capture tooling). */
  setCustom(px: number, py: number, pz: number, lx: number, ly: number, lz: number): void {
    this.mode = "custom";
    this.customPos.set(px, py, pz);
    this.customLook.set(lx, ly, lz);
  }

  /** Ground height at a world point (ramps included), for keeping the lens above the grass. */
  private floor(x: number, z: number): number {
    return surfaceAt(x - roadX(z), z).h;
  }

  update(dt: number, p: CarPhysics, model: CarModel, t: number): void {
    const speed = p.speed;
    // Direction of travel: what the car is actually doing, not where it is pointing.
    const travel = speed > 2.5 ? Math.atan2(-p.vx, -p.vz) : p.yaw;
    const drift = wrapPi(p.yaw - travel);
    const bodyYaw = p.yaw;
    const followYaw = travel + drift * 0.35;
    this.yaw = this.init ? damp(this.yaw, followYaw, 3.6, dt) : followYaw;
    this.init = true;

    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    // Body frame for cockpit / hood (includes pitch and roll so the view leans with the shell).
    const bx = -Math.sin(bodyYaw), bz = -Math.cos(bodyYaw);
    const brx = Math.cos(bodyYaw), brz = -Math.sin(bodyYaw);

    const fast = clamp((speed - 12) / 38, 0, 1);
    const rough = clamp((p.surface.rough - 0.1) * 1.4, 0, 1) * clamp(speed / 18, 0, 1);
    // Terrain roughness and kerbs keep the lens alive even without impacts.
    this.trauma = Math.min(1, this.trauma + (rough * 0.02 + Math.abs(p.bump) * 0.9) * dt * 8);
    this.trauma = Math.max(0, this.trauma - dt * 0.55);
    this.shakeT += dt;
    const shake = this.trauma * this.trauma;
    const shx = (Math.sin(this.shakeT * 37.1) + Math.sin(this.shakeT * 61.7 + 1.7)) * 0.035 * shake;
    const shy = (Math.sin(this.shakeT * 43.3 + 0.4) + Math.sin(this.shakeT * 71.9 + 2.2)) * 0.03 * shake;

    let fov = BASE_FOV + 14 * fast + 7 * p.boost;
    let near = NEAR_CHASE;
    this.eye.copy(this.cam.position);
    this.target.copy(this.look);

    switch (this.mode) {
      case "cockpit":
      case "hood": {
        const cockpit = this.mode === "cockpit";
        model.root.updateMatrixWorld(true);
        if (cockpit) model.eye(this.eye);
        else this.eye.set(0, 1.02, -1.25).applyMatrix4(model.root.matrixWorld);
        // Head bob: a little engine vibration, more on rough ground.
        this.eye.y += Math.sin(t * 46) * 0.0035 + shy * 0.4;
        this.eye.x += shx * 0.4;
        const ahead = cockpit ? 28 : 24;
        // Mouse look turns the head; the aim follows the body's own pitch/roll.
        const aimYaw = this.lookYawS;
        const pitchAim = this.lookPitchS + p.pitch * 0.5 - (cockpit ? 0.06 : 0.09);
        this.target.set(
          this.eye.x - Math.sin(bodyYaw + aimYaw) * ahead * Math.cos(pitchAim),
          this.eye.y + Math.sin(pitchAim) * ahead,
          this.eye.z - Math.cos(bodyYaw + aimYaw) * ahead * Math.cos(pitchAim),
        );
        fov = (cockpit ? COCKPIT_FOV : 60) + 8 * fast;
        near = NEAR_COCKPIT;
        break;
      }
      case "drone": {
        const back = 13 + speed * 0.12;
        const h = 9 + speed * 0.06;
        this.eye.set(p.x - fx * back, p.y + h, p.z - fz * back);
        this.target.set(p.x + fx * 6, p.y + 0.8, p.z + fz * 6);
        fov = 48 + 6 * fast;
        break;
      }
      case "trackside": {
        // Sit at the roadside ahead, let the car approach and pass, then jump to the next corner.
        this.trackT -= dt;
        const ahead = p.z - this.trackZ;
        if (this.trackT <= 0 || ahead < -6 || ahead > 180) {
          this.trackZ = p.z - (55 + Math.random() * 40);
          this.trackSide = Math.random() < 0.5 ? -1 : 1;
          this.trackT = 9;
        }
        const z = this.trackZ;
        const u = this.trackSide * (7.5 + Math.random() * 0.001);
        const x = roadX(z) + u;
        const y = this.floor(x, z) + 1.9;
        this.eye.set(x, y, z);
        this.target.set(p.x, p.y + 0.85, p.z);
        fov = 40;
        break;
      }
      case "close": {
        const back = 3.4 + 0.3 * fast;
        this.eye.set(p.x - fx * back + rx * 0.7, p.y + 1.15, p.z - fz * back + rz * 0.7);
        this.target.set(p.x + fx * 8 + rx * 0.35, p.y + 0.9, p.z + fz * 8 + rz * 0.35);
        fov = 58 + 10 * fast;
        break;
      }
      case "custom":
        this.eye.copy(this.customPos);
        this.target.copy(this.customLook);
        break;
      default: {
        const back = 5.0 + 0.9 * fast;
        const height = 1.95 + 0.25 * fast;
        this.eye.set(
          p.x - fx * back + rx * (0.45 + Math.sin(t * 0.6) * 0.06),
          p.y + height,
          p.z - fz * back + rz * (0.45 + Math.sin(t * 0.6) * 0.06),
        );
        this.target.set(
          p.x + fx * (7 + speed * 0.12) + rx * 0.5,
          p.y + 1.0 + p.pitch * 4,
          p.z + fz * (7 + speed * 0.12) + rz * 0.5,
        );
        break;
      }
    }

    // Mouse orbit (chase-family rigs only): swing the eye around the car, aim stays near it.
    this.lookIdle += dt;
    if (this.lookIdle > 2.2 && speed > 2) {
      this.lookYaw = damp(this.lookYaw, 0, 1.8, dt);
      this.lookPitch = damp(this.lookPitch, 0, 1.8, dt);
    }
    this.lookYawS = damp(this.lookYawS, this.lookYaw, 12, dt);
    this.lookPitchS = damp(this.lookPitchS, this.lookPitch, 12, dt);
    if (this.mode !== "cockpit" && this.mode !== "hood" && this.mode !== "custom") {
      if (Math.abs(this.lookYawS) > 1e-3 || Math.abs(this.lookPitchS) > 1e-3) {
        const pivot = this.eye.clone().setY(p.y + 0.9);
        const o = this.eye.clone().sub(pivot);
        const r = o.length();
        const h = Math.max(Math.hypot(o.x, o.z), 1e-3);
        const el = clamp(Math.atan2(o.y, h) + this.lookPitchS, -0.15, 1.2);
        o.set((o.x / h) * Math.cos(el) * r, Math.sin(el) * r, (o.z / h) * Math.cos(el) * r);
        o.applyAxisAngle(this.up, this.lookYawS);
        this.eye.copy(pivot).add(o);
        this.target.sub(pivot).applyAxisAngle(this.up, this.lookYawS).add(pivot);
      }
    }

    // Never dip the lens into the ground (ramps, crests, paddy banks).
    const floor = this.floor(this.eye.x, this.eye.z) + (this.mode === "cockpit" ? 0.12 : 0.55);
    if (this.eye.y < floor) this.eye.y = floor;

    // Smooth follow for the chase rigs; hard cuts for cockpit / trackside / custom.
    const hard = this.mode === "cockpit" || this.mode === "hood" || this.mode === "trackside" || this.mode === "custom";
    if (hard) {
      this.pos.copy(this.eye);
      this.look.copy(this.target);
    } else {
      if (!this.seeded) {
        this.pos.copy(this.eye);
        this.look.copy(this.target);
        this.seeded = true;
      } else {
        this.pos.x = damp(this.pos.x, this.eye.x, 7, dt);
        this.pos.y = damp(this.pos.y, this.eye.y, 6, dt);
        this.pos.z = damp(this.pos.z, this.eye.z, 7, dt);
        this.look.x = damp(this.look.x, this.target.x, 9, dt);
        this.look.y = damp(this.look.y, this.target.y, 9, dt);
        this.look.z = damp(this.look.z, this.target.z, 9, dt);
      }
    }

    this.cam.position.copy(this.pos);
    this.cam.position.x += shx;
    this.cam.position.y += shy;
    this.m4.lookAt(this.cam.position, this.look, this.up);
    this.q.setFromRotationMatrix(this.m4);
    // A touch of camera roll in a drift, and in the cockpit with the body.
    const roll = this.mode === "cockpit" || this.mode === "hood" ? p.roll * 0.7 : drift * -0.16;
    if (roll) this.q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), roll));
    this.cam.quaternion.slerp(this.q, hard ? 1 : 1 - Math.exp(-dt * 10));
    this.fov = damp(this.fov, fov, 4, dt);
    this.cam.fov = this.fov;
    this.cam.near = near;
    this.cam.updateProjectionMatrix();
    this.cam.updateMatrixWorld();
  }
}
