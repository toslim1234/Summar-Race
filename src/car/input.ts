import type { CarControls } from "./physics";

/**
 * Car input: keyboard, gamepad and on-screen touch, merged into one analogue control state.
 *
 *   W / ↑  throttle      S / ↓  brake · reverse
 *   A D / ← →  steer     Space  handbrake
 *   Shift  nitro         R      reset on the road
 *   V  view              C      camera        T  time of day
 *   Y (pad) camera       Start (pad) pause
 */

export interface CarInputHooks {
  onView?: () => void;
  onCamera?: () => void;
  onTime?: () => void;
  onReset?: () => void;
  onPause?: () => void;
}

interface Touch {
  left: number;
  right: number;
  gas: number;
  brake: number;
  hand: number;
  nitro: number;
}

const DEAD = 0.14;
const dz = (v: number) => (Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD));

export class CarInput {
  private readonly keys = new Set<string>();
  private readonly touch: Touch = { left: 0, right: 0, gas: 0, brake: 0, hand: 0, nitro: 0 };
  private readonly unbound: (() => void)[] = [];
  /** Latest merged state; `read()` refreshes it. */
  readonly controls: CarControls = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: false, reset: false };
  private padIndex: number | null = null;
  private resetLatch = false;

  constructor(
    private readonly onFirst: () => void,
    private readonly hooks: CarInputHooks = {},
  ) {
    const down = (e: KeyboardEvent) => {
      if (e.repeat) {
        if (this.captures(e.code)) e.preventDefault();
        return;
      }
      this.onFirst();
      this.keys.add(e.code);
      switch (e.code) {
        case "KeyV":
          this.hooks.onView?.();
          break;
        case "KeyC":
          this.hooks.onCamera?.();
          break;
        case "KeyT":
          this.hooks.onTime?.();
          break;
        case "KeyR":
          this.resetLatch = true;
          break;
        case "Escape":
          this.hooks.onPause?.();
          break;
      }
      if (this.captures(e.code)) e.preventDefault();
    };
    const up = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
      if (this.captures(e.code)) e.preventDefault();
    };
    const blur = () => {
      this.keys.clear();
      this.touch.left = this.touch.right = this.touch.gas = this.touch.brake = this.touch.hand = this.touch.nitro = 0;
    };
    addEventListener("keydown", down);
    addEventListener("keyup", up);
    addEventListener("blur", blur);
    this.unbound.push(() => removeEventListener("keydown", down), () => removeEventListener("keyup", up), () => removeEventListener("blur", blur));

    const pad = (e: GamepadEvent) => {
      this.padIndex = e.gamepad.index;
    };
    addEventListener("gamepadconnected", pad);
    this.unbound.push(() => removeEventListener("gamepadconnected", pad));

    this.bindTouch();
  }

  /** Merge keyboard, pad and touch into `controls`. Call once per frame. */
  read(): CarControls {
    const k = this.keys;
    const c = this.controls;
    let steer = (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0) - (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0);
    let gas = k.has("KeyW") || k.has("ArrowUp") ? 1 : 0;
    let brake = k.has("KeyS") || k.has("ArrowDown") ? 1 : 0;
    let hand = k.has("Space") ? 1 : 0;
    let nitro = k.has("ShiftLeft") || k.has("ShiftRight");

    // Touch buttons are analogue (pressure-style ramps live in the HUD, not here).
    steer += this.touch.left - this.touch.right;
    gas = Math.max(gas, this.touch.gas);
    brake = Math.max(brake, this.touch.brake);
    hand = Math.max(hand, this.touch.hand);
    nitro = nitro || this.touch.nitro > 0.5;

    // Gamepad: left stick steer, triggers throttle / brake, A handbrake, X nitro.
    const pad = this.pad();
    if (pad) {
      const ax = dz(pad.axes[0] ?? 0);
      steer += -ax;
      const rt = pad.buttons[7]?.value ?? 0;
      const lt = pad.buttons[6]?.value ?? 0;
      gas = Math.max(gas, rt);
      brake = Math.max(brake, lt);
      if (pad.buttons[0]?.pressed) hand = 1;
      if (pad.buttons[2]?.pressed) nitro = true;
      if (this.edge(3, !!pad.buttons[3]?.pressed)) this.hooks.onCamera?.();
      if (this.edge(9, !!pad.buttons[9]?.pressed)) this.hooks.onPause?.();
    }

    c.steer = Math.max(-1, Math.min(1, steer));
    c.throttle = Math.max(0, Math.min(1, gas));
    c.brake = Math.max(0, Math.min(1, brake));
    c.handbrake = Math.max(0, Math.min(1, hand));
    c.nitro = nitro;
    c.reset = this.resetLatch;
    this.resetLatch = false;
    return c;
  }

  /** Release the reset latch without consuming it (after a reset has been applied). */
  clearReset(): void {
    this.resetLatch = false;
  }

  dispose(): void {
    for (const f of this.unbound) f();
    this.unbound.length = 0;
  }

  private captures(code: string): boolean {
    return (
      code === "KeyW" || code === "KeyA" || code === "KeyS" || code === "KeyD" ||
      code === "ArrowUp" || code === "ArrowDown" || code === "ArrowLeft" || code === "ArrowRight" ||
      code === "Space" || code === "ShiftLeft" || code === "ShiftRight"
    );
  }

  private pad(): Gamepad | null {
    if (this.padIndex !== null) {
      const p = navigator.getGamepads?.()[this.padIndex];
      if (p) return p;
    }
    const all = navigator.getGamepads?.() ?? [];
    for (const p of all) if (p) {
      this.padIndex = p.index;
      return p;
    }
    return null;
  }

  private readonly padHeld = new Map<number, boolean>();
  /** True on the frame a pad button goes down. */
  private edge(button: number, down: boolean): boolean {
    const was = this.padHeld.get(button) ?? false;
    this.padHeld.set(button, down);
    return down && !was;
  }

  private bindTouch(): void {
    const hold = (el: HTMLElement, set: (v: number) => void) => {
      let active = 0;
      const on = (e: PointerEvent) => {
        e.preventDefault();
        this.onFirst();
        active++;
        set(1);
        el.classList.add("on");
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          /* not capture-capable */
        }
      };
      const off = (e: PointerEvent) => {
        e.preventDefault();
        active = Math.max(0, active - 1);
        if (active === 0) {
          set(0);
          el.classList.remove("on");
        }
      };
      el.addEventListener("pointerdown", on);
      el.addEventListener("pointerup", off);
      el.addEventListener("pointercancel", off);
      el.addEventListener("lostpointercapture", off);
      this.unbound.push(() => {
        el.removeEventListener("pointerdown", on);
        el.removeEventListener("pointerup", off);
        el.removeEventListener("pointercancel", off);
        el.removeEventListener("lostpointercapture", off);
      });
    };
    const ids: [string, keyof Touch][] = [
      ["t-left", "left"],
      ["t-right", "right"],
      ["t-gas", "gas"],
      ["t-brake", "brake"],
      ["t-hand", "hand"],
      ["t-nitro", "nitro"],
    ];
    for (const [id, key] of ids) {
      const el = document.getElementById(id);
      if (el) hold(el, (v) => (this.touch[key] = v));
    }
  }
}
