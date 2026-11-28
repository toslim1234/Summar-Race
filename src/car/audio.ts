import { clamp } from "../core/rng";
import type { CarPhysics } from "./physics";

/**
 * Car soundscape — synthesised at runtime with Web Audio (no audio files), in the same spirit as the
 * bicycle's `RideAudio`: an engine built from a stack of detuned saws through a throttle-driven
 * low-pass, a turbo whistle that follows the boost, tyre and gravel noise that reacts to slip and
 * surface, wind that rises with speed, and a compressor/limiter bus so the mix never clips.
 *
 * Wiring:
 *   const audio = new CarAudio();
 *   new CarInput(() => audio.start(), …);   // start() must run inside a user gesture
 *   audio.update(dt, physics, { near: world.closeness(px, pz) });   // every frame
 *   audio.bump(0.8);  audio.beep(880, 0.12);  audio.toggleMute();
 */

type Ctx = AudioContext;

interface Layer {
  gain: GainNode;
  filter: BiquadFilterNode;
  src: AudioBufferSourceNode;
}

export class CarAudio {
  state: "idle" | "running" | "paused" = "idle";
  /** 0…1 master volume, before mute. */
  volume = 0.9;
  private ctx: Ctx | null = null;
  private master: GainNode | null = null;
  private bus: GainNode | null = null;
  private comp: DynamicsCompressorNode | null = null;
  private noise: AudioBuffer | null = null;
  private muted = false;

  /** Mute state (the HUD badge and the pause menu both read it). */
  get isMuted(): boolean {
    return this.muted;
  }

  // engine
  private oscA: OscillatorNode | null = null;
  private oscB: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private oscGainA: GainNode | null = null;
  private oscGainB: GainNode | null = null;
  private oscGainSub: GainNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private engGain: GainNode | null = null;
  private intake: Layer | null = null;
  private turbo: OscillatorNode | null = null;
  private turboGain: GainNode | null = null;
  // tyres / wind
  private tyre: Layer | null = null;
  private gravel: Layer | null = null;
  private skid: Layer | null = null;
  private wind: Layer | null = null;
  private splash: Layer | null = null;
  private shiftT = 0;
  private lastGear = 1;
  private shiftDuck = 0;

  /** Build the graph. Must be called from a user gesture. */
  start(): void {
    if (this.ctx) {
      if (this.ctx.state === "suspended") void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC({ latencyHint: "interactive" }));
    const master = (this.master = ctx.createGain());
    master.gain.value = this.muted ? 0 : this.volume;
    // A gentle glue compressor then a fast limiter, so impacts never clip the master.
    const comp = (this.comp = ctx.createDynamicsCompressor());
    comp.threshold.value = -16;
    comp.knee.value = 18;
    comp.ratio.value = 3;
    comp.attack.value = 0.006;
    comp.release.value = 0.22;
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -3;
    limit.knee.value = 0;
    limit.ratio.value = 20;
    limit.attack.value = 0.001;
    limit.release.value = 0.08;
    const bus = (this.bus = ctx.createGain());
    bus.gain.value = 0.9;
    bus.connect(comp).connect(limit).connect(master).connect(ctx.destination);

    this.noise = this.makeNoise(ctx, 2.4);

    // ---- engine: three detuned saws + sub, through a low-pass that opens with throttle
    const engGain = (this.engGain = ctx.createGain());
    engGain.gain.value = 0;
    const filt = (this.engFilter = ctx.createBiquadFilter());
    filt.type = "lowpass";
    filt.frequency.value = 900;
    filt.Q.value = 1.1;
    const shaper = ctx.createWaveShaper();
    shaper.curve = this.saturate(2.4);
    engGain.connect(filt).connect(shaper).connect(bus);

    const mk = (type: OscillatorType, detune: number, gain: number): [OscillatorNode, GainNode] => {
      const o = ctx.createOscillator();
      o.type = type;
      o.detune.value = detune;
      const g = ctx.createGain();
      g.gain.value = gain;
      o.connect(g).connect(engGain);
      o.start();
      return [o, g];
    };
    [this.oscA, this.oscGainA] = mk("sawtooth", -7, 0.34);
    [this.oscB, this.oscGainB] = mk("square", 9, 0.16);
    [this.oscSub, this.oscGainSub] = mk("sine", 0, 0.42);

    // Intake roar: band-passed noise that thickens under load.
    this.intake = this.loopNoise(ctx, "bandpass", 520, 1.6, 0, bus);

    // Turbo whistle: a sine that climbs with boost.
    const turbo = (this.turbo = ctx.createOscillator());
    turbo.type = "sine";
    turbo.frequency.value = 900;
    const tg = (this.turboGain = ctx.createGain());
    tg.gain.value = 0;
    turbo.connect(tg).connect(bus);
    turbo.start();

    // ---- tyres: rolling rumble, gravel crunch, skid squeal, wind, water splash
    this.tyre = this.loopNoise(ctx, "bandpass", 420, 1.0, 0.0001, bus);
    this.gravel = this.loopNoise(ctx, "bandpass", 2400, 0.9, 0.0001, bus);
    this.skid = this.loopNoise(ctx, "bandpass", 1650, 7, 0.0001, bus);
    this.wind = this.loopNoise(ctx, "lowpass", 620, 0.7, 0.0001, bus);
    this.splash = this.loopNoise(ctx, "lowpass", 1100, 0.6, 0.0001, bus);

    this.state = "running";
  }

