import * as THREE from "three";
import { G, REFL } from "./render/materials";
import { Post } from "./render/post";
import { PaddyReflection, SunShadow } from "./render/lightpasses";
import { World, protoSteps } from "./world/chunks";
import { Sky } from "./world/sky";
import { Birds } from "./world/birds";
import { Fireflies } from "./world/fireflies";
import { roadX, roadYaw } from "./world/road";
import { CAR, CAR_STEP, CarPhysics, NO_INPUT } from "./car/physics";
import { CarModel, type CarVisual } from "./car/model";
import { Dust } from "./car/dust";
import { CarCamera, type CarCamMode } from "./car/camera";
import { CarAudio } from "./car/audio";
import { CarInput } from "./car/input";
import { Race, START_Z, formatTime } from "./car/race";
import { RaceGates } from "./car/gates";
import { Hud } from "./car/hud";
import { Loader, fatal, type Stage } from "./loader";
import { Pause } from "./pause";
import { precompile, warmDraws } from "./render/precompile";
import { leafAtlas } from "./render/leafAtlas";
import { signAtlas } from "./render/signAtlas";
import { TimeOfDay, type Preset } from "./world/timeofday";
import { Profiler } from "./render/profiler";
import { specializeUber } from "./render/materials";

const params = new URLSearchParams(location.search);
const AUTOPLAY = params.has("autoplay") && params.get("autoplay") !== "0";
const KUWA = params.get("kuwahara") !== "0";
const SKIP_INTRO = params.has("skipintro") && params.get("skipintro") !== "0";
const NO_HUD = params.has("nohud") || AUTOPLAY;
const TOUCH = params.has("touch") || matchMedia("(pointer: coarse)").matches;
// Native/mobile builds default to the light path; ?quality=high forces the desktop look.
const LOW = (params.get("quality") ?? (TOUCH ? "low" : "high")) === "low";
const W_BOOT = 0.03, W_SKY = 0.04, W_PROTOS = 0.05, W_CHUNKS = 0.06, W_CAR = 0.01, W_COMPILE = 0.15, W_DRAW = 0.6, W_WARM = 0.06;

if (!document.createElement("canvas").getContext("webgl2")) {
  fatal("This browser can't draw the rally", "Summer Cycle Rally needs WebGL 2. Try an up-to-date Chrome, Edge, Firefox or Safari, and check that hardware acceleration is turned on.");
  throw new Error("WebGL2 unavailable");
}
let renderer: THREE.WebGLRenderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance", stencil: false });
} catch (e) {
  fatal("The graphics couldn't start", "Your browser refused to create a WebGL 2 context. Closing other 3D tabs or restarting the browser usually helps.");
  throw e;
}
renderer.domElement.addEventListener("webglcontextlost", (e) => {
  e.preventDefault();
  fatal("The graphics took a break", "The GPU reset or the browser reclaimed the 3D context. Reload to get back on the road.");
});
renderer.domElement.addEventListener("webglcontextrestored", () => location.reload());
// The car is faster than the bike, so a frame can cover more ground: cap the pixel ratio a touch
// lower and let the adaptive MSAA step down on phones.
renderer.setPixelRatio(LOW ? 1 : Math.min(devicePixelRatio, TOUCH ? 1.35 : 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.autoClear = true;
renderer.info.autoReset = false;
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);
G.uLeafTex.value = leafAtlas(renderer);
G.uSignTex.value = signAtlas(renderer);

const loader = new Loader(SKIP_INTRO);
(window as unknown as { __loader: Loader }).__loader = loader;
loader.advance(W_BOOT, "trees");
const bootLog: [string, number][] = [];
const bootT0 = performance.now();
const yieldToPaint = () =>
  new Promise<void>((res) => {
    const to = setTimeout(res, 120);
    requestAnimationFrame(() => setTimeout(() => (clearTimeout(to), res()), 0));
  });
async function step<T>(label: string, stage: Stage, weight: number, fn: () => T): Promise<T> {
  const s = performance.now();
  const out = fn();
  bootLog.push([label, Math.round(performance.now() - s)]);
  loader.advance(weight, stage);
  await yieldToPaint();
  return out;
}
await yieldToPaint();

const scene = new THREE.Scene();
const protoSteps_ = protoSteps();
for (let i = 0; i < protoSteps_.length; i++)
  await step(`proto${i}`, i < protoSteps_.length * 0.55 ? "trees" : "grass", W_PROTOS / protoSteps_.length, protoSteps_[i]);
const world = new World(false);
const CHUNK_STAGES: Stage[] = ["rice", "houses", "poles", "road"];
for (let k = 0; k < World.CHUNKS; k++)
  await step(`chunk${k}`, CHUNK_STAGES[Math.floor((k / World.CHUNKS) * CHUNK_STAGES.length)], W_CHUNKS / World.CHUNKS, () => world.addChunk(k));
if (LOW) world.setTreeFar(75);
if (!params.has("nospec")) world.specialize();
scene.add(world.root);

const sky = await step("sky", "sky", W_SKY, () => new Sky());
scene.add(sky.group);
scene.add(sky.motes);

// ---- the car
const car = await step("car", "rider", W_CAR, () => new CarModel());
scene.add(car.root);
const dust = new Dust(LOW ? 90 : 260);
scene.add(dust.mesh);
const gates = new RaceGates();
scene.add(gates.group);
const birds = new Birds();
scene.add(birds.group);
const fireflies = new Fireflies(LOW ? 45 : 110);
scene.add(fireflies.mesh);

const shadow = new SunShadow(LOW ? 1024 : 2048, LOW ? 42 : 55);
const reflection = new PaddyReflection(Math.floor(innerWidth * (LOW ? 0.25 : 0.5)), Math.floor(innerHeight * (LOW ? 0.25 : 0.5)));
if (LOW) REFL.uReflOn.value = 0;

const startParam = params.get("start");
const phys = new CarPhysics(startParam !== null && Number.isFinite(Number(startParam)) ? Number(startParam) : START_Z);
phys.autopilot = AUTOPLAY;
const cam = new CarCamera(innerWidth / innerHeight);
const camParam = params.get("cam");
if (camParam) cam.setMode(camParam as CarCamMode);
cam.mouseLook = !AUTOPLAY;
const race = new Race();
race.sync(phys);
const post = new Post(renderer, innerWidth, innerHeight, { kuwahara: KUWA && !LOW, msaa: params.has("msaa") ? Number(params.get("msaa")) : LOW ? 0 : 4 });
const prof = new Profiler(renderer, params.has("prof"));
post.prof = prof;
const tod = new TimeOfDay(post, shadow, params);
const hud = new Hud();
hud.setVisible(!NO_HUD);
if (TOUCH) document.body.classList.add("touch");
const audio = new CarAudio();
audio.bindKeys();
race.onBeep = (f, d, g) => audio.beep(f, d, g);
race.onLap = (lap, time, best) => {
  hud.flash(`LAP ${lap}  ${formatTime(time)}${best ? "  BEST" : ""}`, 2.2);
  cam.kick(0.25);
};

// ---- input
const carInput = new CarInput(
  () => audio.start(),
  {
    onView: () => cam.toggle(),
    onCamera: () => cam.cycle(),
    onReset: () => phys.resetTo(phys.z, Math.max(-2.2, Math.min(2.2, phys.u)), roadYaw(phys.z)),
  },
);

// ---- mouse look / pointer lock
const canvasEl = renderer.domElement;
const lockPointer = () => {
  try {
    const p = canvasEl.requestPointerLock() as unknown as Promise<void> | undefined;
    p?.catch?.(() => {});
  } catch {
    /* not allowed here */
  }
};
addEventListener("pointermove", (e) => {
  if (document.pointerLockElement === canvasEl) cam.lookBy(e.movementX, e.movementY);
});

const FULLSCREEN = params.get("fs") !== "0";
const pause = new Pause(canvasEl, {
  onPause: () => audio.setPaused(true),
  onResume: (viaGesture) => {
    audio.setPaused(false);
    last = performance.now();
    if (viaGesture && !AUTOPLAY) lockPointer();
  },
  lookHint: () => {},
});

addEventListener("resize", () => {
  renderer.setSize(innerWidth, innerHeight);
  cam.cam.aspect = innerWidth / innerHeight;
  cam.cam.updateProjectionMatrix();
  post.setSize(innerWidth, innerHeight);
  reflection.setSize(Math.floor(innerWidth * (LOW ? 0.25 : 0.5)), Math.floor(innerHeight * (LOW ? 0.25 : 0.5)));
  if (pause.paused) post.render(scene, cam.cam, t);
});

// ---- adaptive MSAA (steps x4 → x2 → 0 when frames really miss the display's refresh)
const MSAA_PINNED = params.has("msaa");
const AA = { run: 0, calib: [] as number[], refresh: 0, win: [] as number[], winSum: 0, check: 0, bad: 0, cooldown: 0, log: [] as string[] };
const REFRESH_HZ = [240, 165, 144, 120, 100, 90, 75, 60, 50];
function adaptAA(interval: number): void {
  if (MSAA_PINNED || post.msaa === 0 || !started || waiting || document.hidden || interval > 250) return;
  AA.run += interval;
  if (AA.run < 1000) return;
  if (!AA.refresh) {
    AA.calib.push(interval);
    if (AA.run < 3000) return;
    const s = [...AA.calib].sort((a, b) => a - b);
    const med = s[Math.floor(s.length / 2)], p10 = s[Math.floor(s.length * 0.1)];
    const tight = (med - p10) / med < 0.1;
    const snap = REFRESH_HZ.find((h) => Math.abs(1000 / h - med) / (1000 / h) < 0.08);
    const hz = med < 12 ? (snap ?? 1000 / med) : (tight && snap) || 60;
    AA.refresh = 1000 / hz;
    AA.log.push(`refresh ${Math.round(hz)} Hz`);
    return;
  }
  AA.win.push(interval);
  AA.winSum += interval;
  while (AA.winSum > 3000) AA.winSum -= AA.win.shift()!;
  AA.cooldown -= interval;
  AA.check += interval;
  if (AA.check < 1000) return;
  AA.check = 0;
  if (AA.cooldown > 0) return;
  const limit = Math.max(AA.refresh, 1000 / 75) * 1.25;
  const over = AA.win.filter((d) => d > limit).length / AA.win.length;
  AA.bad = over > 0.2 ? AA.bad + 1 : 0;
  if (AA.bad >= 2) {
    const n = post.msaa > 2 ? 2 : 0;
    AA.log.push(`msaa ${n}`);
    post.setMsaa(n);
    AA.bad = 0;
    AA.cooldown = 6000;
    AA.win.length = 0;
    AA.winSum = 0;
  }
}

// ---- precompile + warm draws behind the veil
{
  let done = 0;
  await precompile(renderer, scene, cam.cam, post, shadow, (f) => {
    loader.advance((f - done) * W_COMPILE, "paint");
    done = f;
  }, yieldToPaint);
  const [first, ...rest] = world.root.children;
  const parts = [...first.children, ...rest, sky.group, sky.motes, car.root, dust.mesh, gates.group, birds.group];
  let tp = performance.now();
  await warmDraws(renderer, scene, cam.cam, post, shadow, parts, (i) => {
    const n = performance.now();
    bootLog.push([`draw${i}`, Math.round(n - tp)]);
    tp = n;
    loader.advance(W_DRAW / parts.length, i < parts.length - 3 ? "paint" : "cicadas");
  }, yieldToPaint);
}
if (!params.has("nospec")) for (const o of [birds.group, fireflies.mesh]) specializeUber(o);

let frames = 0;
let fpsT = 0;
let fps = 0;
const fpsLog: number[] = [];
let last = performance.now();
let t = 0;
let acc = 0;
const shadowCenter = new THREE.Vector3();
const actor = new THREE.Vector3();
let started = false;
let waiting = false;
let warm = 0;
const WARM_FRAMES = 8;
const FADE = 0.45;
const fadeEl = document.getElementById("fade")!;
let lastCd = 0;
let lastZ = phys.z;
const visual: CarVisual = {
  steer: 0, spin: 0, speed: 0, pitch: 0, roll: 0, squat: 0,
  wheels: [0, 0, 0, 0] as [number, number, number, number], brake: 0, reverse: 0, lamp: 0, damage: 0,
};
const contact = (x: number, z: number, r: number) => world.contact(x, z, r);

function frame(now: number): void {
  if (pause.paused) {
    last = now;
    requestAnimationFrame(frame);
    return;
  }
  const interval = now - last;
  let dt = interval / 1000;
  last = now;
  if (dt > 0.1) dt = 0.1;
  if (warm < WARM_FRAMES) {
    warm++;
    dt = 0;
    loader.advance(W_WARM / WARM_FRAMES, "cicadas");
  } else if (SKIP_INTRO) {
    const k = Math.min(1, t / FADE);
    fadeEl.style.opacity = String(1 - k * k * (3 - 2 * k));
    if (k >= 1 && fadeEl.style.display !== "none") fadeEl.style.display = "none";
  }
  t += dt;
  G.uTime.value = t;
  pause.enabled = started && !waiting;

  // ---- controls → fixed physics steps
  let controls = carInput.read();
  if (!started || waiting || race.locked) controls = NO_INPUT;
  if (phys.autopilot) controls = NO_INPUT;
  acc = Math.min(acc + dt, 0.2);
  let steps = 0;
  while (acc >= CAR_STEP && steps < 8) {
    phys.update(CAR_STEP, controls, contact);
    acc -= CAR_STEP;
    steps++;
  }
  if (steps === 8) acc = 0;
  phys.checkStuck(dt);
  // A reset (R, auto-recovery, test teleport) must not read as a lap.
  if (controls.reset || Math.abs(phys.z - lastZ) > 40) race.sync(phys);
  lastZ = phys.z;
  race.update(dt, phys);

  // Countdown callouts.
  if (race.state === "countdown") {
    const cd = Math.ceil(race.countdown);
    if (cd !== lastCd && cd > 0) {
      lastCd = cd;
      hud.flash(String(cd), 0.8);
    }
  } else if (lastCd > 0 && race.state === "running") {
    lastCd = 0;
    hud.flash("GO", 0.7);
    cam.kick(0.18);
  }

  // ---- world streaming + car pose
  prof.cpuBegin("world");
  world.update(phys.z);
  prof.cpuEnd();
  prof.cpuBegin("car");
  car.root.position.set(phys.x, phys.y, phys.z);
  car.root.rotation.y = phys.yaw;
  visual.steer = phys.steer / CAR.maxSteer;
  visual.spin = phys.spin;
  visual.speed = phys.forwardSpeed;
  visual.pitch = phys.pitch;
  visual.roll = phys.roll;
  visual.squat = -Math.min(0.09, phys.bump * 0.12);
  for (let i = 0; i < 4; i++) visual.wheels[i] = phys.wheels[i].dy;
  visual.brake = Math.max(phys.brake, phys.handbrake * 0.7);
  visual.reverse = phys.reverseMode ? 1 : 0;
  visual.lamp = tod.night;
  visual.damage = phys.damage;
  G.uDamage.value = visual.damage;
  car.update(visual);
  car.root.updateMatrixWorld(true);
  dust.update(dt, phys, car);
  gates.update(phys.z, race.target);
  prof.cpuEnd();

  prof.cpuBegin("camera+tod");
  cam.update(dt, phys, car, t);
  sky.follow(cam.cam.position);
  tod.update(dt);
  prof.cpuEnd();
  prof.cpuBegin("birds");
  birds.activity = tod.birds;
  birds.update(dt, t, cam.cam, actor.set(phys.x, phys.y, phys.z));
  prof.cpuEnd();
  prof.cpuBegin("fireflies");
  fireflies.update(phys.z, tod.night);
  prof.cpuEnd();
  prof.cpuBegin("audio");
  if (audio.state === "running") audio.update(dt, phys, { near: world.closeness(phys.x, phys.z) });
  if (phys.bump > 0.18) audio.bump(phys.bump);
  prof.cpuEnd();

  // ---- shadow frustum ~30 m ahead of the car, then reflection and the paint pass
  shadowCenter.set(phys.x - Math.sin(phys.yaw) * 30, 0, phys.z - Math.cos(phys.yaw) * 30);
  renderer.info.reset();
  const cpuR = performance.now();
  prof.begin("shadow", renderer);
  shadow.update(renderer, scene, shadowCenter);
  prof.end("shadow", renderer);
  prof.begin("reflection", renderer);
  if (!LOW) {
    world.reflectLod(true);
    reflection.update(renderer, scene, cam.cam, -0.22);
    world.reflectLod(false);
  }
  prof.end("reflection", renderer);
  post.setNear(cam.cam.near);
  post.render(scene, cam.cam, t);
  prof.cpuMark("render submit", performance.now() - cpuR);
  prof.cpuMark("frame total", performance.now() - now);
  prof.poll();

  hud.update(dt, phys, race, { muted: audio.isMuted });

  frames++;
  fpsT += dt;
  if (fpsT >= 1) {
    fps = frames / fpsT;
    fpsLog.push(Math.round(fps));
    if (fpsLog.length > 3600) fpsLog.splice(0, fpsLog.length - 3600);
    frames = 0;
    fpsT = 0;
  }
  adaptAA(interval);

  if (!started) bootLog.push([`warm${warm}`, Math.round(performance.now() - now)]);
  if (warm === WARM_FRAMES && !started) {
    started = true;
    post.warmSmaa();
    bootLog.push(["total", Math.round(performance.now() - bootT0)]);
    if (SKIP_INTRO) loader.remove();
    else {
      fadeEl.style.display = "none";
      waiting = true;
      loader.ready((viaPointer) => {
        audio.start();
        if (viaPointer && FULLSCREEN) void pause.enterFullscreen();
        if (viaPointer && !AUTOPLAY) lockPointer();
        waiting = false;
        last = performance.now();
        loader.dissolve();
        requestAnimationFrame(frame);
      });
      return;
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

declare global {
  interface Window {
    __car: unknown;
  }
}
window.__car = {
  scene,
  car,
  dust,
  phys,
  race,
  world,
  post,
  prof,
  gates,
  audio,
  get fps() {
    return fps;
  },
  get ready() {
    return warm >= WARM_FRAMES;
  },
  get waiting() {
    return waiting;
  },
  get loadProgress() {
    return loader.progress;
  },
  get msaa() {
    return post.msaa;
  },
  get aaLog() {
    return AA.log;
  },
  bootLog,
  fpsLog,
  pause,
  get time() {
    return t;
  },
  get timeOfDay(): Preset {
    return tod.preset;
  },
  setTime(p: Preset, instant = false) {
    tod.set(p, instant);
  },
  get camMode(): CarCamMode {
    return cam.mode;
  },
  setCam(m: CarCamMode) {
    cam.setMode(m);
  },
  cycleCam() {
    cam.cycle();
  },
  toggleView() {
    cam.toggle();
  },
  mouseLook(mx: number, my: number) {
    cam.mouseLook = true;
    cam.lookBy(mx, my);
  },
  /** Exact framing for captures (world-space eye + target). */
  view(px: number, py: number, pz: number, lx: number, ly: number, lz: number) {
    cam.setCustom(px, py, pz, lx, ly, lz);
  },
  /** Teleport (road-relative u, z) facing along the road, with a speed. */
  place(u: number, z: number, speed: number, yawOff = 0) {
    phys.resetTo(z, u, roadYaw(z) + yawOff);
    phys.vx = -Math.sin(phys.yaw) * speed;
    phys.vz = -Math.cos(phys.yaw) * speed;
    race.sync(phys);
  },
  setAutoplay(on: boolean) {
    phys.autopilot = on;
  },
  get state() {
    return {
      x: phys.x,
      z: phys.z,
      u: phys.u,
      y: phys.y,
      yaw: phys.yaw,
      speed: phys.speed,
      gear: phys.gearLabel,
      rpm: phys.rpm,
      surface: phys.surface.kind,
      onGround: phys.onGround,
      slip: phys.slip,
      damage: phys.damage,
      nitro: phys.nitro,
      lap: race.lapNumber,
      lapTime: race.lapTime,
      best: race.best,
      next: race.target,
      raceState: race.state,
      wrongWay: race.wrongWay,
    };
  },
  roadX(z: number) {
    return roadX(z);
  },
  stats() {
    const gl = renderer.getContext();
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "unknown",
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      sceneCalls: post.sceneCalls,
      sceneTris: post.sceneTris,
      geometries: renderer.info.memory.geometries,
      fps: Math.round(fps),
      speed: phys.speed,
      z: phys.z,
    };
  },
};