  /** Per-frame mix. */
  update(dt: number, p: CarPhysics, extra: { near?: { trees: number; houses: number }; race?: number } = {}): void {
    const ctx = this.ctx;
    if (!ctx || this.state !== "running") return;
    const now = ctx.currentTime;
    const t = clamp(dt, 0, 0.1);
    const speed = p.speed;
    const rpm = p.rpm;

    // Engine note: firing frequency of a four-cylinder (rpm/60 × 2), doubled for the dominant
    // harmonic, with the sub an octave down.
    const fire = (rpm / 60) * 2;
    const f = clamp(fire * 2, 42, 340);
    const load = clamp(p.throttle * 0.85 + 0.15, 0, 1);
    const set = (param: AudioParam, v: number, k = 0.05) => param.setTargetAtTime(v, now, k);
    if (this.oscA) set(this.oscA.frequency, f, 0.03);
    if (this.oscB) set(this.oscB.frequency, f * 1.5, 0.03);
    if (this.oscSub) set(this.oscSub.frequency, f * 0.5, 0.04);
    if (this.oscGainA) set(this.oscGainA.gain, 0.3 + 0.14 * load, 0.06);
    if (this.oscGainB) set(this.oscGainB.gain, 0.1 + 0.12 * load, 0.06);
    if (this.oscGainSub) set(this.oscGainSub.gain, 0.32 + 0.1 * load, 0.06);

    // Gear change: duck the engine and drop a clunk.
    if (p.gear !== this.lastGear) {
      if (this.shiftT <= 0) {
        this.shiftT = 0.14;
        this.shiftDuck = 1;
        this.thump(0.35, 150);
      }
      this.lastGear = p.gear;
    }
    this.shiftT -= t;
    this.shiftDuck = Math.max(0, this.shiftDuck - t * 7);
    const airGain = (0.05 + 0.2 * load) * (1 - 0.45 * this.shiftDuck);
    if (this.engGain) set(this.engGain.gain, airGain, 0.05);
    if (this.engFilter) set(this.engFilter.frequency, 480 + 2600 * load + speed * 9, 0.06);
    if (this.intake) {
      set(this.intake.gain.gain, 0.03 + 0.11 * load, 0.05);
      set(this.intake.filter.frequency, 380 + 900 * load, 0.05);
    }
    if (this.turbo) set(this.turbo.frequency, 700 + p.boost * 1900 + speed * 5, 0.08);
    if (this.turboGain) set(this.turboGain.gain, p.boost * 0.035, 0.06);

    // Tyres: rumble grows with speed, gravel with the surface, squeal with lateral slip.
    const v = clamp(speed / 42, 0, 1.4);
    const gravel = p.surface.kind === "dirt" ? 1 : p.surface.kind === "grass" ? 0.55 : p.surface.kind === "verge" ? 0.4 : 0;
    const wet = p.surface.kind === "water" ? 1 : 0;
    if (this.tyre) {
      set(this.tyre.gain.gain, v * 0.05 + p.slip * 0.02, 0.05);
      set(this.tyre.filter.frequency, 300 + speed * 9 + p.surface.rough * 300, 0.08);
    }
    if (this.gravel) {
      set(this.gravel.gain.gain, (gravel * (0.035 + 0.13 * v) + wet * v * 0.1) * (p.onGround ? 1 : 0), 0.05);
      set(this.gravel.filter.frequency, 1800 + speed * 14, 0.08);
    }
    if (this.skid) set(this.skid.gain.gain, p.slip * (0.02 + 0.1 * v) * (p.onGround ? 1 : 0), 0.05);
    if (this.wind) {
      set(this.wind.gain.gain, 0.006 + v * v * 0.09, 0.08);
      set(this.wind.filter.frequency, 400 + speed * 16, 0.1);
    }
    if (this.splash) {
      set(this.splash.gain.gain, p.spray * 0.12 * (wet ? 1 : 0.25), 0.06);
      set(this.splash.filter.frequency, 700 + speed * 8, 0.08);
    }
    // Birds quieten near houses, and the engine masks them at speed anyway (ambience stays in
    // RideAudio; the car mix only needs the mechanical layers).
    void extra;
  }

  /** Landing / collision thud. */
  bump(strength: number): void {
    const s = clamp(strength, 0, 1);
    if (s < 0.02) return;
    this.thump(s * 0.8, 90 + 80 * (1 - s));
    this.crack(s * 0.5);
  }

  /** Countdown / checkpoint chime. */
  beep(freq = 880, dur = 0.12, gain = 0.09): void {
    const ctx = this.ctx;
    if (!ctx || !this.bus || this.state !== "running") return;
    const now = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = "triangle";
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(gain, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    o.connect(g).connect(this.bus);
    o.start(now);
    o.stop(now + dur + 0.03);
  }

  setPaused(p: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.state = p ? "paused" : "running";
    if (p) void ctx.suspend();
    else void ctx.resume();
  }

  setMasterVolume(v: number): void {
    this.volume = clamp(v, 0, 1);
    this.applyMute();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.applyMute();
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /** M = mute. Returns an unbind function. */
  bindKeys(target: Window = window): () => void {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "KeyM" && !e.repeat) this.toggleMute();
    };
    target.addEventListener("keydown", onKey);
    return () => target.removeEventListener("keydown", onKey);
  }

  dispose(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    try {
      void ctx.close();
    } catch {
      /* already closed */
    }
    this.ctx = null;
    this.state = "idle";
  }

  // ------------------------------------------------------------------ internals

  private applyMute(): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, ctx.currentTime, 0.03);
  }

  private makeNoise(ctx: Ctx, seconds: number): AudioBuffer {
    const n = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    // Brown-ish noise reads warmer than white; a touch of white keeps the gravel crisp.
    let b = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1;
      b = (b + 0.04 * w) / 1.04;
      d[i] = b * 2.4 + w * 0.25;
    }
    return buf;
  }

  private loopNoise(
    ctx: Ctx,
    type: BiquadFilterType,
    freq: number,
    q: number,
    gain: number,
    dest: AudioNode,
  ): Layer {
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(filter).connect(g).connect(dest);
    src.start(0, Math.random() * 1.5);
    return { gain: g, filter, src };
  }

  private saturate(k: number): Float32Array<ArrayBuffer> {
    const n = 1024;
    const c = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      c[i] = Math.tanh(x * k) / Math.tanh(k);
    }
    return c;
  }

  /** Low-frequency body thump with a fast decay (landings, kerbs, collisions). */
  private thump(strength: number, freq: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.bus || this.state !== "running") return;
    const now = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(freq, now);
    o.frequency.exponentialRampToValueAtTime(Math.max(28, freq * 0.45), now + 0.18);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(strength * 0.5, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    o.connect(g).connect(this.bus);
    o.start(now);
    o.stop(now + 0.25);
  }

  /** Short filtered-noise crack for gravel and impacts. */
  private crack(strength: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.bus || !this.noise || this.state !== "running") return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filt = ctx.createBiquadFilter();
    filt.type = "bandpass";
    filt.frequency.value = 1200 + Math.random() * 900;
    filt.Q.value = 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(strength * 0.28, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    src.connect(filt).connect(g).connect(this.bus);
    src.start(now, Math.random() * 1.8, 0.14);
  }
}
